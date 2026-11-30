import { parsedPayloadsFromSseText, type ParsedSsePayload } from "../summary";
import {
  parseAnthropicRequestMessages,
  parseAnthropicResponseObject,
  parseAnthropicStream,
} from "./anthropic";
import { parseGeminiRequestMessages, parseGeminiResponseObject, parseGeminiStream } from "./gemini";
import {
  parseOpenAiImagesRequestMessages,
  parseOpenAiImagesResponseObject,
  parseOpenAiImagesStream,
} from "./images";
import {
  parseOpenAiChatResponseObject,
  parseOpenAiChatStream,
  parseOpenAiRequestMessages,
  parseOpenAiResponsesObject,
  parseOpenAiResponsesStream,
} from "./openai";
import type {
  AiConversationMessage,
  AiProviderParseResult,
  AiResponseAnalysis,
  AiResponseFormat,
} from "./types";
import { finalizeUsage } from "./usage";
import { validateUsage } from "./validation";
import { arrayAt, isRecord, parseJsonRecord, stringAt } from "./utils";

export * from "./types";

export function analyzeAiResponse({
  responseText,
  requestText,
  eventStream,
}: {
  responseText: string;
  requestText?: string | null;
  eventStream?: boolean;
}): AiResponseAnalysis | null {
  const streaming = eventStream === true || looksLikeEventStream(responseText);
  const events = streaming ? parsedPayloadsFromSseText(responseText) : [];
  const responseObject = streaming ? null : parseJsonRecord(responseText);
  const format = streaming
    ? detectStreamFormat(events)
    : responseObject
      ? detectObjectFormat(responseObject)
      : null;
  if (format == null) return null;

  const parsed = parseResponseByFormat(format, responseObject, events, streaming);
  if (parsed == null) return null;
  parsed.usage = finalizeUsage(format, parsed.usage);

  const requestObject = requestText ? parseJsonRecord(requestText) : null;
  const requestMessages = requestObject ? parseRequestMessages(requestObject, format) : [];

  const rawUsages = collectRawUsages(responseObject, events);
  const usageIssues = validateUsage({
    format,
    streaming,
    rawUsages,
    usage: parsed.usage,
    hasContent: parsed.messages.some((message) => message.parts.length > 0),
  });

  return {
    format,
    streaming,
    complete: parsed.complete ?? !streaming,
    model: parsed.model,
    responseId: parsed.responseId,
    created: parsed.created,
    status: parsed.status,
    finishReasons: parsed.finishReasons,
    requestMessages,
    responseMessages: parsed.messages,
    usage: parsed.usage,
    usageIssues,
  };
}

/**
 * Collect the raw `usage`/`usageMetadata` objects the validation rules inspect. Only events
 * whose payload mentions usage at all are JSON-parsed, so large streams cost almost nothing.
 */
function collectRawUsages(
  object: Record<string, unknown> | null,
  events: ParsedSsePayload[],
): Record<string, unknown>[] {
  const usages: Record<string, unknown>[] = [];
  const push = (record: Record<string, unknown> | null) => {
    if (record == null) return;
    const usage = record.usage ?? record.usageMetadata ?? record.usage_metadata;
    if (isRecord(usage)) {
      usages.push(usage);
      return;
    }
    // OpenAI Responses streams nest the object: { type: "response.completed", response: { usage } }
    const nested = record.response;
    if (isRecord(nested)) {
      const nestedUsage = nested.usage ?? nested.usageMetadata ?? nested.usage_metadata;
      if (isRecord(nestedUsage)) usages.push(nestedUsage);
    }
    // Anthropic streams: usage lives on message_start.message.usage and message_delta.usage
    const message = record.message;
    if (isRecord(message) && isRecord(message.usage)) usages.push(message.usage);
  };

  if (object != null) {
    push(object);
    return usages;
  }
  for (const event of events) {
    if (!/usage/i.test(event.data)) continue;
    push(parseJsonRecord(event.data));
  }
  return usages;
}

function parseResponseByFormat(
  format: AiResponseFormat,
  object: Record<string, unknown> | null,
  events: ParsedSsePayload[],
  streaming: boolean,
): AiProviderParseResult | null {
  if (streaming) {
    if (format === "openai_chat") return parseOpenAiChatStream(events);
    if (format === "openai_responses") return parseOpenAiResponsesStream(events);
    if (format === "openai_images") return parseOpenAiImagesStream(events);
    if (format === "anthropic") return parseAnthropicStream(events);
    return parseGeminiStream(events);
  }

  if (object == null) return null;
  if (format === "openai_images") return parseOpenAiImagesResponseObject(object);
  if (format === "openai_chat") return parseOpenAiChatResponseObject(object);
  if (format === "openai_responses") return parseOpenAiResponsesObject(object);
  if (format === "anthropic") return parseAnthropicResponseObject(object);
  return parseGeminiResponseObject(object);
}

