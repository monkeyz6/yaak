import type { AiCostAmount, AiResponseFormat, AiUsageMetric, AiUsageSummary } from "./types";
import { humanizeKey, isRecord, numberAt, recordAt, stringAt } from "./utils";

const NUMERIC_USAGE_KEYS = [
  "inputTokens",
  "outputTokens",
  "totalTokens",
  "cacheWriteTokens",
  "cacheReadTokens",
  "reasoningTokens",
  "audioInputTokens",
  "audioOutputTokens",
  "toolUsePromptTokens",
] as const;

export function emptyUsage(): AiUsageSummary {
  return { metrics: [], costAmounts: [] };
}

export function mergeUsage(target: AiUsageSummary, source: AiUsageSummary): AiUsageSummary {
  for (const key of NUMERIC_USAGE_KEYS) {
    const value = source[key];
    if (value != null && (target[key] == null || value > target[key])) {
      target[key] = value;
    }
  }

  for (const metric of source.metrics) {
    const existing = target.metrics.find((m) => m.key === metric.key);
    if (existing == null) {
      target.metrics.push({ ...metric });
    } else if (metric.value > existing.value) {
      existing.value = metric.value;
    }
  }

  for (const cost of source.costAmounts) {
    const existing = target.costAmounts.find(
      (c) => c.key === cost.key && c.currency === cost.currency,
    );
    if (existing == null) {
      target.costAmounts.push({ ...cost });
    } else {
      existing.value = cost.value;
    }
  }

  if (source.serviceTier != null) target.serviceTier = source.serviceTier;
  if (source.totalTokensEstimated === true) target.totalTokensEstimated = true;
  return target;
}

export function finalizeUsage(format: AiResponseFormat, usage: AiUsageSummary): AiUsageSummary {
  if (usage.totalTokens == null) {
    const parts =
      format === "anthropic"
        ? [usage.inputTokens, usage.outputTokens, usage.cacheWriteTokens, usage.cacheReadTokens]
        : format === "gemini"
          ? [
              usage.inputTokens,
              usage.outputTokens,
              usage.reasoningTokens,
              usage.toolUsePromptTokens,
            ]
          : [usage.inputTokens, usage.outputTokens];
    const present = parts.filter((value): value is number => value != null);
    if (present.length > 0) {
      usage.totalTokens = present.reduce((sum, value) => sum + value, 0);
      usage.totalTokensEstimated = true;
    }
  }

  usage.metrics.sort((a, b) => a.key.localeCompare(b.key));
  usage.costAmounts.sort((a, b) => a.key.localeCompare(b.key));
  return usage;
}

