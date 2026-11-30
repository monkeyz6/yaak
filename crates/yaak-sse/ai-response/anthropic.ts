import type { ParsedSsePayload } from "../summary";
import type { AiConversationMessage, AiConversationPart, AiProviderParseResult } from "./types";
import { emptyUsage, extractUsageForFormat, finalizeUsage, mergeUsage } from "./usage";
import {
  arrayAt,
  base64ByteLength,
  byteLengthLabel,
  isRecord,
  makeMessage,
  mediaDetail,
  numberAt,
  stringAt,
  stringifyLimited,
  uniqueSorted,
} from "./utils";

export function parseAnthropicResponseObject(
  object: Record<string, unknown>,
): AiProviderParseResult {
  const message = anthropicMessageFromContent(
    object.content,
    "response.message",
    "response",
    stringAt(object, "role") ?? "assistant",
    stringAt(object, "stop_reason"),
  );

  return {
    messages: message ? [message] : [],
    usage: extractUsageForFormat("anthropic", object),
    model: stringAt(object, "model"),
    responseId: stringAt(object, "id"),
    status: stringAt(object, "stop_reason"),
    finishReasons: uniqueSorted([stringAt(object, "stop_reason")]),
    complete: true,
  };
}

interface AnthropicBlockAccumulator {
  index: number;
  type?: string;
  id?: string;
  name?: string;
  text: string;
  reasoning: string;
  inputJson: string;
  initialValue?: Record<string, unknown>;
}

export function parseAnthropicStream(events: ParsedSsePayload[]): AiProviderParseResult {
  const usage = emptyUsage();
  const blocks = new Map<number, AnthropicBlockAccumulator>();
  let model: string | undefined;
  let responseId: string | undefined;
  let stopReason: string | undefined;
  let sawMessageStop = false;

  for (const event of events) {
    const object = parseEventObject(event);
    if (!object) continue;
    const type = event.eventType || stringAt(object, "type") || "";

    if (type === "message_start") {
      const message = object.message;
      if (isRecord(message)) {
        model ??= stringAt(message, "model");
        responseId ??= stringAt(message, "id");
        mergeUsage(usage, extractUsageForFormat("anthropic", message));
      }
      continue;
    }

    if (type === "content_block_start") {
      const index = numberAt(object, "index") ?? 0;
      const block = ensureAnthropicBlock(blocks, index);
      const contentBlock = object.content_block;
      if (isRecord(contentBlock)) {
        block.initialValue = contentBlock;
        block.type = stringAt(contentBlock, "type") ?? block.type;
        block.id = stringAt(contentBlock, "id") ?? block.id;
        block.name = stringAt(contentBlock, "name") ?? block.name;
        block.text += stringAt(contentBlock, "text") ?? "";
        block.reasoning += stringAt(contentBlock, "thinking") ?? "";
        if (contentBlock.input != null && typeof contentBlock.input !== "object") {
          block.inputJson += stringifyLimited(contentBlock.input);
        }
      }
      continue;
    }

    if (type === "content_block_delta") {
      const index = numberAt(object, "index") ?? 0;
      const block = ensureAnthropicBlock(blocks, index);
      const delta = object.delta;
      if (!isRecord(delta)) continue;
      const deltaType = stringAt(delta, "type");
      if (deltaType === "text_delta") {
        block.type ??= "text";
        block.text += stringAt(delta, "text") ?? "";
      } else if (deltaType === "thinking_delta") {
        block.type ??= "thinking";
        block.reasoning += stringAt(delta, "thinking") ?? "";
      } else if (deltaType === "input_json_delta") {
        block.type ??= "tool_use";
        block.inputJson += stringAt(delta, "partial_json") ?? "";
      }
      continue;
    }

    if (type === "message_delta") {
      mergeUsage(usage, extractUsageForFormat("anthropic", object));
      stopReason = stringAt(object, "delta.stop_reason") ?? stopReason;
      continue;
    }

    if (type === "message_stop") {
      sawMessageStop = true;
      continue;
    }

    mergeUsage(usage, extractUsageForFormat("anthropic", object));
  }

  const parts: AiConversationPart[] = [];
  for (const block of Array.from(blocks.values()).sort((a, b) => a.index - b.index)) {
    parts.push(...anthropicPartsFromAccumulator(block));
  }
  const message = makeMessage({
    id: "response.message",
    role: "assistant",
    source: "response",
    parts,
    finishReason: stopReason,
  });

  return {
    messages: message ? [message] : [],
    usage: finalizeUsage("anthropic", usage),
    model,
    responseId,
    status: stopReason,
    finishReasons: uniqueSorted([stopReason]),
    complete: sawMessageStop,
  };
}

