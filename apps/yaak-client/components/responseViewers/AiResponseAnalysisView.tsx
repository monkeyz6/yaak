import { useTranslation } from "@yaakapp-internal/i18n";
import type {
  AiConversationMessage,
  AiConversationPart,
  AiCostAmount,
  AiResponseAnalysis,
  AiUsageSummary,
} from "@yaakapp-internal/sse";
import { Icon, InlineCode, VStack } from "@yaakapp-internal/ui";
import classNames from "classnames";
import type { ReactNode } from "react";
import { useState } from "react";
import { CopyIconButton } from "../CopyIconButton";
import { EmptyStateText } from "../EmptyStateText";
import { Markdown } from "../Markdown";
import { Button } from "../core/Button";

interface Props {
  analysis: AiResponseAnalysis;
  renderMarkdown?: boolean;
  showReasoning?: boolean;
  compact?: boolean;
  className?: string;
}

export function AiResponseAnalysisView({
  analysis,
  renderMarkdown = true,
  showReasoning = true,
  compact = false,
  className,
}: Props) {
  const { t } = useTranslation();
  const [showRequestContext, setShowRequestContext] = useState(true);
  const hasRequestContext = analysis.requestMessages.length > 0;
  const visibleRequestMessages = showRequestContext ? analysis.requestMessages : [];

  return (
    <div className={classNames("h-full min-h-0 flex flex-col bg-surface", className)}>
      <div
        className={classNames(
          "shrink-0 border-b border-border-subtle",
          compact ? "px-2 py-2" : "px-3 py-2.5",
        )}
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone="primary" icon="sparkles">
            {formatLabel(analysis)}
          </Badge>
          {analysis.model && <Badge tone="secondary">{analysis.model}</Badge>}
          {analysis.streaming && (
            <Badge tone="info" icon="arrow_big_down_dash">
              {t("aiResponse.streaming")}
            </Badge>
          )}
          {!analysis.complete && (
            <Badge tone="warning" icon="alert_triangle">
              {t("aiResponse.incomplete")}
            </Badge>
          )}
          {analysis.status && !analysis.finishReasons.includes(analysis.status) && (
            <Badge tone="secondary">
              {t("aiResponse.status")}: {analysis.status}
            </Badge>
          )}
          {analysis.finishReasons.map((reason) => (
            <Badge key={reason} tone="secondary">
              {t("aiResponse.finishReason")}: {reason}
            </Badge>
          ))}
        </div>
        <UsageSummary usage={analysis.usage} compact={compact} />
      </div>

      <div className={classNames("min-h-0 flex-1 overflow-auto", compact ? "p-2" : "p-3")}>
        <div className="mb-2 flex items-center justify-between gap-2">
          <div className="text-xs font-medium uppercase tracking-wide text-text-subtlest">
            {t("aiResponse.conversation")}
          </div>
          {hasRequestContext && (
            <Button
              size="xs"
              variant="border"
              color="secondary"
              onClick={() => setShowRequestContext((v) => !v)}
            >
              {showRequestContext ? t("aiResponse.hideInput") : t("aiResponse.showInput")}
            </Button>
          )}
        </div>

        {!hasRequestContext && analysis.responseMessages.length === 0 ? (
          <EmptyStateText>{t("aiResponse.noConversation")}</EmptyStateText>
        ) : (
          <VStack space={2}>
            {visibleRequestMessages.length > 0 && (
              <>
                <ConversationSectionLabel>{t("aiResponse.inputContext")}</ConversationSectionLabel>
                {visibleRequestMessages.map((message) => (
                  <ConversationMessageView
                    key={message.id}
                    message={message}
                    renderMarkdown={renderMarkdown}
                    showReasoning={showReasoning}
                  />
                ))}
              </>
            )}
            {analysis.responseMessages.length > 0 && (
              <>
                <ConversationSectionLabel>{t("aiResponse.output")}</ConversationSectionLabel>
                {analysis.responseMessages.map((message) => (
                  <ConversationMessageView
                    key={message.id}
                    message={message}
                    renderMarkdown={renderMarkdown}
                    showReasoning={showReasoning}
                  />
                ))}
              </>
            )}
            {!showRequestContext && analysis.responseMessages.length === 0 && (
              <EmptyStateText>{t("aiResponse.noOutput")}</EmptyStateText>
            )}
          </VStack>
        )}
      </div>
    </div>
  );
}

