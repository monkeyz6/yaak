import type { PluginDefinition } from "@yaakapp/api";

export const plugin: PluginDefinition = {
  authentication: {
    name: "gemini-apikey",
    label: "Gemini API Key",
    shortLabel: "Gemini",
    args: [
      {
        type: "text",
        name: "value",
        label: "API Key",
        optional: true,
        password: true,
        description: "Sent as the x-goog-api-key header",
      },
    ],
    async onApply(_ctx, { values }) {
      const value = String(values.value ?? "").trim();
      return { setHeaders: [{ name: "x-goog-api-key", value }] };
    },
  },
};