export function extractUsageForFormat(
  format: AiResponseFormat,
  object: Record<string, unknown>,
): AiUsageSummary {
  const usage = emptyUsage();

  if (format === "openai_chat" || format === "openai_responses" || format === "openai_images") {
    const raw = recordAt(object, "usage");
    if (raw) {
      usage.inputTokens = firstNumber(raw, ["prompt_tokens", "input_tokens", "total_input_tokens"]);
      usage.outputTokens = firstNumber(raw, [
        "completion_tokens",
        "output_tokens",
        "total_output_tokens",
      ]);
      usage.totalTokens = numberAt(raw, "total_tokens");
      usage.cacheReadTokens = firstNumber(raw, [
        "prompt_tokens_details.cached_tokens",
        "input_tokens_details.cached_tokens",
        "cache_read_input_tokens",
        "cache_read_tokens",
        "prompt_cache_hit_tokens",
        "cached_tokens",
        "total_cached_tokens",
      ]);
      usage.cacheWriteTokens = firstNumber(raw, [
        "prompt_tokens_details.cache_write_tokens",
        "input_tokens_details.cache_write_tokens",
        "cache_creation_input_tokens",
        "cache_write_input_tokens",
        "cache_write_tokens",
        "prompt_cache_write_tokens",
      ]);
      usage.reasoningTokens = firstNumber(raw, [
        "completion_tokens_details.reasoning_tokens",
        "output_tokens_details.reasoning_tokens",
        "reasoning_tokens",
        "total_thought_tokens",
      ]);
      usage.audioInputTokens = firstNumber(raw, [
        "prompt_tokens_details.audio_tokens",
        "input_tokens_details.audio_tokens",
      ]);
      usage.audioOutputTokens = firstNumber(raw, [
        "completion_tokens_details.audio_tokens",
        "output_tokens_details.audio_tokens",
      ]);
      usage.serviceTier = stringAt(raw, "service_tier") ?? stringAt(object, "service_tier");
      collectTokenMetrics(raw, "usage", usage.metrics);
      collectCostAmounts(raw, "usage", usage.costAmounts);
      if (format === "openai_images") {
        for (const key of ["generated_images", "input_images"]) {
          const value = numberAt(raw, key);
          if (value != null) pushMetric(usage.metrics, `usage.${key}`, value);
        }
      }
    }
  } else if (format === "anthropic") {
    const raw = recordAt(object, "usage");
    if (raw) {
      usage.inputTokens = numberAt(raw, "input_tokens");
      usage.outputTokens = numberAt(raw, "output_tokens");
      usage.cacheWriteTokens = anthropicCacheWriteTokens(raw);
      usage.cacheReadTokens = firstNumber(raw, [
        "cache_read_input_tokens",
        "cache_read_tokens",
        "cached_tokens",
      ]);
      usage.serviceTier = stringAt(raw, "service_tier") ?? stringAt(object, "service_tier");
      collectTokenMetrics(raw, "usage", usage.metrics);
      collectCostAmounts(raw, "usage", usage.costAmounts);
    }
  } else if (format === "gemini") {
    const raw = recordAt(object, "usageMetadata") ?? recordAt(object, "usage_metadata");
    if (raw) {
      usage.inputTokens = firstNumber(raw, ["promptTokenCount", "prompt_token_count"]);
      usage.outputTokens = firstNumber(raw, [
        "candidatesTokenCount",
        "candidates_token_count",
        "outputTokenCount",
        "output_token_count",
      ]);
      usage.totalTokens = firstNumber(raw, ["totalTokenCount", "total_token_count"]);
      usage.cacheReadTokens = firstNumber(raw, [
        "cachedContentTokenCount",
        "cached_content_token_count",
      ]);
      usage.reasoningTokens = firstNumber(raw, ["thoughtsTokenCount", "thoughts_token_count"]);
      usage.toolUsePromptTokens = firstNumber(raw, [
        "toolUsePromptTokenCount",
        "tool_use_prompt_token_count",
      ]);
      usage.serviceTier = stringAt(object, "serviceTier") ?? stringAt(object, "service_tier");
      collectTokenMetrics(raw, "usageMetadata", usage.metrics);
      collectCostAmounts(raw, "usageMetadata", usage.costAmounts);
    }
  }

  collectCostAmounts(object, "$", usage.costAmounts);
  dedupeAndCleanUsage(usage);
  return usage;
}

function firstNumber(object: Record<string, unknown>, paths: string[]): number | undefined {
  for (const path of paths) {
    const value = numberAt(object, path);
    if (value != null) return value;
  }
  return undefined;
}

function anthropicCacheWriteTokens(raw: Record<string, unknown>): number | undefined {
  const direct = firstNumber(raw, [
    "cache_creation_input_tokens",
    "cache_write_input_tokens",
    "cache_write_tokens",
  ]);
  if (direct != null) return direct;

  const breakdown = recordAt(raw, "cache_creation");
  if (!breakdown) return undefined;
  const values = Object.values(breakdown).filter(
    (value): value is number => typeof value === "number" && Number.isFinite(value),
  );
  return values.length > 0 ? values.reduce((sum, value) => sum + value, 0) : undefined;
}