function UsageSummary({ usage, compact }: { usage: AiUsageSummary; compact: boolean }) {
  const { t } = useTranslation();
  const coreMetrics = [
    {
      key: "total",
      label: t("aiResponse.totalTokens"),
      value: usage.totalTokens,
      emphasize: true,
      estimated: usage.totalTokensEstimated === true,
    },
    { key: "input", label: t("aiResponse.inputTokens"), value: usage.inputTokens },
    { key: "output", label: t("aiResponse.outputTokens"), value: usage.outputTokens },
    { key: "cacheWrite", label: t("aiResponse.cacheWriteTokens"), value: usage.cacheWriteTokens },
    { key: "cacheRead", label: t("aiResponse.cacheReadTokens"), value: usage.cacheReadTokens },
    { key: "reasoning", label: t("aiResponse.reasoningTokens"), value: usage.reasoningTokens },
  ];
  const additionalMetrics = usage.metrics.filter((metric) => !isCoreUsageMetricKey(metric.key));

  return (
    <div className="mt-2">
      <div
        className={classNames(
          "grid gap-1.5",
          compact ? "grid-cols-2 lg:grid-cols-3" : "grid-cols-2 md:grid-cols-3 xl:grid-cols-6",
        )}
      >
        {coreMetrics.map((metric) => (
          <MetricCard
            key={metric.key}
            label={metric.label}
            value={metric.value == null ? "—" : formatNumber(metric.value)}
            emphasize={metric.emphasize}
            hint={metric.estimated ? t("aiResponse.computedTotal") : undefined}
          />
        ))}
        {usage.costAmounts.length > 0 ? (
          usage.costAmounts.map((cost) => (
            <CostCard key={`${cost.key}:${cost.currency ?? ""}`} cost={cost} />
          ))
        ) : (
          <MetricCard
            label={t("aiResponse.cost")}
            value="—"
            hint={t("aiResponse.costNotReturned")}
          />
        )}
      </div>
      {(usage.serviceTier != null || additionalMetrics.length > 0) && (
        <details className="mt-1.5 text-xs text-text-subtle">
          <summary className="cursor-pointer select-none hover:text-text">
            {t("aiResponse.moreUsageDetails")}
          </summary>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {usage.serviceTier != null && (
              <InlineCode>
                {t("aiResponse.serviceTier")}: {usage.serviceTier}
              </InlineCode>
            )}
            {additionalMetrics.map((metric) => (
              <InlineCode key={metric.key} title={metric.key}>
                {metric.label}: {formatNumber(metric.value)}
              </InlineCode>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}

const CORE_USAGE_METRIC_KEYS = new Set([
  "usage.prompt_tokens",
  "usage.completion_tokens",
  "usage.input_tokens",
  "usage.output_tokens",
  "usage.total_tokens",
  "usage.cache_creation_input_tokens",
  "usage.cache_read_input_tokens",
  "usage.prompt_cache_hit_tokens",
  "usage.prompt_cache_write_tokens",
  "usage.cached_tokens",
  "usage.prompt_tokens_details.cached_tokens",
  "usage.input_tokens_details.cached_tokens",
  "usage.completion_tokens_details.reasoning_tokens",
  "usage.output_tokens_details.reasoning_tokens",
  "usageMetadata.promptTokenCount",
  "usageMetadata.candidatesTokenCount",
  "usageMetadata.totalTokenCount",
  "usageMetadata.cachedContentTokenCount",
  "usageMetadata.thoughtsTokenCount",
]);

function isCoreUsageMetricKey(key: string): boolean {
  return CORE_USAGE_METRIC_KEYS.has(key);
}

function MetricCard({
  label,
  value,
  hint,
  emphasize,
}: {
  label: string;
  value: string;
  hint?: string;
  emphasize?: boolean;
}) {
  return (
    <div
      title={hint}
      className={classNames(
        "min-w-0 rounded-md border px-2 py-1.5",
        emphasize
          ? "border-primary/40 bg-primary/10"
          : "border-border-subtle bg-surface-highlight/40",
      )}
    >
      <div className="truncate text-[11px] uppercase tracking-wide text-text-subtlest">{label}</div>
      <div
        className={classNames(
          "mt-0.5 truncate font-mono text-sm tabular-nums",
          emphasize ? "font-semibold text-primary" : "text-text",
        )}
      >
        {value}
      </div>
    </div>
  );
}

function CostCard({ cost }: { cost: AiCostAmount }) {
  const { t } = useTranslation();
  const title = cost.currency == null ? t("aiResponse.costCurrencyUnknown") : undefined;
  return (
    <div
      className="min-w-0 rounded-md border border-success/40 bg-success/10 px-2 py-1.5"
      title={title ?? cost.key}
    >
      <div className="truncate text-[11px] uppercase tracking-wide text-text-subtlest">
        {cost.key === "usage.cost" || cost.key === "cost" ? t("aiResponse.cost") : cost.label}
      </div>
      <div className="mt-0.5 truncate font-mono text-sm font-semibold tabular-nums text-success">
        {formatCost(cost)}
      </div>
    </div>
  );
}

function ConversationSectionLabel({ children }: { children: string }) {
  return (
    <div className="mt-1 flex items-center gap-2 text-[11px] font-medium uppercase tracking-wide text-text-subtlest">
      <span>{children}</span>
      <div className="h-px flex-1 bg-border-subtle" />
    </div>
  );
}

function ConversationMessageView({
  message,
  renderMarkdown,
  showReasoning,
}: {
  message: AiConversationMessage;
  renderMarkdown: boolean;
  showReasoning: boolean;
}) {
  const { t } = useTranslation();
  const visibleParts = message.parts.filter((part) => part.type !== "reasoning" || showReasoning);
  const copyText = message.parts
    .map((part) => part.text)
    .filter((text): text is string => text != null && text.length > 0)
    .join("\n\n");

  return (
    <div
      className={classNames(
        "rounded-lg border px-3 py-2 shadow-sm",
        message.role === "user" && "border-primary/25 bg-primary/5",
        message.role === "system" && "border-notice/25 bg-notice/5",
        message.role === "assistant" && "border-success/25 bg-success/5",
        message.role === "tool" && "border-warning/25 bg-warning/5",
        !["user", "system", "assistant", "tool"].includes(message.role) &&
          "border-border-subtle bg-surface-highlight/30",
      )}
    >
      <div className="mb-1.5 flex min-w-0 items-center gap-1.5">
        <RoleIcon role={message.role} />
        <span className="text-xs font-semibold text-text">{roleLabel(message.role, t)}</span>
        <InlineCode className="py-0 text-[10px]">
          {message.source === "request" ? t("aiResponse.input") : t("aiResponse.output")}
        </InlineCode>
        {message.itemType && message.itemType !== "message" && (
          <InlineCode className="py-0 text-[10px]">{message.itemType}</InlineCode>
        )}
        {message.finishReason && (
          <span className="truncate text-xs text-text-subtlest">· {message.finishReason}</span>
        )}
        {copyText && (
          <CopyIconButton
            className="ml-auto h-auto w-auto p-1"
            size="xs"
            variant="border"
            color="secondary"
            title={t("aiResponse.copyMessage")}
            text={copyText}
          />
        )}
      </div>
      {visibleParts.length === 0 ? (
        <div className="text-xs italic text-text-subtlest">
          {t("aiResponse.hiddenReasoningOnly")}
        </div>
      ) : (
        <VStack space={2}>
          {visibleParts.map((part, index) => (
            <ConversationPartView key={index} part={part} renderMarkdown={renderMarkdown} />
          ))}
        </VStack>
      )}
    </div>
  );
}

function ConversationPartView({
  part,
  renderMarkdown,
}: {
  part: AiConversationPart;
  renderMarkdown: boolean;
}) {
  const { t } = useTranslation();

  if (part.type === "reasoning") {
    return (
      <div className="rounded-md border-l-2 border-notice/50 bg-notice/5 px-2.5 py-1.5">
        <div className="mb-1 flex items-center gap-1 text-[11px] font-medium uppercase tracking-wide text-notice">
          <Icon icon="sparkles" size="2xs" color="notice" />
          {t("aiResponse.reasoning")}
        </div>
        {part.text ? (
          <pre className="whitespace-pre-wrap wrap-break-word font-mono text-xs italic text-text-subtle select-auto cursor-auto">
            {part.text}
          </pre>
        ) : (
          <div className="text-xs italic text-text-subtlest">
            {part.detail ?? t("aiResponse.redactedReasoning")}
          </div>
        )}
      </div>
    );
  }

  if (part.type === "tool_call" || part.type === "tool_result") {
    const isCall = part.type === "tool_call";
    return (
      <div className="overflow-hidden rounded-md border border-border-subtle bg-surface">
        <div className="flex items-center gap-1.5 border-b border-border-subtle bg-surface-highlight/50 px-2 py-1">
          <Icon
            icon={isCall ? "wrench" : "arrow_big_down_dash"}
            size="xs"
            color={isCall ? "warning" : "info"}
          />
          <span className="text-xs font-medium text-text">
            {isCall ? t("aiResponse.toolCall") : t("aiResponse.toolResult")}
          </span>
          {part.name && <InlineCode className="py-0 text-[11px]">{part.name}</InlineCode>}
          {part.detail && (
            <span className="ml-auto truncate font-mono text-[11px] text-text-subtlest">
              {part.detail}
            </span>
          )}
        </div>
        {part.text && (
          <pre className="max-h-72 overflow-auto whitespace-pre-wrap wrap-break-word px-2.5 py-2 font-mono text-xs select-auto cursor-auto">
            {prettyMaybeJson(part.text, part.language === "json")}
          </pre>
        )}
      </div>
    );
  }

  if (part.type === "image" || part.type === "audio" || part.type === "file") {
    const icon = part.type === "image" ? "file" : part.type === "audio" ? "file" : "file";
    const label =
      part.type === "image"
        ? t("aiResponse.image")
        : part.type === "audio"
          ? t("aiResponse.audio")
          : t("aiResponse.file");
    return (
      <div className="flex min-w-0 items-center gap-2 rounded-md border border-border-subtle bg-surface-highlight/30 px-2.5 py-2 text-xs text-text-subtle">
        <Icon icon={icon} size="sm" color="info" />
        <span className="font-medium text-text">{label}</span>
        {part.mimeType && <InlineCode className="py-0">{part.mimeType}</InlineCode>}
        <span className="truncate">{part.name ?? part.detail ?? ""}</span>
      </div>
    );
  }

  if (part.type === "data" || part.type === "other") {
    return (
      <div className="rounded-md border border-border-subtle bg-surface-highlight/30 px-2.5 py-2">
        {part.name && (
          <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-text-subtlest">
            {part.name}
          </div>
        )}
        {part.text && (
          <pre className="whitespace-pre-wrap wrap-break-word font-mono text-xs text-text-subtle select-auto cursor-auto">
            {part.text}
          </pre>
        )}
      </div>
    );
  }

  if (!part.text) return null;
  return renderMarkdown ? (
    <Markdown className="select-auto cursor-auto text-sm">{part.text}</Markdown>
  ) : (
    <pre className="whitespace-pre-wrap wrap-break-word font-mono text-sm select-auto cursor-auto">
      {part.text}
    </pre>
  );
}

function RoleIcon({ role }: { role: string }) {
  if (role === "user") return <Icon icon="arrow_big_right" size="xs" color="primary" />;
  if (role === "system") return <Icon icon="settings" size="xs" color="notice" />;
  if (role === "tool") return <Icon icon="wrench" size="xs" color="warning" />;
  return <Icon icon="sparkles" size="xs" color="success" />;
}

function Badge({
  tone,
  icon,
  children,
}: {
  tone: "primary" | "secondary" | "info" | "warning";
  icon?: "sparkles" | "arrow_big_down_dash" | "alert_triangle";
  children: ReactNode;
}) {
  return (
    <span
      className={classNames(
        "inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-xs",
        tone === "primary" && "border-primary/30 bg-primary/10 text-primary",
        tone === "secondary" && "border-border-subtle bg-surface-highlight/50 text-text-subtle",
        tone === "info" && "border-info/30 bg-info/10 text-info",
        tone === "warning" && "border-warning/30 bg-warning/10 text-warning",
      )}
    >
      {icon && <Icon icon={icon} size="2xs" color={tone === "secondary" ? "secondary" : tone} />}
      <span className="truncate">{children}</span>
    </span>
  );
}

function roleLabel(role: string, t: (key: string) => string): string {
  if (role === "user") return t("aiResponse.roleUser");
  if (role === "system") return t("aiResponse.roleSystem");
  if (role === "tool") return t("aiResponse.roleTool");
  if (role === "assistant") return t("aiResponse.roleAssistant");
  return role;
}

function formatLabel(analysis: AiResponseAnalysis): string {
  if (analysis.format === "openai_chat") return "OpenAI Chat Completions";
  if (analysis.format === "openai_responses") return "OpenAI Responses";
  if (analysis.format === "anthropic") return "Anthropic Messages";
  return "Gemini Generate Content";
}

function formatNumber(value: number): string {
  return new Intl.NumberFormat().format(value);
}

function formatCost(cost: AiCostAmount): string {
  if (cost.currency != null && /^[A-Za-z]{3}$/.test(cost.currency)) {
    try {
      return new Intl.NumberFormat(undefined, {
        style: "currency",
        currency: cost.currency.toUpperCase(),
        minimumFractionDigits: cost.value >= 0.01 ? 2 : 0,
        maximumFractionDigits: cost.value >= 0.01 ? 2 : 8,
      }).format(cost.value);
    } catch {
      // Fall through to a plain number below.
    }
  }
  const value =
    Math.abs(cost.value) < 0.01 && cost.value !== 0
      ? cost.value.toPrecision(3)
      : String(cost.value);
  return cost.currency ? `${value} ${cost.currency}` : value;
}

function prettyMaybeJson(text: string, tryJson: boolean): string {
  if (!tryJson) return text;
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}
