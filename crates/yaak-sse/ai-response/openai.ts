import type { ParsedSsePayload } from "../summary";
import type { AiConversationMessage, AiConversationPart, AiProviderParseResult } from "./types";
import { emptyUsage, extractUsageForFormat, finalizeUsage, mergeUsage } from "./usage";
import {
  appendPartText,
  arrayAt,
  base64ByteLength,
  byteLengthLabel,
  isRecord,
  makeMessage,
  mediaDetail,
  numberAt,
  recordAt,
  stringAt,
  stringifyLimited,
  uniqueSorted,
} from "./utils";

export function parseOpenAiChatResponseObject(
  object: Record<string, unknown>,
): AiProviderParseResult {
  const messages: AiConversationMessage[] = [];
  const finishReasons: string[] = [];
  const choices = arrayAt(object, "choices") ?? [];

  choices.forEach((choiceValue, choiceIndex) => {
    if (!isRecord(choiceValue)) return;
    const finishReason = stringAt(choiceValue, "finish_reason");
    if (finishReason) finishReasons.push(finishReason);
    const messageObject = recordAt(choiceValue, "message") ?? recordAt(choiceValue, "delta");
    if (!messageObject) return;
    const message = openAiChatMessageFromObject(
      messageObject,
      `response.choice.${choiceIndex}`,
      "response",
      finishReason,
    );
    if (message) messages.push(message);
  });

  return {
    messages,
    usage: extractUsageForFormat("openai_chat", object),
    model: stringAt(object, "model"),
    responseId: stringAt(object, "id"),
    created: numberAt(object, "created"),
    finishReasons: uniqueSorted(finishReasons),
    complete: true,
  };
}

export function parseOpenAiChatStream(events: ParsedSsePayload[]): AiProviderParseResult {
  interface ChoiceAccumulator {
    role?: string;
    parts: AiConversationPart[];
    finishReason?: string;
    toolCalls: Map<string, OpenAiToolCallAccumulator>;
  }

  const choices = new Map<number, ChoiceAccumulator>();
  const usage = emptyUsage();
  let model: string | undefined;
  let responseId: string | undefined;
  let created: number | undefined;
  let sawTerminalChunk = false;

  for (const event of events) {
    const object = parseEventObject(event);
    if (!object) continue;
    mergeUsage(usage, extractUsageForFormat("openai_chat", object));
    model ??= stringAt(object, "model");
    responseId ??= stringAt(object, "id");
    created ??= numberAt(object, "created");

    const choiceValues = arrayAt(object, "choices") ?? [];
    for (const choiceValue of choiceValues) {
      if (!isRecord(choiceValue)) continue;
      const index = numberAt(choiceValue, "index") ?? 0;
      let accumulator = choices.get(index);
      if (!accumulator) {
        accumulator = { parts: [], toolCalls: new Map() };
        choices.set(index, accumulator);
      }

      const finishReason = stringAt(choiceValue, "finish_reason");
      if (finishReason) {
        accumulator.finishReason = finishReason;
        sawTerminalChunk = true;
      }

      const delta = recordAt(choiceValue, "delta") ?? recordAt(choiceValue, "message");
      if (!delta) continue;
      accumulator.role ??= stringAt(delta, "role") ?? undefined;
      appendOpenAiChatContentParts(accumulator.parts, delta.content, true);
      appendOpenAiReasoningParts(accumulator.parts, delta, true);
      accumulateOpenAiToolCalls(accumulator.toolCalls, arrayAt(delta, "tool_calls"));
    }
  }

  const messages: AiConversationMessage[] = [];
  for (const [index, accumulator] of Array.from(choices.entries()).sort((a, b) => a[0] - b[0])) {
    for (const toolCall of sortedToolCalls(accumulator.toolCalls)) {
      accumulator.parts.push(openAiToolCallPart(toolCall));
    }
    const message = makeMessage({
      id: `response.choice.${index}`,
      role: accumulator.role ?? "assistant",
      source: "response",
      parts: accumulator.parts,
      finishReason: accumulator.finishReason,
    });
    if (message) messages.push(message);
  }

  return {
    messages,
    usage: finalizeUsage("openai_chat", usage),
    model,
    responseId,
    created,
    finishReasons: uniqueSorted(
      Array.from(choices.values()).map((accumulator) => accumulator.finishReason),
    ),
    complete: sawTerminalChunk,
  };
}