function collectTokenMetrics(
  value: Record<string, unknown>,
  prefix: string,
  metrics: AiUsageMetric[],
  depth = 0,
): void {
  if (depth > 4) return;
  for (const [key, child] of Object.entries(value)) {
    const metricKey = `${prefix}.${key}`;
    if (typeof child === "number" && Number.isFinite(child) && isTokenMetricKey(key)) {
      pushMetric(metrics, metricKey, child);
    } else if (isRecord(child)) {
      collectTokenMetrics(child, metricKey, metrics, depth + 1);
    } else if (Array.isArray(child)) {
      child.forEach((item, index) => {
        if (isRecord(item)) {
          collectTokenMetrics(item, `${metricKey}[${index}]`, metrics, depth + 1);
        }
      });
    }
  }
}

function isTokenMetricKey(key: string): boolean {
  return /token/i.test(key) && !/per|limit|remaining|reset/i.test(key);
}

function pushMetric(metrics: AiUsageMetric[], key: string, value: number): void {
  const existing = metrics.find((metric) => metric.key === key);
  if (existing) {
    existing.value = Math.max(existing.value, value);
  } else {
    metrics.push({ key, label: humanizeKey(key), value });
  }
}

const COST_CONTAINER_KEY = /cost|price|billing/i;

function isCostValueKey(key: string): boolean {
  const normalized = key.replace(/[_\s-]/g, "").toLowerCase();
  return /(?:cost|price|amount)(usd|eur|cny|jpy|gbp)?$/.test(normalized);
}

function currencyFromCostKey(key: string): string | undefined {
  const normalized = key.replace(/[_\s-]/g, "").toLowerCase();
  const match = /(usd|eur|cny|jpy|gbp)$/.exec(normalized);
  return match?.[1]?.toUpperCase();
}

function collectCostAmounts(
  value: Record<string, unknown>,
  path: string,
  costs: AiCostAmount[],
  inheritedCurrency?: string,
  depth = 0,
  insideCostContainer = false,
): void {
  if (depth > 4) return;
  const currency =
    stringAt(value, "currency") ??
    stringAt(value, "currency_code") ??
    stringAt(value, "currencyCode") ??
    inheritedCurrency;

  for (const [key, child] of Object.entries(value)) {
    const childPath = path === "$" ? key : `${path}.${key}`;
    const normalizedKey = key.replace(/[_\s-]/g, "").toLowerCase();
    const isNestedCostValue =
      insideCostContainer && !/token|count|unit|rate|limit/.test(normalizedKey);
    if (
      typeof child === "number" &&
      Number.isFinite(child) &&
      (isCostValueKey(key) || isNestedCostValue)
    ) {
      const resolvedCurrency = currency ?? currencyFromCostKey(key);
      const existing = costs.find(
        (cost) => cost.key === childPath && cost.currency === resolvedCurrency,
      );
      if (existing) {
        existing.value = child;
      } else {
        costs.push({
          key: childPath,
          label: humanizeKey(key),
          value: child,
          currency: resolvedCurrency,
        });
      }
    } else if (isRecord(child) && (COST_CONTAINER_KEY.test(key) || depth === 0)) {
      collectCostAmounts(
        child,
        childPath,
        costs,
        currency,
        depth + 1,
        insideCostContainer || COST_CONTAINER_KEY.test(key),
      );
    } else if (Array.isArray(child) && COST_CONTAINER_KEY.test(key)) {
      for (const item of child) {
        if (isRecord(item)) {
          collectCostAmounts(item, childPath, costs, currency, depth + 1, true);
        }
      }
    }
  }
}

function dedupeAndCleanUsage(usage: AiUsageSummary): void {
  for (const key of NUMERIC_USAGE_KEYS) {
    if (usage[key] != null && usage[key] < 0) usage[key] = undefined;
  }

  const metrics = new Map<string, AiUsageMetric>();
  for (const metric of usage.metrics) {
    const existing = metrics.get(metric.key);
    if (!existing || metric.value > existing.value) metrics.set(metric.key, metric);
  }
  usage.metrics = Array.from(metrics.values());

  const costs = new Map<string, AiCostAmount>();
  for (const cost of usage.costAmounts) {
    costs.set(`${cost.key}:${cost.currency ?? ""}`, cost);
  }
  usage.costAmounts = Array.from(costs.values());
}