function parseRequestMessages(
  object: Record<string, unknown>,
  responseFormat: AiResponseFormat,
): AiConversationMessage[] {
  const format = detectRequestFormat(object) ?? responseFormat;
  if (format === "anthropic") return parseAnthropicRequestMessages(object);
  if (format === "gemini") return parseGeminiRequestMessages(object);
  if (format === "openai_images") return parseOpenAiImagesRequestMessages(object);
  return parseOpenAiRequestMessages(
    object,
    format === "openai_responses" ? "openai_responses" : "openai_chat",
  );
}

export function detectObjectFormat(object: Record<string, unknown>): AiResponseFormat | null {
  const objectType = stringAt(object, "object") ?? "";

  if (
    (Array.isArray(object.data) &&
      object.data.some(
        (item) =>
          isRecord(item) && (typeof item.b64_json === "string" || typeof item.url === "string"),
      )) ||
    (isRecord(object.usage) &&
      (Array.isArray((object.usage as Record<string, unknown>).input_tokens_by_modality) ||
        Array.isArray((object.usage as Record<string, unknown>).output_tokens_by_modality)))
  ) {
    return "openai_images";
  }
  if (
    objectType === "response" ||
    (Array.isArray(object.output) &&
      (objectType.startsWith("response") ||
        object.status != null ||
        object.usage != null ||
        object.output.some((item) => isRecord(item) && typeof item.type === "string")))
  ) {
    return "openai_responses";
  }

  if (
    Array.isArray(object.choices) &&
    (objectType.startsWith("chat.completion") ||
      object.choices.some(
        (choice) => isRecord(choice) && (isRecord(choice.message) || isRecord(choice.delta)),
      ))
  ) {
    return "openai_chat";
  }

  if (
    object.type === "message" &&
    Array.isArray(object.content) &&
    (object.role === "assistant" || object.usage != null || stringAt(object, "model") != null)
  ) {
    return "anthropic";
  }

  if (
    Array.isArray(object.candidates) &&
    object.candidates.some((candidate) => isRecord(candidate) && isRecord(candidate.content))
  ) {
    return "gemini";
  }

  return null;
}

export function detectStreamFormat(events: ParsedSsePayload[]): AiResponseFormat | null {
  for (const event of events) {
    const object = parseJsonRecord(event.data);
    if (!object) continue;
    const type = event.eventType || stringAt(object, "type") || "";

    const nestedResponse = object.response;
    if (
      type.startsWith("response.") ||
      (isRecord(nestedResponse) && nestedResponse.object === "response")
    ) {
      return "openai_responses";
    }
    if (
      type === "message_start" ||
      type === "message_delta" ||
      type === "message_stop" ||
      type === "content_block_start" ||
      type === "content_block_delta" ||
      type === "content_block_stop"
    ) {
      return "anthropic";
    }
    if (type.startsWith("image_generation.") || type.startsWith("image_edit.")) {
      return "openai_images";
    }
    if (Array.isArray(object.choices)) return "openai_chat";
    if (Array.isArray(object.candidates)) return "gemini";
  }
  return null;
}

export function detectRequestFormat(object: Record<string, unknown>): AiResponseFormat | null {
  if (typeof object.prompt === "string" && object.prompt.length > 0 && object.messages == null) {
    return "openai_images";
  }
  if (object.input != null || object.instructions != null) return "openai_responses";
  if (
    object.contents != null ||
    object.systemInstruction != null ||
    object.system_instruction != null
  ) {
    return "gemini";
  }

  const messages = arrayAt(object, "messages");
  if (!messages) return null;

  if (object.system != null) return "anthropic";

  if (
    object.max_completion_tokens != null ||
    messages.some(
      (message) =>
        isRecord(message) && ["system", "developer", "tool"].includes(String(message.role)),
    )
  ) {
    return "openai_chat";
  }

  const hasAnthropicTypedContent = messages.some(
    (message) =>
      isRecord(message) &&
      Array.isArray(message.content) &&
      message.content.some(
        (part) =>
          isRecord(part) &&
          ["tool_use", "tool_result", "document", "thinking", "redacted_thinking"].includes(
            String(part.type),
          ),
      ),
  );
  if (hasAnthropicTypedContent) return "anthropic";

  return null;
}

function looksLikeEventStream(text: string): boolean {
  const trimmed = text.trimStart();
  return (
    trimmed.startsWith("data:") ||
    trimmed.startsWith("event:") ||
    trimmed.startsWith("id:") ||
    trimmed.startsWith(":") ||
    /(?:^|\n)(?:data|event):(?: |\{|\[)/.test(text)
  );
}
