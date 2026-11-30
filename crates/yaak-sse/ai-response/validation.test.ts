import { describe, expect, test } from "vitest";
import { analyzeAiResponse } from "./index";
import type { AiUsageIssue } from "./types";

function analyzeJson(body: unknown) {
  const result = analyzeAiResponse({ responseText: JSON.stringify(body) });
  expect(result).not.toBeNull();
  return result!;
}

function analyzeSse(events: Array<Record<string, unknown>>) {
  const text =
    events.map((e) => `data: ${JSON.stringify(e)}`).join("\n\n") + "\n\ndata: [DONE]\n\n";
  const result = analyzeAiResponse({ responseText: text, eventStream: true });
  expect(result).not.toBeNull();
  return result!;
}

function openAiChatBody(usage: Record<string, unknown> | undefined) {
  return {
    id: "chatcmpl-1",
    object: "chat.completion",
    model: "gpt-test",
    choices: [
      {
        index: 0,
        finish_reason: "stop",
        message: { role: "assistant", content: "1 2 3 4 5" },
      },
    ],
    ...(usage === undefined ? {} : { usage }),
  };
}

function issuesByRule(issues: AiUsageIssue[], ruleId: string) {
  return issues.filter((issue) => issue.ruleId === ruleId);
}

const CLEAN_USAGE = { prompt_tokens: 26, completion_tokens: 120, total_tokens: 146 };

