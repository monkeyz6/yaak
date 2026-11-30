import { describe, expect, it } from "vitest";
import { analyzeAiResponse } from "./ai-response";

function sse(events: Array<string | Record<string, unknown>>): string {
  return events
    .map((event) => {
      if (typeof event === "string") return `data: ${event}\n\n`;
      const isWrapper = "data" in event;
      const payload = isWrapper ? event.data : event;
      const data = typeof payload === "string" ? payload : JSON.stringify(payload);
      const type = isWrapper && typeof event.type === "string" ? event.type : undefined;
      return `${type ? `event: ${type}\n` : ""}data: ${data}\n\n`;
    })
    .join("");
}

describe("analyzeAiResponse", () => {
  it("parses non-streaming OpenAI Chat Completions with request context, usage, cache, reasoning, and cost", () => {
    const request = {
      model: "gpt-5-mini",
      messages: [
        { role: "system", content: "Be concise" },
        {
          role: "user",
          content: [
            { type: "text", text: "Say hello" },
            { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
          ],
        },
      ],
    };
    const response = {
      id: "chatcmpl-1",
      object: "chat.completion",
      created: 123,
      model: "gpt-5-mini",
      choices: [
        {
          index: 0,
          finish_reason: "stop",
          message: {
            role: "assistant",
            content: "Hello!",
            reasoning_content: "Need a greeting",
          },
        },
      ],
      usage: {
        prompt_tokens: 20,
        completion_tokens: 7,
        total_tokens: 27,
        prompt_tokens_details: { cached_tokens: 5, audio_tokens: 0 },
        completion_tokens_details: { reasoning_tokens: 2 },
        cost: 0.00042,
      },
    };

    const result = analyzeAiResponse({
      responseText: JSON.stringify(response),
      requestText: JSON.stringify(request),
    });

    expect(result?.format).toBe("openai_chat");
    expect(result?.streaming).toBe(false);
    expect(result?.model).toBe("gpt-5-mini");
    expect(result?.usage.inputTokens).toBe(20);
    expect(result?.usage.outputTokens).toBe(7);
    expect(result?.usage.totalTokens).toBe(27);
    expect(result?.usage.cacheReadTokens).toBe(5);
    expect(result?.usage.reasoningTokens).toBe(2);
    expect(result?.usage.costAmounts).toEqual([
      expect.objectContaining({ key: "usage.cost", value: 0.00042 }),
    ]);
    expect(result?.requestMessages.map((m) => m.role)).toEqual(["system", "user"]);
    expect(result?.requestMessages[1]?.parts.map((p) => p.type)).toEqual(["text", "image"]);
    expect(result?.responseMessages[0]?.parts.map((p) => p.type)).toEqual(["text", "reasoning"]);
    expect(result?.responseMessages[0]?.parts[0]?.text).toBe("Hello!");
  });

  it("reconstructs streamed OpenAI Chat Completions text, reasoning, tool calls, and final usage", () => {
    const stream = sse([
      { choices: [{ index: 0, delta: { role: "assistant", reasoning_content: "think " } }] },
      { choices: [{ index: 0, delta: { reasoning_content: "well", content: "Hel" } }] },
      {
        choices: [
          {
            index: 0,
            delta: {
              content: "lo",
              tool_calls: [
                {
                  index: 0,
                  id: "call_1",
                  type: "function",
                  function: { name: "get_weather", arguments: '{"city":' },
                },
              ],
            },
          },
        ],
      },
      {
        choices: [
          { index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '"Paris"}' } }] } },
        ],
      },
      {
        choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
        usage: { prompt_tokens: 9, completion_tokens: 4, total_tokens: 13 },
      },
      "[DONE]",
    ]);

    const result = analyzeAiResponse({ responseText: stream, eventStream: true });
    expect(result?.format).toBe("openai_chat");
    expect(result?.complete).toBe(true);
    expect(result?.usage.totalTokens).toBe(13);
    const parts = result?.responseMessages[0]?.parts ?? [];
    expect(parts.find((p) => p.type === "reasoning")?.text).toBe("think well");
    expect(
      parts
        .filter((p) => p.type === "text")
        .map((p) => p.text)
        .join(""),
    ).toBe("Hello");
    expect(parts.find((p) => p.type === "tool_call")).toEqual(
      expect.objectContaining({ name: "get_weather", text: '{"city":"Paris"}' }),
    );
  });

  it("parses non-streaming OpenAI Responses output and usage details", () => {
    const response = {
      id: "resp_1",
      object: "response",
      created_at: 456,
      status: "completed",
      model: "gpt-5",
      output: [
        { type: "reasoning", summary: [{ type: "summary_text", text: "Reasoned" }] },
        {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "Answer" }],
        },
        { type: "function_call", name: "lookup", arguments: '{"q":"x"}', call_id: "call_1" },
      ],
      usage: {
        input_tokens: 30,
        input_tokens_details: { cached_tokens: 12 },
        output_tokens: 9,
        output_tokens_details: { reasoning_tokens: 3 },
        total_tokens: 39,
      },
    };

    const result = analyzeAiResponse({ responseText: JSON.stringify(response) });
    expect(result?.format).toBe("openai_responses");
    expect(result?.usage.cacheReadTokens).toBe(12);
    expect(result?.usage.reasoningTokens).toBe(3);
    expect(result?.responseMessages.map((m) => m.itemType)).toEqual([
      "reasoning",
      "message",
      "function_call",
    ]);
    expect(result?.responseMessages[1]?.parts[0]?.text).toBe("Answer");
  });

  it("uses response.completed to reconstruct streamed OpenAI Responses", () => {
    const finalResponse = {
      id: "resp_2",
      object: "response",
      status: "completed",
      model: "gpt-5",
      output: [
        {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "Streamed answer" }],
        },
      ],
      usage: { input_tokens: 8, output_tokens: 4, total_tokens: 12 },
    };
    const stream = sse([
      {
        type: "response.created",
        response: { id: "resp_2", object: "response", status: "in_progress" },
      },
      {
        type: "response.output_text.delta",
        item_id: "msg_1",
        output_index: 0,
        content_index: 0,
        delta: "ignored once final exists",
      },
      { type: "response.completed", response: finalResponse },
    ]);

    const result = analyzeAiResponse({ responseText: stream, eventStream: true });
    expect(result?.format).toBe("openai_responses");
    expect(result?.complete).toBe(true);
    expect(result?.responseMessages).toHaveLength(1);
    expect(result?.responseMessages[0]?.parts[0]?.text).toBe("Streamed answer");
    expect(result?.usage.totalTokens).toBe(12);
  });

  it("parses Anthropic responses including cache write/read billing tokens and tool use", () => {
    const request = {
      model: "claude-sonnet-4-5",
      max_tokens: 200,
      system: "Be helpful",
      messages: [{ role: "user", content: "What is the weather?" }],
    };
    const response = {
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: "claude-sonnet-4-5",
      content: [
        { type: "thinking", thinking: "Need weather lookup" },
        { type: "text", text: "I will check." },
        { type: "tool_use", id: "toolu_1", name: "weather", input: { city: "Paris" } },
      ],
      stop_reason: "tool_use",
      usage: {
        input_tokens: 20,
        cache_creation_input_tokens: 100,
        cache_read_input_tokens: 50,
        output_tokens: 15,
        service_tier: "standard",
      },
    };

    const result = analyzeAiResponse({
      responseText: JSON.stringify(response),
      requestText: JSON.stringify(request),
    });
    expect(result?.format).toBe("anthropic");
    expect(result?.usage.inputTokens).toBe(20);
    expect(result?.usage.outputTokens).toBe(15);
    expect(result?.usage.cacheWriteTokens).toBe(100);
    expect(result?.usage.cacheReadTokens).toBe(50);
    expect(result?.usage.totalTokens).toBe(185);
    expect(result?.usage.totalTokensEstimated).toBe(true);
    expect(result?.requestMessages.map((m) => m.role)).toEqual(["system", "user"]);
    expect(result?.responseMessages[0]?.parts.map((p) => p.type)).toEqual([
      "reasoning",
      "text",
      "tool_call",
    ]);
  });

  it("reconstructs streamed Anthropic text, thinking, tool input, and split usage", () => {
    const stream = sse([
      {
        type: "message_start",
        data: {
          type: "message_start",
          message: {
            id: "msg_2",
            type: "message",
            role: "assistant",
            model: "claude-sonnet-4-5",
            usage: { input_tokens: 11, cache_read_input_tokens: 7, output_tokens: 1 },
          },
        },
      },
      {
        type: "content_block_start",
        data: {
          type: "content_block_start",
          index: 0,
          content_block: { type: "thinking", thinking: "" },
        },
      },
      {
        type: "content_block_delta",
        data: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "thinking_delta", thinking: "think" },
        },
      },
      {
        type: "content_block_start",
        data: { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
      },
      {
        type: "content_block_delta",
        data: {
          type: "content_block_delta",
          index: 1,
          delta: { type: "text_delta", text: "Answer" },
        },
      },
      {
        type: "content_block_start",
        data: {
          type: "content_block_start",
          index: 2,
          content_block: { type: "tool_use", id: "toolu_2", name: "lookup", input: {} },
        },
      },
      {
        type: "content_block_delta",
        data: {
          type: "content_block_delta",
          index: 2,
          delta: { type: "input_json_delta", partial_json: '{"q":"x"}' },
        },
      },
      {
        type: "message_delta",
        data: {
          type: "message_delta",
          delta: { stop_reason: "tool_use" },
          usage: { output_tokens: 20 },
        },
      },
      { type: "message_stop", data: { type: "message_stop" } },
    ]);

    const result = analyzeAiResponse({ responseText: stream, eventStream: true });
    expect(result?.format).toBe("anthropic");
    expect(result?.complete).toBe(true);
    expect(result?.usage.inputTokens).toBe(11);
    expect(result?.usage.outputTokens).toBe(20);
    expect(result?.usage.cacheReadTokens).toBe(7);
    expect(result?.responseMessages[0]?.parts.map((p) => p.type)).toEqual([
      "reasoning",
      "text",
      "tool_call",
    ]);
    expect(result?.responseMessages[0]?.parts[2]?.text).toBe('{"q":"x"}');
  });

  it("parses Gemini responses with cached content, thoughts, media metadata, and usage", () => {
    const request = {
      systemInstruction: { parts: [{ text: "Be concise" }] },
      contents: [{ role: "user", parts: [{ text: "Describe this" }] }],
    };
    const response = {
      responseId: "resp-gemini",
      modelVersion: "gemini-2.5-flash",
      candidates: [
        {
          index: 0,
          finishReason: "STOP",
          content: {
            role: "model",
            parts: [
              { thought: true, text: "thinking" },
              { text: "Answer" },
              { inlineData: { mimeType: "image/png", data: "AAAA" } },
            ],
          },
        },
      ],
      usageMetadata: {
        promptTokenCount: 40,
        candidatesTokenCount: 10,
        thoughtsTokenCount: 5,
        totalTokenCount: 55,
        cachedContentTokenCount: 15,
      },
    };

    const result = analyzeAiResponse({
      responseText: JSON.stringify(response),
      requestText: JSON.stringify(request),
    });
    expect(result?.format).toBe("gemini");
    expect(result?.usage.inputTokens).toBe(40);
    expect(result?.usage.outputTokens).toBe(10);
    expect(result?.usage.reasoningTokens).toBe(5);
    expect(result?.usage.totalTokens).toBe(55);
    expect(result?.usage.cacheReadTokens).toBe(15);
    expect(result?.requestMessages.map((m) => m.role)).toEqual(["system", "user"]);
    expect(result?.responseMessages[0]?.parts.map((p) => p.type)).toEqual([
      "reasoning",
      "text",
      "image",
    ]);
    expect(result?.responseMessages[0]?.parts[2]?.detail).toContain("3 B");
  });

  it("reconstructs streamed Gemini text and final usage", () => {
    const stream = sse([
      { candidates: [{ index: 0, content: { role: "model", parts: [{ text: "Hel" }] } }] },
      { candidates: [{ index: 0, content: { role: "model", parts: [{ text: "lo" }] } }] },
      {
        candidates: [{ index: 0, finishReason: "STOP", content: { role: "model", parts: [] } }],
        usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2, totalTokenCount: 7 },
      },
    ]);

    const result = analyzeAiResponse({ responseText: stream, eventStream: true });
    expect(result?.format).toBe("gemini");
    expect(result?.complete).toBe(true);
    expect(result?.responseMessages[0]?.parts).toEqual([{ type: "text", text: "Hello" }]);
    expect(result?.usage.totalTokens).toBe(7);
  });

  it("parses Gemini function calls and responses in request context", () => {
    const request = {
      contents: [
        { role: "user", parts: [{ text: "weather?" }] },
        { role: "model", parts: [{ functionCall: { name: "weather", args: { city: "Paris" } } }] },
        {
          role: "user",
          parts: [{ functionResponse: { name: "weather", response: { temp: 20 } } }],
        },
      ],
    };
    const response = {
      candidates: [{ content: { role: "model", parts: [{ text: "20 degrees" }] } }],
    };
    const result = analyzeAiResponse({
      responseText: JSON.stringify(response),
      requestText: JSON.stringify(request),
    });
    expect(result?.requestMessages[1]?.parts[0]).toEqual(
      expect.objectContaining({ type: "tool_call", name: "weather" }),
    );
    expect(result?.requestMessages[2]?.parts[0]).toEqual(
      expect.objectContaining({ type: "tool_result", name: "weather" }),
    );
  });

  it("reconstructs streamed OpenAI Responses deltas when no completed event arrives", () => {
    const stream = sse([
      {
        type: "response.created",
        data: {
          type: "response.created",
          response: {
            id: "resp_partial",
            object: "response",
            status: "in_progress",
            model: "gpt-5",
          },
        },
      },
      {
        type: "response.output_item.added",
        data: {
          type: "response.output_item.added",
          output_index: 0,
          item: { id: "msg_1", type: "message", role: "assistant", content: [] },
        },
      },
      {
        type: "response.output_text.delta",
        data: {
          type: "response.output_text.delta",
          item_id: "msg_1",
          output_index: 0,
          content_index: 0,
          delta: "Hel",
        },
      },
      {
        type: "response.output_text.delta",
        data: {
          type: "response.output_text.delta",
          item_id: "msg_1",
          output_index: 0,
          content_index: 0,
          delta: "lo",
        },
      },
      {
        type: "response.reasoning_summary_text.delta",
        data: {
          type: "response.reasoning_summary_text.delta",
          item_id: "msg_1",
          output_index: 0,
          content_index: 0,
          delta: "why",
        },
      },
    ]);

    const result = analyzeAiResponse({ responseText: stream, eventStream: true });
    expect(result?.format).toBe("openai_responses");
    expect(result?.complete).toBe(false);
    expect(result?.responseMessages[0]?.parts.map((p) => p.type)).toEqual(["reasoning", "text"]);
    expect(result?.responseMessages[0]?.parts[0]?.text).toBe("why");
    expect(result?.responseMessages[0]?.parts[1]?.text).toBe("Hello");
  });

  it("extracts camel-case cost fields and infers currency suffixes", () => {
    const response = {
      object: "chat.completion",
      choices: [{ message: { role: "assistant", content: "ok" } }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2, totalCostUsd: 0.0123 },
    };
    const result = analyzeAiResponse({ responseText: JSON.stringify(response) });
    expect(result?.usage.costAmounts).toEqual([
      expect.objectContaining({ value: 0.0123, currency: "USD" }),
    ]);
  });

  it("extracts nested cost totals from provider billing objects", () => {
    const response = {
      object: "chat.completion",
      choices: [{ message: { role: "assistant", content: "ok" } }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      billing: { cost: { input: 0.001, output: 0.002, total: 0.003, currency: "USD" } },
    };
    const result = analyzeAiResponse({ responseText: JSON.stringify(response) });
    expect(result?.usage.costAmounts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: "billing.cost.total", value: 0.003, currency: "USD" }),
        expect.objectContaining({ key: "billing.cost.input", value: 0.001, currency: "USD" }),
      ]),
    );
  });

  it("uses Gemini tool-use prompt tokens when estimating a missing total", () => {
    const response = {
      candidates: [{ content: { role: "model", parts: [{ text: "ok" }] } }],
      usageMetadata: {
        promptTokenCount: 10,
        candidatesTokenCount: 3,
        thoughtsTokenCount: 2,
        toolUsePromptTokenCount: 4,
      },
    };
    const result = analyzeAiResponse({ responseText: JSON.stringify(response) });
    expect(result?.usage.totalTokens).toBe(19);
    expect(result?.usage.toolUsePromptTokens).toBe(4);
  });

  it("sums Anthropic cache creation breakdown when the total field is absent", () => {
    const response = {
      type: "message",
      role: "assistant",
      content: [{ type: "text", text: "ok" }],
      usage: {
        input_tokens: 1,
        output_tokens: 2,
        cache_read_input_tokens: 3,
        cache_creation: { ephemeral_5m_input_tokens: 4, ephemeral_1h_input_tokens: 5 },
      },
    };
    const result = analyzeAiResponse({ responseText: JSON.stringify(response) });
    expect(result?.usage.cacheWriteTokens).toBe(9);
    expect(result?.usage.totalTokens).toBe(15);
  });

  it("returns null for unrelated JSON and unrelated streams", () => {
    expect(analyzeAiResponse({ responseText: JSON.stringify({ ok: true }) })).toBeNull();
    expect(
      analyzeAiResponse({
        responseText: sse([{ level: "info", message: "hello" }]),
        eventStream: true,
      }),
    ).toBeNull();
  });
});

