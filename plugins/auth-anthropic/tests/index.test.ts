import type { Context } from "@yaakapp/api";
import { describe, expect, test } from "vite-plus/test";
import { plugin } from "../src";

const ctx = {} as Context;

describe("auth-anthropic", () => {
  test("No values", async () => {
    expect(
      await plugin.authentication?.onApply(ctx, {
        values: {},
        headers: [],
        url: "https://yaak.app",
        method: "POST",
        contextId: "111",
      }),
    ).toEqual({ setHeaders: [{ name: "x-api-key", value: "" }] });
  });

  test("API key", async () => {
    expect(
      await plugin.authentication?.onApply(ctx, {
        values: { value: "sk-ant-test" },
        headers: [],
        url: "https://yaak.app",
        method: "POST",
        contextId: "111",
      }),
    ).toEqual({ setHeaders: [{ name: "x-api-key", value: "sk-ant-test" }] });
  });

  test("Trims surrounding whitespace", async () => {
    expect(
      await plugin.authentication?.onApply(ctx, {
        values: { value: "  spaced  " },
        headers: [],
        url: "https://yaak.app",
        method: "POST",
        contextId: "111",
      }),
    ).toEqual({ setHeaders: [{ name: "x-api-key", value: "spaced" }] });
  });
});