describe("usage validation", () => {
  test("clean OpenAI chat response produces no issues", () => {
    const result = analyzeJson(openAiChatBody(CLEAN_USAGE));
    expect(result.usageIssues).toEqual([]);
  });

  test("reasoning tokens exceeding output is an error (the mockup case)", () => {
    const result = analyzeJson(
      openAiChatBody({
        prompt_tokens: 26,
        completion_tokens: 120,
        total_tokens: 146,
        completion_tokens_details: { reasoning_tokens: 143 },
      }),
    );
    const matches = issuesByRule(result.usageIssues, "reasoning_exceeds_output");
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({
      severity: "error",
      field: "reasoning",
      values: { reasoning: 143, output: 120 },
    });
  });

  test("reasoning within output is fine for OpenAI, and Gemini thoughts are exempt", () => {
    const ok = analyzeJson(
      openAiChatBody({
        ...CLEAN_USAGE,
        completion_tokens_details: { reasoning_tokens: 100 },
      }),
    );
    expect(issuesByRule(ok.usageIssues, "reasoning_exceeds_output")).toEqual([]);

    const gemini = analyzeJson({
      candidates: [{ content: { parts: [{ text: "hi" }], role: "model" }, finishReason: "STOP" }],
      usageMetadata: {
        promptTokenCount: 10,
        candidatesTokenCount: 5,
        thoughtsTokenCount: 40,
        totalTokenCount: 55,
      },
    });
    expect(issuesByRule(gemini.usageIssues, "reasoning_exceeds_output")).toEqual([]);
  });

  test("negative token values are errors even though display clamps them", () => {
    const result = analyzeJson(
      openAiChatBody({ prompt_tokens: -5, completion_tokens: 10, total_tokens: 5 }),
    );
    const matches = issuesByRule(result.usageIssues, "negative_tokens");
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({
      severity: "error",
      values: { key: "prompt_tokens", value: -5 },
    });
  });

  test("total mismatch is an error for OpenAI and a warning for Gemini", () => {
    const openai = analyzeJson(
      openAiChatBody({ prompt_tokens: 26, completion_tokens: 120, total_tokens: 999 }),
    );
    expect(issuesByRule(openai.usageIssues, "total_mismatch")).toMatchObject([
      { severity: "error", field: "total", values: { total: 999, expected: 146 } },
    ]);

    const gemini = analyzeJson({
      candidates: [{ content: { parts: [{ text: "hi" }], role: "model" } }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 50 },
    });
    expect(issuesByRule(gemini.usageIssues, "total_mismatch")).toMatchObject([
      { severity: "warning", values: { total: 50, expected: 15 } },
    ]);

    // exact sums pass: OpenAI
    expect(
      issuesByRule(analyzeJson(openAiChatBody(CLEAN_USAGE)).usageIssues, "total_mismatch"),
    ).toEqual([]);
  });

  test("cache read larger than input is an error for OpenAI but ignored for Anthropic", () => {
    const openai = analyzeJson(
      openAiChatBody({
        prompt_tokens: 100,
        completion_tokens: 10,
        total_tokens: 110,
        prompt_tokens_details: { cached_tokens: 500 },
      }),
    );
    expect(issuesByRule(openai.usageIssues, "cache_exceeds_input")).toMatchObject([
      { severity: "error", field: "cacheRead", values: { cache: 500, input: 100 } },
    ]);

    // Anthropic: cache reads are disjoint from input_tokens — large cache is normal
    const anthropic = analyzeJson({
      type: "message",
      role: "assistant",
      model: "claude-test",
      content: [{ type: "text", text: "hi" }],
      usage: { input_tokens: 20, output_tokens: 5, cache_read_input_tokens: 50000 },
    });
    expect(issuesByRule(anthropic.usageIssues, "cache_exceeds_input")).toEqual([]);
    expect(anthropic.usageIssues).toEqual([]);
  });

  test("missing usage: non-stream warns, OpenAI stream exempt, Anthropic stream warns", () => {
    const nonStream = analyzeJson(openAiChatBody(undefined));
    expect(issuesByRule(nonStream.usageIssues, "missing_usage")).toMatchObject([
      { severity: "warning", field: "usage" },
    ]);

    const openaiStream = analyzeSse([
      {
        object: "chat.completion.chunk",
        choices: [{ index: 0, delta: { role: "assistant", content: "hi" } }],
      },
    ]);
    expect(issuesByRule(openaiStream.usageIssues, "missing_usage")).toEqual([]);

    const anthropicStream = analyzeSse([
      {
        type: "message_start",
        message: {
          type: "message",
          role: "assistant",
          content: [],
          model: "claude-test",
        },
      },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hi" } },
    ]);
    expect(issuesByRule(anthropicStream.usageIssues, "missing_usage")).toMatchObject([
      { severity: "warning" },
    ]);
  });

  test("usage present but output missing warns per field", () => {
    const result = analyzeJson(openAiChatBody({ prompt_tokens: 10 }));
    const matches = issuesByRule(result.usageIssues, "missing_key_field");
    const fields = matches.map((m) => m.field).sort();
    expect(fields).toEqual(["output", "total"]);
    expect(matches.every((m) => m.severity === "warning")).toBe(true);
  });

  test("string-typed token values warn, but null absence does not", () => {
    const result = analyzeJson(
      openAiChatBody({
        prompt_tokens: 10,
        completion_tokens: "20",
        total_tokens: 30,
      }),
    );
    const matches = issuesByRule(result.usageIssues, "invalid_field_type");
    expect(matches.map((m) => m.values?.key)).toEqual(["completion_tokens"]);

    // nulls are how real providers express absent optional fields — not an anomaly
    const withNulls = analyzeJson(
      openAiChatBody({
        prompt_tokens: 10,
        completion_tokens: 20,
        total_tokens: 30,
        prompt_tokens_details: null,
      }),
    );
    expect(issuesByRule(withNulls.usageIssues, "invalid_field_type")).toEqual([]);
  });

  test("zero output with visible content warns; zero output without content does not", () => {
    const withContent = analyzeJson(
      openAiChatBody({ prompt_tokens: 10, completion_tokens: 0, total_tokens: 10 }),
    );
    expect(issuesByRule(withContent.usageIssues, "zero_output_with_content")).toHaveLength(1);

    const emptyContent = analyzeJson({
      id: "chatcmpl-2",
      object: "chat.completion",
      choices: [{ index: 0, finish_reason: "length", message: { role: "assistant", content: "" } }],
      usage: { prompt_tokens: 10, completion_tokens: 0, total_tokens: 10 },
    });
    expect(issuesByRule(emptyContent.usageIssues, "zero_output_with_content")).toEqual([]);
  });

  test("decreasing usage across stream chunks conflicts", () => {
    const result = analyzeSse([
      {
        object: "chat.completion.chunk",
        choices: [{ index: 0, delta: { role: "assistant", content: "a" } }],
        usage: { prompt_tokens: 10, completion_tokens: 90, total_tokens: 100 },
      },
      {
        object: "chat.completion.chunk",
        choices: [{ index: 0, delta: { content: "b" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 40, total_tokens: 50 },
      },
    ]);
    const matches = issuesByRule(result.usageIssues, "stream_usage_conflict");
    expect(matches.length).toBeGreaterThanOrEqual(1);
    expect(matches[0]).toMatchObject({ severity: "warning" });
    expect(matches[0].values).toMatchObject({ earlier: 90, later: 40 });
  });

  test("monotonically increasing stream usage does not conflict", () => {
    const result = analyzeSse([
      {
        object: "chat.completion.chunk",
        choices: [{ index: 0, delta: { role: "assistant", content: "a" } }],
        usage: { prompt_tokens: 10, completion_tokens: 40, total_tokens: 50 },
      },
      {
        object: "chat.completion.chunk",
        choices: [{ index: 0, delta: { content: "b" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 90, total_tokens: 100 },
      },
    ]);
    expect(issuesByRule(result.usageIssues, "stream_usage_conflict")).toEqual([]);
  });
});

describe("issue deduplication", () => {
  test("a negative field is not also reported missing", () => {
    const result = analyzeJson(
      openAiChatBody({ prompt_tokens: -5, completion_tokens: 10, total_tokens: 5 }),
    );
    expect(issuesByRule(result.usageIssues, "negative_tokens")).toHaveLength(1);
    expect(
      issuesByRule(result.usageIssues, "missing_key_field").filter((i) => i.field === "input"),
    ).toEqual([]);
  });

  test("a string-typed field is not also reported missing", () => {
    const result = analyzeJson(
      openAiChatBody({ prompt_tokens: 10, completion_tokens: "20", total_tokens: 30 }),
    );
    expect(
      issuesByRule(result.usageIssues, "missing_key_field").filter((i) => i.field === "output"),
    ).toEqual([]);
  });
});