export function parseOpenAiResponsesObject(object: Record<string, unknown>): AiProviderParseResult {
  const output = arrayAt(object, "output") ?? [];
  const messages: AiConversationMessage[] = [];
  output.forEach((itemValue, index) => {
    if (!isRecord(itemValue)) return;
    const message = openAiResponsesMessageFromItem(itemValue, `response.output.${index}`);
    if (message) messages.push(message);
  });

  return {
    messages,
    usage: extractUsageForFormat("openai_responses", object),
    model: stringAt(object, "model"),
    responseId: stringAt(object, "id"),
    created: numberAt(object, "created_at"),
    status: stringAt(object, "status"),
    finishReasons: uniqueSorted([stringAt(object, "incomplete_details.reason")]),
    complete: stringAt(object, "status") !== "incomplete",
  };
}

interface ResponsesItemAccumulator {
  id?: string;
  outputIndex: number;
  type?: string;
  role?: string;
  textByContentIndex: Map<number, string>;
  reasoningByContentIndex: Map<number, string>;
  functionName?: string;
  functionArguments: string;
  callId?: string;
  rawItem?: Record<string, unknown>;
}

interface OpenAiToolCallAccumulator {
  order: number;
  id?: string;
  name?: string;
  argumentsText: string;
  type?: string;
}

export function parseOpenAiResponsesStream(events: ParsedSsePayload[]): AiProviderParseResult {
  const usage = emptyUsage();
  const items = new Map<string, ResponsesItemAccumulator>();
  let finalResponse: Record<string, unknown> | undefined;
  let model: string | undefined;
  let responseId: string | undefined;
  let created: number | undefined;
  let status: string | undefined;
  let finishReason: string | undefined;

  for (const event of events) {
    const object = parseEventObject(event);
    if (!object) continue;
    const type = event.eventType || stringAt(object, "type") || "";
    const response = recordAt(object, "response");
    if (response) {
      mergeUsage(usage, extractUsageForFormat("openai_responses", response));
      model ??= stringAt(response, "model");
      responseId ??= stringAt(response, "id");
      created ??= numberAt(response, "created_at");
      status = stringAt(response, "status") ?? status;
      finishReason = stringAt(response, "incomplete_details.reason") ?? finishReason;
      if (
        type === "response.completed" ||
        type === "response.incomplete" ||
        type === "response.failed"
      ) {
        finalResponse = response;
      }
    }
    mergeUsage(usage, extractUsageForFormat("openai_responses", object));

    const outputIndex = numberAt(object, "output_index") ?? 0;
    const itemId = stringAt(object, "item_id") ?? stringAt(object, "item.id");
    const key = `${outputIndex}:${itemId ?? "default"}`;
    const item = ensureResponsesItem(items, key, outputIndex);

    if (
      (type === "response.output_item.added" || type === "response.output_item.done") &&
      isRecord(object.item)
    ) {
      const rawItem = object.item;
      item.id = stringAt(rawItem, "id") ?? item.id;
      item.type = stringAt(rawItem, "type") ?? item.type;
      item.role = stringAt(rawItem, "role") ?? item.role;
      item.functionName = stringAt(rawItem, "name") ?? item.functionName;
      item.callId = stringAt(rawItem, "call_id") ?? item.callId;
      if (type === "response.output_item.done") {
        item.rawItem = rawItem;
      }
      continue;
    }

    const contentIndex = numberAt(object, "content_index") ?? 0;
    if (type === "response.output_text.delta" && typeof object.delta === "string") {
      appendMapText(item.textByContentIndex, contentIndex, object.delta);
    } else if (type === "response.output_text.done" && typeof object.text === "string") {
      if (!item.textByContentIndex.has(contentIndex)) {
        item.textByContentIndex.set(contentIndex, object.text);
      }
    } else if (
      (type === "response.reasoning_summary_text.delta" ||
        type === "response.reasoning_text.delta") &&
      typeof object.delta === "string"
    ) {
      appendMapText(item.reasoningByContentIndex, contentIndex, object.delta);
    } else if (
      (type === "response.reasoning_summary_text.done" ||
        type === "response.reasoning_text.done") &&
      typeof object.text === "string"
    ) {
      if (!item.reasoningByContentIndex.has(contentIndex)) {
        item.reasoningByContentIndex.set(contentIndex, object.text);
      }
    } else if (
      type === "response.function_call_arguments.delta" &&
      typeof object.delta === "string"
    ) {
      item.type ??= "function_call";
      item.functionArguments += object.delta;
    } else if (
      type === "response.function_call_arguments.done" &&
      typeof object.arguments === "string"
    ) {
      item.type ??= "function_call";
      if (!item.functionArguments) item.functionArguments = object.arguments;
    }
  }

  if (finalResponse) {
    const parsed = parseOpenAiResponsesObject(finalResponse);
    parsed.usage = finalizeUsage("openai_responses", mergeUsage(usage, parsed.usage));
    parsed.complete = finalResponse.status !== "incomplete";
    return parsed;
  }

  const messages: AiConversationMessage[] = [];
  const sortedItems = Array.from(items.values()).sort((a, b) => a.outputIndex - b.outputIndex);
  sortedItems.forEach((item, index) => {
    const message = responsesMessageFromAccumulator(item, `response.output.${index}`);
    if (message) messages.push(message);
  });

  return {
    messages,
    usage: finalizeUsage("openai_responses", usage),
    model,
    responseId,
    created,
    status,
    finishReasons: uniqueSorted([finishReason]),
    complete: status === "completed",
  };
}

