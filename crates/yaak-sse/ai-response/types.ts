export type AiResponseFormat =
  | "openai_chat"
  | "openai_responses"
  | "openai_images"
  | "anthropic"
  | "gemini";

export type AiConversationSource = "request" | "response";

export type AiConversationPartType =
  | "text"
  | "reasoning"
  | "tool_call"
  | "tool_result"
  | "image"
  | "audio"
  | "file"
  | "data"
  | "other";

export interface AiConversationPart {
  type: AiConversationPartType;
  text?: string;
  /** Renderable image source: an https URL or a data: URL built from base64 payload */
  href?: string;
  name?: string;
  mimeType?: string;
  detail?: string;
  language?: string;
}

export interface AiConversationMessage {
  id: string;
  role: string;
  source: AiConversationSource;
  parts: AiConversationPart[];
  finishReason?: string;
  itemType?: string;
}

export type AiUsageIssueSeverity = "error" | "warning";

export type AiUsageIssueField =
  | "input"
  | "output"
  | "total"
  | "cacheWrite"
  | "cacheRead"
  | "reasoning"
  | "usage";

export interface AiUsageIssue {
  /** Stable rule id, e.g. "reasoning_exceeds_output" — the UI localizes from this */
  ruleId: string;
  severity: AiUsageIssueSeverity;
  /** Which usage pill the issue belongs to ("usage" = the strip as a whole) */
  field: AiUsageIssueField;
  /** Numbers/strings referenced by the rule message (actual values, expectations, keys) */
  values?: Record<string, number | string>;
}

export interface AiUsageMetric {
  key: string;
  label: string;
  value: number;
}

export interface AiCostAmount {
  key: string;
  label: string;
  value: number;
  currency?: string;
}

export interface AiUsageSummary {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  totalTokensEstimated?: boolean;
  cacheWriteTokens?: number;
  cacheReadTokens?: number;
  reasoningTokens?: number;
  audioInputTokens?: number;
  audioOutputTokens?: number;
  toolUsePromptTokens?: number;
  serviceTier?: string;
  metrics: AiUsageMetric[];
  costAmounts: AiCostAmount[];
}

export interface AiProviderParseResult {
  messages: AiConversationMessage[];
  usage: AiUsageSummary;
  model?: string;
  responseId?: string;
  created?: number;
  status?: string;
  finishReasons: string[];
  complete?: boolean;
}

export interface AiResponseAnalysis {
  format: AiResponseFormat;
  streaming: boolean;
  complete: boolean;
  model?: string;
  responseId?: string;
  created?: number;
  status?: string;
  finishReasons: string[];
  requestMessages: AiConversationMessage[];
  responseMessages: AiConversationMessage[];
  usage: AiUsageSummary;
  usageIssues: AiUsageIssue[];
}
