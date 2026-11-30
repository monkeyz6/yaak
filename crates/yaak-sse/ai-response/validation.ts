import type { AiResponseFormat, AiUsageIssue, AiUsageIssueField, AiUsageSummary } from "./types";
import { isRecord } from "./utils";

/**
 * Extensible token-usage validation rules. Each rule has an id, a severity, and a check
 * that receives the normalized summary plus the raw usage payload(s); it returns issues
 * (without ruleId/severity, which the runner attaches). Add new rules to RULES.
 */
export interface UsageValidationContext {
  format: AiResponseFormat;
  streaming: boolean;
  /** Raw `usage`/`usageMetadata` objects in the order received (empty when none were sent). */
  rawUsages: Record<string, unknown>[];
  usage: AiUsageSummary;
  /** True when the response produced any visible content (text, reasoning, tool calls, images). */
  hasContent: boolean;
}

type PartialIssue = Omit<AiUsageIssue, "ruleId" | "severity"> & {
  severity?: AiUsageIssue["severity"];
};

interface UsageRule {
  id: string;
  severity: AiUsageIssue["severity"];
  check: (ctx: UsageValidationContext) => PartialIssue[];
}

/** Token-ish keys the way we collect them for metrics: anything with "token" except rates/limits. */
function isTokenKey(key: string): boolean {
  return /token/i.test(key) && !/per|limit|remaining|reset/i.test(key);
}

/**
 * Leaf keys that are actual token COUNTS (prompt_tokens, cached_tokens, promptTokenCount, …),
 * as opposed to container objects like completion_tokens_details or input_tokens_by_modality.
 */
function isTokenCountKey(key: string): boolean {
  return /tokens$|token_count$|tokencount$/i.test(key) && !/per|limit|remaining|reset/i.test(key);
}

/** Walk a raw usage object recursively, yielding [path, value] for scalar leaves. */
function* walkScalars(
  value: Record<string, unknown>,
  prefix: string,
  depth = 0,
): Generator<[string, unknown]> {
  if (depth > 4) return;
  for (const [key, child] of Object.entries(value)) {
    const path = prefix === "" ? key : `${prefix}.${key}`;
    if (isRecord(child)) {
      yield* walkScalars(child, path, depth + 1);
    } else if (Array.isArray(child)) {
      // Arrays of objects (e.g. per-modality breakdowns) are walked too
      for (const item of child) {
        if (isRecord(item)) yield* walkScalars(item, path, depth + 1);
      }
    } else {
      yield [path, child];
    }
  }
}

/** Map a raw usage key path onto the pill it belongs to, for highlighting. */
function fieldForKey(path: string): AiUsageIssueField {
  const key = path.toLowerCase();
  if (/reasoning|thought/.test(key)) return "reasoning";
  if (/cache.*(write|creation)|write.*cache/.test(key)) return "cacheWrite";
  if (/cache|cached/.test(key)) return "cacheRead";
  if (/total/.test(key)) return "total";
  if (/output|completion|candidates/.test(key)) return "output";
  if (/input|prompt/.test(key)) return "input";
  return "usage";
}

const negativeTokens: UsageRule = {
  id: "negative_tokens",
  severity: "error",
  check({ rawUsages }) {
    const issues: PartialIssue[] = [];
    const seen = new Set<string>();
    for (const raw of rawUsages) {
      for (const [path, value] of walkScalars(raw, "")) {
        const leaf = path.split(".").pop() ?? path;
        if (!isTokenCountKey(leaf)) continue;
        if (typeof value === "number" && Number.isFinite(value) && value < 0 && !seen.has(path)) {
          seen.add(path);
          issues.push({ field: fieldForKey(path), values: { key: path, value } });
        }
      }
    }
    return issues;
  },
};

const reasoningExceedsOutput: UsageRule = {
  id: "reasoning_exceeds_output",
  severity: "error",
  check({ format, usage }) {
    // OpenAI: reasoning tokens are a subset of output tokens. Gemini thoughts are disjoint
    // from candidates, so the comparison is meaningless there.
    if (format !== "openai_chat" && format !== "openai_responses") return [];
    const reasoning = usage.reasoningTokens;
    const output = usage.outputTokens;
    if (reasoning == null || output == null || reasoning <= output) return [];
    return [{ field: "reasoning", values: { reasoning, output } }];
  },
};

const totalMismatch: UsageRule = {
  id: "total_mismatch",
  severity: "error", // downgraded to warning for Gemini inside check
  check({ format, usage }) {
    // Anthropic never reports a server-side total, and image-generation totals include
    // image tokens outside the input+output text split, so neither can be sum-checked.
    if (format === "anthropic" || format === "openai_images") return [];
    if (usage.totalTokens == null || usage.totalTokensEstimated === true) return [];
    const input = usage.inputTokens;
    const output = usage.outputTokens;
    if (input == null || output == null) return [];

    // Server-side sums are exact integers; there is no rounding noise, so the tolerance is 0.
    // Gemini is only a warning because the total's composition is not fully specified
    // (tool-use and modality breakdowns vary by model).
    let expected = input + output;
    if (format === "gemini") {
      expected += usage.reasoningTokens ?? 0;
      expected += usage.toolUsePromptTokens ?? 0;
    }
    if (usage.totalTokens === expected) return [];
    return [
      {
        field: "total",
        severity: format === "gemini" ? "warning" : "error",
        values: { total: usage.totalTokens, expected },
      },
    ];
  },
};