export function parseOpenAiRequestMessages(
  object: Record<string, unknown>,
  format: "openai_chat" | "openai_responses",
): AiConversationMessage[] {
  return format === "openai_responses"
    ? parseOpenAiResponsesRequestMessages(object)
    : parseOpenAiChatRequestMessages(object);
}

function parseOpenAiChatRequestMessages(object: Record<string, unknown>): AiConversationMessage[] {
  const messages: AiConversationMessage[] = [];
  const values = arrayAt(object, "messages") ?? [];
  values.forEach((messageValue, index) => {
    if (!isRecord(messageValue)) return;
    const message = openAiChatMessageFromObject(
      messageValue,
      `request.messages.${index}`,
      "request",
    );
    if (message) messages.push(message);
  });
  return messages;
}

function parseOpenAiResponsesRequestMessages(
  object: Record<string, unknown>,
): AiConversationMessage[] {
  const messages: AiConversationMessage[] = [];
  const instructions = stringAt(object, "instructions");
  if (instructions) {
    const message = makeMessage({
      id: "request.instructions",
      role: "system",
      source: "request",
      parts: [{ type: "text", text: instructions }],
    });
    if (message) messages.push(message);
  }

  const input = object.input;
  if (typeof input === "string") {
    const message = makeMessage({
      id: "request.input",
      role: "user",
      source: "request",
      parts: [{ type: "text", text: input }],
    });
    if (message) messages.push(message);
    return messages;
  }

  if (!Array.isArray(input)) return messages;
  input.forEach((itemValue, index) => {
    if (!isRecord(itemValue)) return;
    const type = stringAt(itemValue, "type") ?? "message";
    if (type === "message" || itemValue.role != null) {
      const parts = openAiResponsesContentParts(arrayAt(itemValue, "content"), "input");
      const message = makeMessage({
        id: `request.input.${index}`,
        role: stringAt(itemValue, "role") ?? "user",
        source: "request",
        parts,
        itemType: type,
      });
      if (message) messages.push(message);
      return;
    }

    const message = openAiResponsesMessageFromItem(itemValue, `request.input.${index}`, "request");
    if (message) messages.push(message);
  });
  return messages;
}

function openAiChatMessageFromObject(
  object: Record<string, unknown>,
  id: string,
  source: "request" | "response",
  finishReason?: string,
): AiConversationMessage | null {
  const parts: AiConversationPart[] = [];
  appendOpenAiChatContentParts(parts, object.content);
  appendOpenAiReasoningParts(parts, object);

  const refusal = stringAt(object, "refusal");
  if (refusal) parts.push({ type: "other", name: "refusal", text: refusal });

  const toolCalls: OpenAiToolCallAccumulator[] = [];
  for (const [index, callValue] of (arrayAt(object, "tool_calls") ?? []).entries()) {
    if (!isRecord(callValue)) continue;
    toolCalls.push({
      order: index,
      id: stringAt(callValue, "id"),
      type: stringAt(callValue, "type"),
      name: stringAt(callValue, "function.name") ?? stringAt(callValue, "name"),
      argumentsText:
        stringAt(callValue, "function.arguments") ??
        (recordAt(callValue, "function.arguments")
          ? stringifyLimited(recordAt(callValue, "function.arguments"))
          : ""),
    });
  }
  for (const toolCall of toolCalls) parts.push(openAiToolCallPart(toolCall));

  return makeMessage({
    id,
    role: stringAt(object, "role") ?? (source === "response" ? "assistant" : "user"),
    source,
    parts,
    finishReason,
  });
}

