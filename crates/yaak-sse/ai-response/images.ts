import type { ParsedSsePayload } from "../summary";
import type {
  AiConversationMessage,
  AiConversationPart,
  AiProviderParseResult,
  AiUsageSummary,
} from "./types";
import { emptyUsage, extractUsageForFormat, finalizeUsage, mergeUsage } from "./usage";
import {
  arrayAt,
  isRecord,
  makeMessage,
  numberAt,
  parseJsonRecord,
  stringAt,
  stringifyLimited,
} from "./utils";

interface ImageItem {
  url?: string;
  b64?: string;
  mimeType?: string;
  size?: string;
  format?: string;
  revisedPrompt?: string;
  background?: string;
  error?: string;
  text?: string;
}

function imageItemFromObject(object: Record<string, unknown>): ImageItem {
  const error = isRecord(object.error)
    ? stringAt(object.error, "message")
    : stringAt(object, "error");
  return {
    url: stringAt(object, "url"),
    b64: stringAt(object, "b64_json") ?? stringAt(object, "b64"),
    mimeType: stringAt(object, "mime_type") ?? stringAt(object, "mimeType"),
    size: stringAt(object, "size"),
    format: stringAt(object, "output_format") ?? stringAt(object, "outputFormat"),
    revisedPrompt: stringAt(object, "revised_prompt") ?? stringAt(object, "revisedPrompt"),
    background: stringAt(object, "background"),
    error,
    text: stringAt(object, "text") ?? stringAt(object, "content"),
  };
}

function imagePart(item: ImageItem): AiConversationPart {
  const detailBits = [item.size, item.format, item.background].filter(
    (bit): bit is string => bit != null && bit !== "",
  );
  const mimeType = item.mimeType ?? (item.format ? `image/${item.format}` : undefined);
  let href: string | undefined;
  if (item.url) href = item.url;
  else if (item.b64) href = `data:${mimeType ?? "image/png"};base64,${item.b64}`;
  return {
    type: "image",
    href,
    mimeType,
    detail: detailBits.length > 0 ? detailBits.join(" · ") : undefined,
  };
}

function messageFromImageItems(items: ImageItem[], id: string): AiConversationMessage | null {
  const parts: AiConversationPart[] = [];
  let index = 0;
  for (const item of items) {
    index += 1;
    if (item.url != null || item.b64 != null) {
      parts.push(imagePart(item));
    } else if (item.error) {
      parts.push({ type: "text", text: item.error });
    }
    if (item.revisedPrompt) {
      parts.push({ type: "data", name: "revised_prompt", text: item.revisedPrompt });
    }
    if (item.text) {
      parts.push({ type: "text", text: item.text });
    }
  }
  if (parts.length === 0) return null;
  return makeMessage({ id, role: "assistant", source: "response", parts }) ?? null;
}

export function parseOpenAiImagesResponseObject(
  object: Record<string, unknown>,
): AiProviderParseResult {
  const usage = extractUsageForFormat("openai_images", object);
  const items = (arrayAt(object, "data") ?? [])
    .filter((item): item is Record<string, unknown> => isRecord(item))
    .map(imageItemFromObject);

  const messages: AiConversationMessage[] = [];
  const message = messageFromImageItems(items, "response.data");
  if (message) messages.push(message);

  const status = stringAt(object, "status");
  return {
    messages,
    usage,
    model: stringAt(object, "model"),
    responseId: stringAt(object, "id") ?? stringAt(object, "request_id"),
    created: numberAt(object, "created") ?? numberAt(object, "created_at"),
    status,
    finishReasons: [],
    complete: status == null || status === "completed" || status === "succeeded",
  };
}

export function parseOpenAiImagesStream(events: ParsedSsePayload[]): AiProviderParseResult {
  const usage = emptyUsage();
  const byIndex = new Map<number, ImageItem>();
  let sawTerminal = false;
  let sawFailed = false;
  let model: string | undefined;
  let responseId: string | undefined;
  let created: number | undefined;

  for (const event of events) {
    const object = parseJsonRecord(event.data);
    if (!object) continue;
    const type = event.eventType || stringAt(object, "type") || "";
    if (!type.startsWith("image_generation.") && !type.startsWith("image_edit.")) continue;

    mergeUsage(usage, extractUsageForFormat("openai_images", object));
    model ??= stringAt(object, "model");
    responseId ??= stringAt(object, "request_id") ?? stringAt(object, "id");
    created ??= numberAt(object, "created") ?? numberAt(object, "created_at");

    if (type.endsWith(".failed") || type.endsWith(".error")) {
      sawFailed = true;
      continue;
    }

    const index = numberAt(object, "image_index") ?? numberAt(object, "partial_image_index") ?? 0;
    const item = imageItemFromObject(object);
    const existing = byIndex.get(index) ?? {};
    byIndex.set(index, {
      url: item.url ?? existing.url,
      b64: item.b64 ?? existing.b64,
      mimeType: item.mimeType ?? existing.mimeType,
      size: item.size ?? existing.size,
      format: item.format ?? existing.format,
      revisedPrompt: item.revisedPrompt ?? existing.revisedPrompt,
      background: item.background ?? existing.background,
      error: item.error ?? existing.error,
      text: item.text ?? existing.text,
    });

    if (
      type.endsWith(".completed") ||
      type.endsWith(".succeeded") ||
      type.endsWith(".all_succeeded")
    ) {
      sawTerminal = true;
    }
  }

  const messages: AiConversationMessage[] = [];
  const items = Array.from(byIndex.entries())
    .sort(([a], [b]) => a - b)
    .map(([, item]) => item);
  const message = messageFromImageItems(items, "response.images");
  if (message) messages.push(message);

  return {
    messages,
    usage: finalizeUsage("openai_images", usage),
    model,
    responseId,
    created,
    status: sawFailed ? "failed" : sawTerminal ? "completed" : undefined,
    finishReasons: [],
    complete: sawTerminal && !sawFailed,
  };
}

export function parseOpenAiImagesRequestMessages(
  object: Record<string, unknown>,
): AiConversationMessage[] {
  const messages: AiConversationMessage[] = [];
  const parts: AiConversationPart[] = [];
  const prompt = stringAt(object, "prompt");
  if (prompt) parts.push({ type: "text", text: prompt });

  const referenceImages = object.image;
  const referenceCount = Array.isArray(referenceImages)
    ? referenceImages.length
    : typeof referenceImages === "string" && referenceImages.length > 0
      ? 1
      : 0;
  for (let i = 0; i < referenceCount; i += 1) {
    parts.push({ type: "image", detail: `reference ${i + 1}` });
  }

  const settings: Record<string, unknown> = {};
  for (const key of [
    "size",
    "n",
    "quality",
    "output_format",
    "output_compression",
    "background",
    "moderation",
    "style",
    "aspect_ratio",
    "response_format",
    "watermark",
    "partial_images",
  ]) {
    if (object[key] != null) settings[key] = object[key];
  }
  if (Object.keys(settings).length > 0) {
    parts.push({ type: "data", name: "settings", text: stringifyLimited(settings) });
  }

  const message = makeMessage({
    id: "request.prompt",
    role: "user",
    source: "request",
    parts,
  });
  if (message) messages.push(message);
  return messages;
}