describe("bare-data SSE payloads (data: on its own line, pretty-printed JSON)", () => {
  function prettySse(chunks: Array<Record<string, unknown>>, eventType?: string): string {
    return chunks
      .map(
        (chunk) =>
          `${eventType ? `event: ${eventType}\n` : ""}data:\n${JSON.stringify(chunk, null, 2)}\n\n`,
      )
      .join("");
  }

  it("detects and parses OpenAI Chat chunks with aggregated usage", () => {
    const text = prettySse([
      {
        model: "qwen3.8-flash",
        id: "chatcmpl-1",
        created: 1791534755,
        object: "chat.completion.chunk",
        usage: null,
        choices: [{ index: 0, delta: { content: "", role: "assistant" }, finish_reason: null }],
      },
      {
        choices: [],
        object: "chat.completion.chunk",
        usage: {
          completion_tokens: 80,
          completion_tokens_details: { reasoning_tokens: 49 },
          prompt_tokens: 71,
          prompt_tokens_details: { cached_tokens: 0 },
          total_tokens: 151,
        },
      },
    ]);
    const analysis = analyzeAiResponse({ responseText: `${text}data: [DONE]\n` });
    expect(analysis?.format).toBe("openai_chat");
    expect(analysis?.streaming).toBe(true);
    expect(analysis?.usage.inputTokens).toBe(71);
    expect(analysis?.usage.outputTokens).toBe(80);
    expect(analysis?.usage.totalTokens).toBe(151);
    expect(analysis?.usage.reasoningTokens).toBe(49);
  });

  it("detects Anthropic streams with event: lines and bare data", () => {
    const text = [
      prettySse(
        [
          {
            type: "message_start",
            message: {
              id: "gen-1",
              type: "message",
              role: "assistant",
              content: [],
              model: "glm-5.2",
              usage: { input_tokens: 41, output_tokens: 1 },
            },
          },
        ],
        "message_start",
      ),
      prettySse(
        [
          {
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text: "hi" },
          },
        ],
        "content_block_delta",
      ),
      prettySse(
        [
          {
            type: "message_delta",
            delta: { stop_reason: "end_turn" },
            usage: {
              output_tokens: 322,
              cache_read_input_tokens: 768,
              cache_creation_input_tokens: 512,
            },
          },
        ],
        "message_delta",
      ),
    ].join("");
    const analysis = analyzeAiResponse({ responseText: text });
    expect(analysis?.format).toBe("anthropic");
    expect(analysis?.usage.outputTokens).toBe(322);
    expect(analysis?.usage.cacheReadTokens).toBe(768);
    expect(analysis?.usage.cacheWriteTokens).toBe(512);
    expect(analysis?.responseMessages[0]?.parts[0]?.text).toBe("hi");
  });

  it("detects Gemini stream chunks and ignores usage metadata without counts", () => {
    const text = prettySse([
      {
        candidates: [{ content: { role: "model", parts: [{ text: "hello" }] } }],
        usageMetadata: { trafficType: "ON_DEMAND" },
        modelVersion: "gemini-4-argon",
      },
    ]);
    const analysis = analyzeAiResponse({ responseText: text });
    expect(analysis?.format).toBe("gemini");
    expect(analysis?.usage.totalTokens ?? null).toBeNull();
    expect(analysis?.responseMessages[0]?.parts[0]?.text).toBe("hello");
  });

  it("detects OpenAI Responses streams with response.completed usage", () => {
    const text = [
      prettySse(
        [
          {
            type: "response.created",
            sequence_number: 0,
            response: { id: "resp_1", object: "response", status: "in_progress", usage: null },
          },
        ],
        "response.created",
      ),
      prettySse(
        [
          {
            type: "response.output_text.delta",
            delta: "ok",
            sequence_number: 5,
          },
        ],
        "response.output_text.delta",
      ),
      prettySse(
        [
          {
            type: "response.completed",
            sequence_number: 9,
            response: {
              id: "resp_1",
              object: "response",
              status: "completed",
              usage: {
                input_tokens: 34,
                output_tokens: 234,
                total_tokens: 268,
                input_tokens_details: { cached_tokens: 12 },
              },
              output: [
                {
                  type: "message",
                  role: "assistant",
                  content: [{ type: "output_text", text: "ok" }],
                },
              ],
            },
          },
        ],
        "response.completed",
      ),
    ].join("");
    const analysis = analyzeAiResponse({ responseText: text });
    expect(analysis?.format).toBe("openai_responses");
    expect(analysis?.usage.inputTokens).toBe(34);
    expect(analysis?.usage.outputTokens).toBe(234);
    expect(analysis?.usage.cacheReadTokens).toBe(12);
    expect(analysis?.responseMessages[0]?.parts[0]?.text).toBe("ok");
  });
});