const cacheExceedsInput: UsageRule = {
  id: "cache_exceeds_input",
  severity: "error",
  check({ format, usage }) {
    // OpenAI/Gemini: cached tokens are a subset of input tokens, so cache > input is impossible.
    // Anthropic is excluded on purpose: its input_tokens is disjoint from cache_read/cache_creation
    // (a heavily cached conversation legitimately has input_tokens of a few dozen next to a cache
    // read of tens of thousands), so no arithmetic contradiction can ever be detected there.
    if (format === "anthropic") return [];
    const input = usage.inputTokens;
    if (input == null) return [];
    const issues: PartialIssue[] = [];
    if (usage.cacheReadTokens != null && usage.cacheReadTokens > input) {
      issues.push({ field: "cacheRead", values: { cache: usage.cacheReadTokens, input } });
    }
    if (usage.cacheWriteTokens != null && usage.cacheWriteTokens > input) {
      issues.push({ field: "cacheWrite", values: { cache: usage.cacheWriteTokens, input } });
    }
    return issues;
  },
};

const missingUsage: UsageRule = {
  id: "missing_usage",
  severity: "warning",
  check({ format, streaming, rawUsages }) {
    if (rawUsages.length > 0) return [];
    // OpenAI streams only include usage when the client asks for it (stream_options),
    // so absence there is normal protocol behavior, not an anomaly.
    if (streaming && format !== "gemini" && format !== "anthropic") return [];
    return [{ field: "usage" }];
  },
};

const missingKeyField: UsageRule = {
  id: "missing_key_field",
  severity: "warning",
  check({ format, rawUsages, usage }) {
    if (rawUsages.length === 0) return []; // covered by missing_usage
    // Image-generation usage shapes vary too much across providers for key-field expectations.
    if (format === "openai_images") return [];
    const issues: PartialIssue[] = [];
    if (usage.outputTokens == null) issues.push({ field: "output" });
    if (usage.inputTokens == null) issues.push({ field: "input" });
    // Anthropic never reports a total and image generations often omit one; elsewhere the
    // total is a documented key field — including when we had to estimate it ourselves.
    const expectsTotal =
      format === "openai_chat" || format === "openai_responses" || format === "gemini";
    if (expectsTotal && (usage.totalTokens == null || usage.totalTokensEstimated === true)) {
      issues.push({ field: "total" });
    }
    return issues;
  },
};

const invalidFieldType: UsageRule = {
  id: "invalid_field_type",
  severity: "warning",
  check({ rawUsages }) {
    const issues: PartialIssue[] = [];
    const seen = new Set<string>();
    for (const raw of rawUsages) {
      for (const [path, value] of walkScalars(raw, "")) {
        const leaf = path.split(".").pop() ?? path;
        if (!isTokenCountKey(leaf)) continue;
        // null is NOT flagged: real-world providers (and aggregators normalizing them) use null
        // for absent optional fields all the time — it means "not present", not "corrupt".
        // Strings (even numeric ones), booleans and other non-number scalars ARE suspicious.
        if (value === null) continue;
        if (typeof value === "number" && Number.isFinite(value)) continue;
        if (typeof value === "object") continue;
        if (!seen.has(path)) {
          seen.add(path);
          issues.push({
            field: fieldForKey(path),
            values: { key: path, type: typeof value },
          });
        }
      }
    }
    return issues;
  },
};

const zeroOutputWithContent: UsageRule = {
  id: "zero_output_with_content",
  severity: "warning",
  check({ format, usage, hasContent }) {
    // Image generations output pixels, not tokens — zero output tokens is expected there.
    if (format === "openai_images") return [];
    if (usage.outputTokens !== 0 || !hasContent) return [];
    return [{ field: "output", values: { output: 0 } }];
  },
};

const streamUsageConflict: UsageRule = {
  id: "stream_usage_conflict",
  severity: "warning",
  check({ streaming, rawUsages }) {
    if (!streaming || rawUsages.length < 2) return [];
    const issues: PartialIssue[] = [];
    const maxima = new Map<string, number>();
    const reported = new Set<string>();
    for (const raw of rawUsages) {
      for (const [path, value] of walkScalars(raw, "")) {
        const leaf = path.split(".").pop() ?? path;
        if (!isTokenKey(leaf) || typeof value !== "number" || !Number.isFinite(value)) continue;
        const max = maxima.get(path);
        if (max != null && value < max && !reported.has(path)) {
          // Usage counters are cumulative within a response; a decrease means chunks disagree.
          reported.add(path);
          issues.push({
            field: fieldForKey(path),
            values: { key: path, earlier: max, later: value },
          });
        }
        maxima.set(path, Math.max(max ?? value, value));
      }
    }
    return issues;
  },
};

export const USAGE_RULES: UsageRule[] = [
  negativeTokens,
  reasoningExceedsOutput,
  totalMismatch,
  cacheExceedsInput,
  missingUsage,
  missingKeyField,
  invalidFieldType,
  zeroOutputWithContent,
  streamUsageConflict,
];

export function validateUsage(ctx: UsageValidationContext): AiUsageIssue[] {
  const issues: AiUsageIssue[] = [];
  for (const rule of USAGE_RULES) {
    for (const partial of rule.check(ctx)) {
      issues.push({
        ...partial,
        ruleId: rule.id,
        severity: partial.severity ?? rule.severity,
      });
    }
  }

  // A field flagged as negative or wrongly typed IS present — the more specific issue
  // explains why its value can't be shown, so the generic "missing field" warning is noise.
  const explainedFields = new Set(
    issues
      .filter(
        (issue) => issue.ruleId === "negative_tokens" || issue.ruleId === "invalid_field_type",
      )
      .map((issue) => issue.field),
  );
  return issues.filter(
    (issue) => issue.ruleId !== "missing_key_field" || !explainedFields.has(issue.field),
  );
}
