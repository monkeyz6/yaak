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

export function parseGeminiResponseObject(object: Record<string, unknown>): AiProviderParseResult {
  const messages: AiConversationMessage[] = [];
  const finishReasons: string[] = [];
  const candidates = arrayAt(object, "candidates") ?? [];

  candidates.forEach((candidateValue, index) => {
    if (!isRecord(candidateValue)) return;
    const finishReason =
      stringAt(candidateValue, "finishReason") ?? stringAt(candidateValue, "finish_reason");
    if (finishReason) finishReasons.push(finishReason);
    const content = candidateValue.content;
    if (!isRecord(content)) return;
    const message = geminiMessageFromContent(
      content,
      `response.candidates.${index}`,
      "response",
      finishReason,
    );
    if (message) messages.push(message);
  });

  return {
    messages,
    usage: extractUsageForFormat("gemini", object),
    model: stringAt(object, "modelVersion") ?? stringAt(object, "model"),
    responseId: stringAt(object, "responseId") ?? stringAt(object, "response_id"),
    finishReasons: uniqueSorted(finishReasons),
    complete: true,
  };
}

interface GeminiCandidateAccumulator {
  index: number;
  role?: string;
  parts: AiConversationPart[];
  finishReason?: string;
}

export function parseGeminiStream(events: ParsedSsePayload[]): AiProviderParseResult {
  const usage = emptyUsage();
  const candidates = new Map<number, GeminiCandidateAccumulator>();
  let model: string | undefined;
  let responseId: string | undefined;

  for (const event of events) {
    const object = parseEventObject(event);
    if (!object) continue;
    mergeUsage(usage, extractUsageForFormat("gemini", object));
    model ??= stringAt(object, "modelVersion") ?? stringAt(object, "model");
    responseId ??= stringAt(object, "responseId") ?? stringAt(object, "response_id");

    for (const candidateValue of arrayAt(object, "candidates") ?? []) {
      if (!isRecord(candidateValue)) continue;
      const index = numberAt(candidateValue, "index") ?? 0;
      const accumulator = ensureGeminiCandidate(candidates, index);
      accumulator.finishReason =
        stringAt(candidateValue, "finishReason") ??
        stringAt(candidateValue, "finish_reason") ??
        accumulator.finishReason;
      const content = candidateValue.content;
      if (!isRecord(content)) continue;
      accumulator.role ??= stringAt(content, "role") ?? "assistant";
      accumulator.parts.push(...geminiPartsFromParts(arrayAt(content, "parts")));
    }
  }

  const messages: AiConversationMessage[] = [];
  for (const candidate of Array.from(candidates.values()).sort((a, b) => a.index - b.index)) {
    const message = makeMessage({
      id: `response.candidates.${candidate.index}`,
      role: candidate.role ?? "assistant",
      source: "response",
      parts: mergeAdjacentGeminiParts(candidate.parts),
      finishReason: candidate.finishReason,
    });
    if (message) messages.push(message);
  }

  return {
    messages,
    usage: finalizeUsage("gemini", usage),
    model,
    responseId,
    finishReasons: uniqueSorted(
      Array.from(candidates.values()).map((candidate) => candidate.finishReason),
    ),
    complete: Array.from(candidates.values()).some((candidate) => candidate.finishReason != null),
  };
}

export function parseGeminiRequestMessages(
  object: Record<string, unknown>,
): AiConversationMessage[] {
  const messages: AiConversationMessage[] = [];
  const systemInstruction = object.systemInstruction ?? object.system_instruction;
  if (isRecord(systemInstruction)) {
    const message = geminiMessageFromParts(
      arrayAt(systemInstruction, "parts"),
      "request.system",
      "request",
      "system",
    );
    if (message) messages.push(message);
  }

  const contents = arrayAt(object, "contents") ?? [];
  contents.forEach((contentValue, index) => {
    if (!isRecord(contentValue)) return;
    const message = geminiMessageFromContent(contentValue, `request.contents.${index}`, "request");
    if (message) messages.push(message);
  });
  return messages;
}

function geminiMessageFromContent(
  content: Record<string, unknown>,
  id: string,
  source: "request" | "response",
  finishReason?: string,
): AiConversationMessage | null {
  return geminiMessageFromParts(
    arrayAt(content, "parts"),
    id,
    source,
    stringAt(content, "role") ?? (source === "response" ? "assistant" : "user"),
    finishReason,
  );
}

function geminiMessageFromParts(
  partValues: unknown[] | undefined,
  id: string,
  source: "request" | "response",
  role: string,
  finishReason?: string,
): AiConversationMessage | null {
  return makeMessage({
    id,
    role,
    source,
    parts: mergeAdjacentGeminiParts(geminiPartsFromParts(partValues)),
    finishReason,
  });
}