describe("image generation responses", () => {
  it("parses non-streaming OpenAI images responses with data entries and usage", () => {
    const request = {
      model: "gpt-image-2.6",
      prompt: "一只在月球上喝咖啡的猫",
      size: "1024x1024",
      n: 2,
      output_format: "jpeg",
    };
    const response = {
      created: 1794816255,
      data: [
        {
          b64_json: "QUJD",
          size: "1024x1024",
          output_format: "jpeg",
          revised_prompt: "A cat on the moon",
        },
        { url: "https://cdn.example.com/2.png", size: "1024x1024", output_format: "png" },
      ],
      usage: {
        generated_images: 2,
        total_tokens: 6528,
        input_tokens: 2432,
        output_tokens: 4096,
        input_tokens_details: { cached_tokens: 512 },
      },
    };
    const analysis = analyzeAiResponse({
      responseText: JSON.stringify(response),
      requestText: JSON.stringify(request),
    });
    expect(analysis?.format).toBe("openai_images");
    expect(analysis?.streaming).toBe(false);
    expect(analysis?.complete).toBe(true);
    expect(analysis?.usage.inputTokens).toBe(2432);
    expect(analysis?.usage.outputTokens).toBe(4096);
    expect(analysis?.usage.totalTokens).toBe(6528);
    expect(analysis?.usage.cacheReadTokens).toBe(512);
    expect(
      analysis?.usage.metrics.some((m) => m.key === "usage.generated_images" && m.value === 2),
    ).toBe(true);

    const responseMessage = analysis?.responseMessages[0];
    const imageParts = responseMessage?.parts.filter((part) => part.type === "image") ?? [];
    expect(imageParts).toHaveLength(2);
    expect(imageParts[0]?.href).toBe("data:image/jpeg;base64,QUJD");
    expect(imageParts[1]?.href).toBe("https://cdn.example.com/2.png");
    expect(imageParts[0]?.detail).toContain("1024x1024");
    expect(
      responseMessage?.parts.some(
        (part) => part.type === "data" && part.text === "A cat on the moon",
      ),
    ).toBe(true);

    const requestMessage = analysis?.requestMessages[0];
    expect(requestMessage?.parts[0]?.text).toBe("一只在月球上喝咖啡的猫");
    expect(requestMessage?.parts.some((part) => part.type === "data")).toBe(true);
  });

  it("parses generation-status responses with modality token usage", () => {
    const response = {
      id: "v1_abc",
      status: "completed",
      usage: {
        total_tokens: 2489,
        total_input_tokens: 14,
        input_tokens_by_modality: [{ modality: "text", tokens: 14 }],
        total_cached_tokens: 0,
        total_output_tokens: 1136,
        output_tokens_by_modality: [{ modality: "image", tokens: 747 }],
        total_thought_tokens: 1339,
      },
      created: "2026-10-10T08:26:06Z",
    };
    const analysis = analyzeAiResponse({ responseText: JSON.stringify(response) });
    expect(analysis?.format).toBe("openai_images");
    expect(analysis?.usage.inputTokens).toBe(14);
    expect(analysis?.usage.outputTokens).toBe(1136);
    expect(analysis?.usage.totalTokens).toBe(2489);
    expect(analysis?.usage.reasoningTokens).toBe(1339);
    expect(analysis?.complete).toBe(true);
    expect(analysis?.status).toBe("completed");
  });

  it("parses image generation streams with completed events", () => {
    const events = [
      `event: image_generation.partial_image\ndata: {"type":"image_generation.partial_image","partial_image_index":0,"b64_json":"UEFS"}\n\n`,
      `event: image_generation.completed\ndata:\n${JSON.stringify(
        {
          type: "image_generation.completed",
          created_at: 1787884326,
          usage: {
            prompt_tokens: 19,
            completion_tokens: 574,
            total_tokens: 593,
            input_tokens: 19,
            output_tokens: 574,
            input_tokens_details: { cached_tokens: 0 },
            generated_images: 1,
          },
          b64_json: "RklO",
        },
        null,
        2,
      )}\n\ndata: [DONE]\n`,
    ].join("");
    const analysis = analyzeAiResponse({ responseText: events });
    expect(analysis?.format).toBe("openai_images");
    expect(analysis?.streaming).toBe(true);
    expect(analysis?.complete).toBe(true);
    expect(analysis?.usage.inputTokens).toBe(19);
    expect(analysis?.usage.outputTokens).toBe(574);
    expect(analysis?.usage.totalTokens).toBe(593);
    const imageParts = analysis?.responseMessages[0]?.parts.filter((p) => p.type === "image") ?? [];
    expect(imageParts[imageParts.length - 1]?.href).toContain("RklO");
  });

  it("parses minimax image edit streams with url results", () => {
    const events = [
      `event: image_edit.partial_succeeded\ndata:\n${JSON.stringify(
        {
          type: "image_edit.partial_succeeded",
          model: "MiniMax-H3-Image",
          image_index: 0,
          url: "https://cdn.example.com/edit.jpeg",
          size: "1024x1024",
          output_format: "jpeg",
        },
        null,
        2,
      )}\n\n`,
      `event: image_edit.completed\ndata:\n${JSON.stringify(
        {
          type: "image_edit.completed",
          model: "MiniMax-H3-Image",
          usage: {
            generated_images: 1,
            total_tokens: 8727,
            input_tokens: 4631,
            output_tokens: 4096,
          },
          request_id: "req-1",
        },
        null,
        2,
      )}\n\n`,
    ].join("");
    const analysis = analyzeAiResponse({ responseText: events });
    expect(analysis?.format).toBe("openai_images");
    expect(analysis?.model).toBe("MiniMax-H3-Image");
    expect(analysis?.usage.totalTokens).toBe(8727);
    expect(analysis?.responseMessages[0]?.parts[0]?.href).toBe("https://cdn.example.com/edit.jpeg");
  });
});

describe("gemini inline images", () => {
  it("renders inlineData images as previewable hrefs", () => {
    const response = {
      candidates: [
        {
          content: {
            role: "model",
            parts: [{ inlineData: { mimeType: "image/png", data: "QUJD" } }, { text: "done" }],
          },
          finishReason: "STOP",
        },
      ],
      usageMetadata: { promptTokenCount: 21, candidatesTokenCount: 1565, totalTokenCount: 1586 },
    };
    const analysis = analyzeAiResponse({ responseText: JSON.stringify(response) });
    const imagePart = analysis?.responseMessages[0]?.parts.find((part) => part.type === "image");
    expect(imagePart?.href).toBe("data:image/png;base64,QUJD");
    expect(imagePart?.mimeType).toBe("image/png");
  });
});