function appendOpenAiChatContentParts(
  parts: AiConversationPart[],
  content: unknown,
  concatenateText = false,
): void {
  if (typeof content === "string") {
    if (concatenateText) appendPartText(parts, "text", content);
    else if (content.length > 0) parts.push({ type: "text", text: content });
    return;
  }
  if (!Array.isArray(content)) return;

  for (const partValue of content) {
    if (typeof partValue === "string") {
      if (concatenateText) appendPartText(parts, "text", partValue);
      else parts.push({ type: "text", text: partValue });
      continue;
    }
    if (!isRecord(partValue)) continue;
    const type = stringAt(partValue, "type") ?? "";
    if (type === "text" || type === "input_text" || type === "output_text") {
      const text = stringAt(partValue, "text");
      if (concatenateText) appendPartText(parts, "text", text);
      else if (text) parts.push({ type: "text", text });
    } else if (type === "image_url" || type === "input_image") {
      const imageUrl = stringAt(partValue, "image_url.url") ?? stringAt(partValue, "image_url");
      const isDataUrl = imageUrl?.startsWith("data:") === true;
      parts.push({
        type: "image",
        mimeType: isDataUrl ? imageUrl?.slice(5, imageUrl.indexOf(";")) : undefined,
        href:
          isDataUrl || imageUrl?.startsWith("https://") === true || imageUrl?.startsWith("http://")
            ? imageUrl
            : undefined,
        detail: isDataUrl
          ? byteLengthLabel(base64ByteLength(imageUrl?.split(",")[1] ?? ""))
          : undefined,
      });
    } else if (type === "input_audio") {
      const data = stringAt(partValue, "input_audio.data");
      parts.push({
        type: "audio",
        mimeType: stringAt(partValue, "input_audio.format"),
        detail: mediaDetail(
          "Audio",
          stringAt(partValue, "input_audio.format"),
          byteLengthLabel(data ? base64ByteLength(data) : undefined),
        ),
      });
    } else if (type === "file") {
      parts.push({
        type: "file",
        name: stringAt(partValue, "file.filename") ?? stringAt(partValue, "file.file_id"),
        detail: mediaDetail("File", undefined, stringAt(partValue, "file.file_id")),
      });
    } else {
      parts.push({ type: "data", name: type || "content", text: stringifyLimited(partValue) });
    }
  }
}

function appendOpenAiReasoningParts(
  parts: AiConversationPart[],
  object: Record<string, unknown>,
  concatenateText = false,
): void {
  const reasoning = stringAt(object, "reasoning_content") ?? stringAt(object, "reasoning");
  if (concatenateText) appendPartText(parts, "reasoning", reasoning);
  else if (reasoning) parts.push({ type: "reasoning", text: reasoning });
}

function accumulateOpenAiToolCalls(
  toolCalls: Map<string, OpenAiToolCallAccumulator>,
  values: unknown[] | undefined,
): void {
  if (!values) return;
  values.forEach((callValue, fallbackIndex) => {
    if (!isRecord(callValue)) return;
    const index = numberAt(callValue, "index") ?? fallbackIndex;
    const id = stringAt(callValue, "id");
    const key = `index.${index}`;
    const existing = toolCalls.get(key) ?? {
      order: index,
      id,
      argumentsText: "",
    };
    existing.id ??= id;
    existing.type ??= stringAt(callValue, "type");
    existing.name ??= stringAt(callValue, "function.name") ?? stringAt(callValue, "name");
    existing.argumentsText += stringAt(callValue, "function.arguments") ?? "";
    toolCalls.set(key, existing);
  });
}

function sortedToolCalls(
  toolCalls: Map<string, OpenAiToolCallAccumulator>,
): OpenAiToolCallAccumulator[] {
  return Array.from(toolCalls.values()).sort((a, b) => a.order - b.order);
}

function openAiToolCallPart(toolCall: OpenAiToolCallAccumulator): AiConversationPart {
  return {
    type: "tool_call",
    name: toolCall.name ?? toolCall.type ?? "tool",
    text: toolCall.argumentsText,
    detail: toolCall.id,
    language: "json",
  };
}