export function parseAnthropicRequestMessages(
  object: Record<string, unknown>,
): AiConversationMessage[] {
  const messages: AiConversationMessage[] = [];

  const system = object.system;
  if (typeof system === "string" && system.length > 0) {
    const message = makeMessage({
      id: "request.system",
      role: "system",
      source: "request",
      parts: [{ type: "text", text: system }],
    });
    if (message) messages.push(message);
  } else if (Array.isArray(system)) {
    const message = anthropicMessageFromContent(system, "request.system", "request", "system");
    if (message) messages.push(message);
  }

  const values = arrayAt(object, "messages") ?? [];
  values.forEach((messageValue, index) => {
    if (!isRecord(messageValue)) return;
    const message = anthropicMessageFromContent(
      messageValue.content,
      `request.messages.${index}`,
      "request",
      stringAt(messageValue, "role") ?? "user",
    );
    if (message) messages.push(message);
  });
  return messages;
}

function anthropicMessageFromContent(
  content: unknown,
  id: string,
  source: "request" | "response",
  role: string,
  finishReason?: string,
): AiConversationMessage | null {
  const parts: AiConversationPart[] = [];
  if (typeof content === "string") {
    if (content.length > 0) parts.push({ type: "text", text: content });
  } else if (Array.isArray(content)) {
    for (const blockValue of content) {
      if (!isRecord(blockValue)) continue;
      parts.push(...anthropicPartsFromBlock(blockValue));
    }
  }

  return makeMessage({ id, role, source, parts, finishReason });
}

function anthropicPartsFromBlock(block: Record<string, unknown>): AiConversationPart[] {
  const type = stringAt(block, "type") ?? "unknown";
  if (type === "text") {
    const text = stringAt(block, "text");
    return text ? [{ type: "text", text }] : [];
  }
  if (type === "thinking") {
    const thinking = stringAt(block, "thinking");
    return thinking ? [{ type: "reasoning", text: thinking }] : [];
  }
  if (type === "redacted_thinking") {
    return [{ type: "reasoning", detail: mediaDetail("Redacted reasoning") }];
  }
  if (type === "tool_use" || type === "server_tool_use") {
    return [
      {
        type: "tool_call",
        name: stringAt(block, "name") ?? "tool",
        text: stringifyLimited(block.input ?? {}),
        detail: stringAt(block, "id"),
        language: "json",
      },
    ];
  }
  if (type === "tool_result" || type === "web_search_tool_result") {
    return [
      {
        type: "tool_result",
        name: stringAt(block, "tool_use_id") ?? stringAt(block, "id"),
        text: anthropicToolResultText(block.content),
      },
    ];
  }
  if (type === "image") {
    const mediaType = stringAt(block, "source.media_type");
    const data = stringAt(block, "source.data");
    const url = stringAt(block, "source.url");
    const sourceType = stringAt(block, "source.type");
    return [
      {
        type: "image",
        mimeType: mediaType,
        href:
          sourceType === "base64" && data != null
            ? `data:${mediaType ?? "image/png"};base64,${data}`
            : url,
        detail:
          sourceType === "base64" && data != null
            ? byteLengthLabel(base64ByteLength(data))
            : sourceType,
      },
    ];
  }
  if (type === "document") {
    return [
      {
        type: "file",
        mimeType: stringAt(block, "source.media_type"),
        name: stringAt(block, "title"),
        detail: mediaDetail(
          "Document",
          stringAt(block, "source.media_type"),
          stringAt(block, "source.type"),
        ),
      },
    ];
  }
  return [{ type: "data", name: type, text: stringifyLimited(block) }];
}

function anthropicToolResultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return stringifyLimited(content ?? "");
  const fragments: string[] = [];
  for (const block of content) {
    if (!isRecord(block)) continue;
    if (stringAt(block, "type") === "text" && stringAt(block, "text")) {
      fragments.push(stringAt(block, "text") ?? "");
    } else {
      fragments.push(stringifyLimited(block));
    }
  }
  return fragments.join("\n");
}

function ensureAnthropicBlock(
  blocks: Map<number, AnthropicBlockAccumulator>,
  index: number,
): AnthropicBlockAccumulator {
  const existing = blocks.get(index);
  if (existing) return existing;
  const created: AnthropicBlockAccumulator = {
    index,
    text: "",
    reasoning: "",
    inputJson: "",
  };
  blocks.set(index, created);
  return created;
}

function anthropicPartsFromAccumulator(block: AnthropicBlockAccumulator): AiConversationPart[] {
  if (block.type === "tool_use" || block.inputJson.length > 0) {
    return [
      {
        type: "tool_call",
        name: block.name ?? "tool",
        text: block.inputJson || stringifyLimited(block.initialValue?.input ?? {}),
        detail: block.id,
        language: "json",
      },
    ];
  }

  const parts: AiConversationPart[] = [];
  if (block.reasoning.length > 0) parts.push({ type: "reasoning", text: block.reasoning });
  if (block.text.length > 0) parts.push({ type: "text", text: block.text });
  if (parts.length > 0) return parts;
  return block.initialValue ? anthropicPartsFromBlock(block.initialValue) : [];
}

function parseEventObject(event: ParsedSsePayload): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(event.data);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