function geminiPartsFromParts(partValues: unknown[] | undefined): AiConversationPart[] {
  const parts: AiConversationPart[] = [];
  for (const partValue of partValues ?? []) {
    if (!isRecord(partValue)) continue;
    parts.push(geminiPartFromPart(partValue));
  }
  return parts.filter(
    (part) =>
      part.text != null ||
      part.name != null ||
      part.detail != null ||
      part.mimeType != null ||
      part.href != null,
  );
}

function geminiPartFromPart(part: Record<string, unknown>): AiConversationPart {
  const text = stringAt(part, "text");
  if (text != null) {
    return { type: part.thought === true ? "reasoning" : "text", text };
  }

  const inlineData = part.inlineData ?? part.inline_data;
  if (isRecord(inlineData)) {
    const mimeType = stringAt(inlineData, "mimeType") ?? stringAt(inlineData, "mime_type");
    const data = stringAt(inlineData, "data");
    const type = mimeType?.startsWith("image/")
      ? "image"
      : mimeType?.startsWith("audio/")
        ? "audio"
        : "file";
    return {
      type,
      mimeType,
      href:
        type === "image" && data != null
          ? `data:${mimeType ?? "image/png"};base64,${data}`
          : undefined,
      detail:
        type === "image"
          ? byteLengthLabel(data ? base64ByteLength(data) : undefined)
          : mediaDetail(
              "Inline data",
              mimeType,
              byteLengthLabel(data ? base64ByteLength(data) : undefined),
            ),
    };
  }

  const fileData = part.fileData ?? part.file_data;
  if (isRecord(fileData)) {
    const mimeType = stringAt(fileData, "mimeType") ?? stringAt(fileData, "mime_type");
    return {
      type: mimeType?.startsWith("image/")
        ? "image"
        : mimeType?.startsWith("audio/")
          ? "audio"
          : "file",
      mimeType,
      href:
        mimeType?.startsWith("image/") === true
          ? (stringAt(fileData, "fileUri") ?? stringAt(fileData, "file_uri"))
          : undefined,
      name: stringAt(fileData, "fileUri") ?? stringAt(fileData, "file_uri"),
      detail: mimeType?.startsWith("image/") === true ? undefined : mediaDetail("File", mimeType),
    };
  }

  const functionCall = part.functionCall ?? part.function_call;
  if (isRecord(functionCall)) {
    return {
      type: "tool_call",
      name: stringAt(functionCall, "name") ?? "tool",
      text: stringifyLimited(functionCall.args ?? {}),
      language: "json",
    };
  }

  const functionResponse = part.functionResponse ?? part.function_response;
  if (isRecord(functionResponse)) {
    return {
      type: "tool_result",
      name: stringAt(functionResponse, "name") ?? "tool",
      text: stringifyLimited(functionResponse.response ?? {}),
    };
  }

  const executableCode = part.executableCode ?? part.executable_code;
  if (isRecord(executableCode)) {
    return {
      type: "data",
      name: stringAt(executableCode, "language") ?? "code",
      text: stringAt(executableCode, "code") ?? stringifyLimited(executableCode),
      language: stringAt(executableCode, "language")?.toLowerCase(),
    };
  }

  const codeExecutionResult = part.codeExecutionResult ?? part.code_execution_result;
  if (isRecord(codeExecutionResult)) {
    return {
      type: "tool_result",
      name: stringAt(codeExecutionResult, "outcome") ?? "code execution",
      text: stringAt(codeExecutionResult, "output") ?? stringifyLimited(codeExecutionResult),
    };
  }

  return { type: "data", name: "part", text: stringifyLimited(part) };
}

function mergeAdjacentGeminiParts(parts: AiConversationPart[]): AiConversationPart[] {
  const merged: AiConversationPart[] = [];
  for (const part of parts) {
    const previous = merged[merged.length - 1];
    if (
      previous &&
      previous.type === part.type &&
      (part.type === "text" || part.type === "reasoning") &&
      part.text != null
    ) {
      previous.text = `${previous.text ?? ""}${part.text}`;
    } else {
      merged.push({ ...part });
    }
  }
  return merged;
}

function ensureGeminiCandidate(
  candidates: Map<number, GeminiCandidateAccumulator>,
  index: number,
): GeminiCandidateAccumulator {
  const existing = candidates.get(index);
  if (existing) return existing;
  const created: GeminiCandidateAccumulator = { index, parts: [] };
  candidates.set(index, created);
  return created;
}

function parseEventObject(event: ParsedSsePayload): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(event.data);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
