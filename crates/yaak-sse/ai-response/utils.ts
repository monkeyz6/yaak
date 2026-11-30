import type { AiConversationMessage, AiConversationPart, AiConversationPartType } from "./types";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

export function parseJsonRecord(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function stringAt(value: unknown, path: string): string | undefined {
  const current = valueAt(value, path);
  return typeof current === "string" && current.length > 0 ? current : undefined;
}

export function numberAt(value: unknown, path: string): number | undefined {
  const current = valueAt(value, path);
  return typeof current === "number" && Number.isFinite(current) ? current : undefined;
}

export function booleanAt(value: unknown, path: string): boolean | undefined {
  const current = valueAt(value, path);
  return typeof current === "boolean" ? current : undefined;
}

export function recordAt(value: unknown, path: string): Record<string, unknown> | undefined {
  const current = valueAt(value, path);
  return isRecord(current) ? current : undefined;
}

export function arrayAt(value: unknown, path: string): unknown[] | undefined {
  const current = valueAt(value, path);
  return Array.isArray(current) ? current : undefined;
}

export function valueAt(value: unknown, path: string): unknown {
  let current: unknown = value;
  for (const part of path.split(".")) {
    if (!isRecord(current)) return undefined;
    current = current[part];
  }
  return current;
}

export function stringifyLimited(value: unknown, maxChars = 12_000): string {
  let text: string;
  if (typeof value === "string") {
    text = value;
  } else {
    try {
      text = JSON.stringify(value, null, 2) ?? String(value);
    } catch {
      text = String(value);
    }
  }
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n… truncated (${text.length} characters)`;
}

export function humanizeKey(key: string): string {
  const last = key.split(".").pop() ?? key;
  return last
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^./, (c) => c.toUpperCase());
}

export function appendPartText(
  parts: AiConversationPart[],
  type: AiConversationPartType,
  text: string | undefined,
): void {
  if (text == null || text.length === 0) return;
  const existing = parts.find((part) => part.type === type && part.name == null);
  if (existing) {
    existing.text = `${existing.text ?? ""}${text}`;
  } else {
    parts.push({ type, text });
  }
}

export function prependOrAppendPart(parts: AiConversationPart[], part: AiConversationPart): void {
  if (part.text == null && part.detail == null && part.name == null && part.mimeType == null) {
    return;
  }
  parts.push(part);
}

export function makeMessage({
  id,
  role,
  source,
  parts,
  finishReason,
  itemType,
}: {
  id: string;
  role: string | undefined;
  source: AiConversationMessage["source"];
  parts: AiConversationPart[];
  finishReason?: string;
  itemType?: string;
}): AiConversationMessage | null {
  const meaningfulParts = parts.filter(
    (part) =>
      (part.text != null && part.text.length > 0) ||
      part.name != null ||
      part.detail != null ||
      part.mimeType != null ||
      part.href != null,
  );
  if (meaningfulParts.length === 0) return null;
  return {
    id,
    role: normalizeRole(role),
    source,
    parts: meaningfulParts,
    finishReason,
    itemType,
  };
}

export function normalizeRole(role: string | undefined): string {
  const normalized = role?.trim().toLowerCase();
  if (normalized === "model") return "assistant";
  if (normalized === "developer") return "system";
  if (normalized === "assistant" || normalized === "system" || normalized === "user") {
    return normalized;
  }
  if (normalized === "tool" || normalized === "function") return "tool";
  return normalized || "assistant";
}

export function uniqueSorted(values: Array<string | undefined>): string[] {
  return Array.from(
    new Set(values.filter((value): value is string => value != null && value !== "")),
  ).sort();
}

export function mediaDetail(kind: string, mimeType?: string, extra?: string): string {
  void mimeType;
  return [kind, extra]
    .filter((value): value is string => value != null && value !== "")
    .join(" · ");
}

export function byteLengthLabel(byteLength: number | undefined): string | undefined {
  if (byteLength == null || !Number.isFinite(byteLength)) return undefined;
  if (byteLength < 1024) return `${byteLength} B`;
  if (byteLength < 1024 * 1024) return `${(byteLength / 1024).toFixed(1)} KB`;
  return `${(byteLength / (1024 * 1024)).toFixed(1)} MB`;
}

export function base64ByteLength(data: string): number | undefined {
  if (data.length === 0) return 0;
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((data.length * 3) / 4) - padding);
}