function openAiResponsesMessageFromItem(
  item: Record<string, unknown>,
  id: string,
  source: "request" | "response" = "response",
): AiConversationMessage | null {
  const type = stringAt(item, "type") ?? "message";
  const parts: AiConversationPart[] = [];

  if (type === "message" || item.role != null) {
    parts.push(
      ...openAiResponsesContentParts(
        arrayAt(item, "content"),
        source === "request" ? "input" : "output",
      ),
    );
  } else if (type === "reasoning") {
    const summary = arrayAt(item, "summary") ?? [];
    const content = arrayAt(item, "content") ?? [];
    for (const value of [...summary, ...content]) {
      if (!isRecord(value)) continue;
      const text = stringAt(value, "text");
      if (text) parts.push({ type: "reasoning", text });
    }
    const encrypted = stringAt(item, "encrypted_content");
    if (parts.length === 0 && encrypted) {
      parts.push({
        type: "reasoning",
        detail: mediaDetail("Encrypted reasoning", undefined, byteLengthLabel(encrypted.length)),
      });
    }
  } else if (type === "function_call" || type === "custom_tool_call") {
    parts.push({
      type: "tool_call",
      name: stringAt(item, "name") ?? "tool",
      text: stringAt(item, "arguments") ?? stringAt(item, "input") ?? "",
      detail: stringAt(item, "call_id") ?? stringAt(item, "id"),
      language: type === "function_call" ? "json" : undefined,
    });
  } else if (type === "function_call_output" || type === "custom_tool_call_output") {
    const output = item.output;
    parts.push({
      type: "tool_result",
      name: stringAt(item, "call_id") ?? stringAt(item, "id"),
      text: typeof output === "string" ? output : stringifyLimited(output),
    });
  } else {
    parts.push({ type: "data", name: type, text: stringifyLimited(item) });
  }

  return makeMessage({
    id,
    role: stringAt(item, "role") ?? (type === "function_call_output" ? "tool" : "assistant"),
    source,
    parts,
    itemType: type,
  });
}

function openAiResponsesContentParts(
  content: unknown[] | undefined,
  direction: "input" | "output",
): AiConversationPart[] {
  const parts: AiConversationPart[] = [];
  for (const value of content ?? []) {
    if (typeof value === "string") {
      parts.push({ type: "text", text: value });
      continue;
    }
    if (!isRecord(value)) continue;
    const type = stringAt(value, "type") ?? "";
    if (type === "input_text" || type === "output_text" || type === "text") {
      const text = stringAt(value, "text");
      if (text) parts.push({ type: "text", text });
    } else if (type === "refusal") {
      const refusal = stringAt(value, "refusal");
      if (refusal) parts.push({ type: "other", name: "refusal", text: refusal });
    } else if (type === "input_image" || type === "image_url") {
      parts.push({
        type: "image",
        mimeType: stringAt(value, "mime_type"),
        detail: mediaDetail(
          "Image",
          stringAt(value, "mime_type"),
          stringAt(value, "image_url") ?? stringAt(value, "file_id"),
        ),
      });
    } else if (type === "input_file" || type === "file") {
      parts.push({
        type: "file",
        name: stringAt(value, "filename") ?? stringAt(value, "file_id"),
        detail: mediaDetail("File", undefined, stringAt(value, "file_id")),
      });
    } else if (type === "input_audio") {
      parts.push({ type: "audio", detail: mediaDetail("Audio", stringAt(value, "format")) });
    } else {
      parts.push({
        type: "data",
        name: type || `${direction} content`,
        text: stringifyLimited(value),
      });
    }
  }
  return parts;
}

function ensureResponsesItem(
  items: Map<string, ResponsesItemAccumulator>,
  key: string,
  outputIndex: number,
): ResponsesItemAccumulator {
  const existing = items.get(key);
  if (existing) return existing;
  const created: ResponsesItemAccumulator = {
    outputIndex,
    textByContentIndex: new Map(),
    reasoningByContentIndex: new Map(),
    functionArguments: "",
  };
  items.set(key, created);
  return created;
}

function responsesMessageFromAccumulator(
  item: ResponsesItemAccumulator,
  id: string,
): AiConversationMessage | null {
  if (item.rawItem) {
    return openAiResponsesMessageFromItem(item.rawItem, id);
  }

  const parts: AiConversationPart[] = [];
  for (const text of sortedMapValues(item.reasoningByContentIndex)) {
    parts.push({ type: "reasoning", text });
  }
  for (const text of sortedMapValues(item.textByContentIndex)) {
    parts.push({ type: "text", text });
  }
  if (item.type === "function_call" || item.functionName || item.functionArguments) {
    parts.push({
      type: "tool_call",
      name: item.functionName ?? "tool",
      text: item.functionArguments,
      detail: item.callId ?? item.id,
      language: "json",
    });
  }

  return makeMessage({
    id,
    role: item.role ?? "assistant",
    source: "response",
    parts,
    itemType: item.type,
  });
}

function sortedMapValues(map: Map<number, string>): string[] {
  return Array.from(map.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, value]) => value)
    .filter((value) => value.length > 0);
}

function appendMapText(map: Map<number, string>, index: number, text: string): void {
  map.set(index, `${map.get(index) ?? ""}${text}`);
}

function parseEventObject(event: ParsedSsePayload): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(event.data);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
