import { initializeI18n } from "@yaakapp-internal/i18n";
import type { AiResponseAnalysis } from "@yaakapp-internal/sse";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import { AiResponseAnalysisView } from "./AiResponseAnalysisView";

vi.mock("../core/Button", () => ({
  Button: ({ children }: { children?: ReactNode }) => <button type="button">{children}</button>,
}));

vi.mock("./Markdown", () => ({
  Markdown: ({ text }: { text: string }) => <div>{text}</div>,
}));

vi.mock("@yaakapp-internal/platform", () => ({
  platform: { capabilities: {}, osType: () => "linux" },
  useCapability: () => false,
}));

vi.mock("../CopyIconButton", () => ({
  CopyIconButton: () => <button type="button" />,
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
};

describe("AiResponseAnalysisView", () => {
  test("renders token, cache, input, output, and conversation content", async () => {
    await initializeI18n("en");
    const markup = renderToStaticMarkup(<AiResponseAnalysisView analysis={analysis} />);

    expect(markup).toContain("Anthropic Messages");
    expect(markup).toContain("claude-sonnet-4-5");
    expect(markup).toContain("Total tokens");
    expect(markup).toContain("115");
    expect(markup).toContain("Cache write");
    expect(markup).toContain("100");
    expect(markup).toContain("Cache read");
    expect(markup).toContain("50");
    expect(markup).toContain("Request input");
    expect(markup).toContain("Hello");
    expect(markup).toContain("Response output");
    expect(markup).toContain("Hi there");
  });
});
