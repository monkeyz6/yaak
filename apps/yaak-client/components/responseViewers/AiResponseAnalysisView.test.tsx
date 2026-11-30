import { i18n, initializeI18n } from "@yaakapp-internal/i18n";
import type { AiResponseAnalysis } from "@yaakapp-internal/sse";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import { AiResponseAnalysisView } from "./AiResponseAnalysisView";

vi.mock("../core/Button", () => ({
  Button: ({ children }: { children?: ReactNode }) => <button type="button">{children}</button>,
}));

vi.mock("../Markdown", () => ({
  Markdown: ({ children }: { children: string }) => <div>{children}</div>,
}));

vi.mock("@yaakapp-internal/platform", () => ({
  platform: { capabilities: {}, osType: () => "linux" },
  useCapability: () => false,
}));

vi.mock("../CopyIconButton", () => ({
  CopyIconButton: () => <button type="button" />,
}));

vi.mock("../core/Tooltip", () => ({
  Tooltip: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));

const analysis: AiResponseAnalysis = {
  format: "anthropic",
  streaming: true,
  complete: true,
  model: "claude-sonnet-4-5",
  finishReasons: ["stop"],
  requestMessages: [
    {
      id: "request.0",
      role: "user",
      source: "request",
      parts: [{ type: "text", text: "Hello" }],
    },
  ],
  responseMessages: [
    {
      id: "response.0",
      role: "assistant",
      source: "response",
      parts: [
        { type: "reasoning", text: "Thinking" },
        { type: "text", text: "Hi there" },
      ],
    },
  ],
  usage: {
    inputTokens: 10,
    outputTokens: 5,
    totalTokens: 115,
    cacheWriteTokens: 100,
    cacheReadTokens: 50,
    metrics: [],
    costAmounts: [],
  },
  usageIssues: [],
};

describe("AiResponseAnalysisView", () => {
  test("renders usage, cache, and conversation content", async () => {
    await initializeI18n("en");
    const markup = renderToStaticMarkup(<AiResponseAnalysisView analysis={analysis} />);

    expect(markup).toContain("Anthropic");
    expect(markup).toContain("claude-sonnet-4-5");
    expect(markup).toContain("Total tokens");
    expect(markup).toContain("115");
    expect(markup).toContain("Cache write");
    expect(markup).toContain("100");
    expect(markup).toContain("Cache read");
    expect(markup).toContain("50");
    expect(markup).toContain("Hello");
    expect(markup).toContain("Hi there");
    // Reasoning is collapsed behind a disclosure until expanded
    expect(markup).toContain("Reasoning");
    expect(markup).not.toContain("Thinking");
  });

  test("renders Chinese labels", async () => {
    await initializeI18n("en");
    await i18n.changeLanguage("zh-CN");
    const markup = renderToStaticMarkup(<AiResponseAnalysisView analysis={analysis} />);

    expect(markup).toContain("总 Token");
    expect(markup).toContain("缓存写入");
    expect(markup).toContain("缓存读取");
    expect(markup).toContain("思考");
  });

  test("renders cost and outcomes in Chinese without provider item types", async () => {
    await initializeI18n("en");
    await i18n.changeLanguage("zh-CN");
    const analysisWithOutcomes: AiResponseAnalysis = {
      ...analysis,
      status: "completed",
      finishReasons: ["stop"],
      responseMessages: [
        {
          id: "response.function-call",
          role: "assistant",
          source: "response",
          itemType: "function_call",
          parts: [{ type: "text", text: "Tool request" }],
        },
      ],
      usage: {
        ...analysis.usage,
        costAmounts: [{ key: "usage.cost_usd", label: "Cost usd", value: 0.003, currency: "USD" }],
      },
    };
    const markup = renderToStaticMarkup(<AiResponseAnalysisView analysis={analysisWithOutcomes} />);
    const visibleText = markup.replace(/<[^>]*>/g, "");

    expect(visibleText).toContain("费用");
    expect(visibleText.match(/完成/g)).toEqual(["完成"]);
    expect(visibleText).not.toContain("Cost usd");
    expect(visibleText).not.toContain("completed");
    expect(visibleText).not.toContain("function_call");
    expect(markup).toContain('title="completed · stop"');
  });
});

test("usage issues color the affected numbers", () => {
  const withIssues: AiResponseAnalysis = {
    ...analysis,
    usageIssues: [
      {
        ruleId: "reasoning_exceeds_output",
        severity: "error",
        field: "reasoning",
        values: { reasoning: 143, output: 120 },
      },
      {
        ruleId: "cache_exceeds_input",
        severity: "warning",
        field: "cacheRead",
        values: { cache: 500, input: 100 },
      },
    ],
  };
  const markup = renderToStaticMarkup(<AiResponseAnalysisView analysis={withIssues} />);
  expect(markup).toContain("text-danger");
});
