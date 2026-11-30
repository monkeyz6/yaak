import type { PluginDefinition } from "@yaakapp/api";

export const plugin: PluginDefinition = {
  authentication: {
    name: "anthropic-apikey",
    label: "Anthropic API Key",
    shortLabel: "Anthropic",
    args: [
      {
        type: "text",
        name: "value",
        label: "API Key",
        optional: true,
        password: true,
        description: "Sent as the x-api-key header",
      },
    ],
    async onApply(_ctx, { values }) {
      const value = String(values.value ?? "").trim();
      return { setHeaders: [{ name: "x-api-key", value }] };
    },
  },
};
