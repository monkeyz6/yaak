import { useTranslation } from "@yaakapp-internal/i18n";
import type {
  AiConversationMessage,
  AiConversationPart,
  AiCostAmount,
  AiResponseAnalysis,
  AiResponseFormat,
  AiUsageIssue,
  AiUsageSummary,
} from "@yaakapp-internal/sse";
import { Icon, type IconProps } from "@yaakapp-internal/ui";
import classNames from "classnames";
import type { ReactNode } from "react";
import { memo, useMemo, useState } from "react";
import { CopyIconButton } from "../CopyIconButton";
import { Tooltip } from "../core/Tooltip";
import { EmptyStateText } from "../EmptyStateText";
import { Markdown } from "../Markdown";

const LONG_TEXT_LIMIT = 6000;
const COLLAPSE_REQUEST_AFTER = 6;
const RECENT_REQUEST_MESSAGES = 2;
const AUTO_OPEN_TOOL_TEXT_LIMIT = 240;

interface Props {
  analysis: AiResponseAnalysis;
  renderMarkdown?: boolean;
  showReasoning?: boolean;
  compact?: boolean;
  className?: string;
  toolbar?: ReactNode;
}

export function AiResponseAnalysisView({
  analysis,
  renderMarkdown = true,
  showReasoning = false,
  compact = false,
  className,
  toolbar,
}: Props) {
  const { t } = useTranslation();
  const [showEarlier, setShowEarlier] = useState(false);
  const { requestMessages, responseMessages } = analysis;
  const hiddenCount =
    !showEarlier && requestMessages.length > COLLAPSE_REQUEST_AFTER
      ? requestMessages.length - RECENT_REQUEST_MESSAGES
      : 0;
  const visibleRequestMessages =
    hiddenCount > 0 ? requestMessages.slice(hiddenCount) : requestMessages;
  const padding = compact ? "px-3" : "px-4";

  return (
    <div className={classNames("h-full min-h-0 flex flex-col bg-surface", className)}>
      <header className={classNames("shrink-0 border-b border-border-subtle py-2.5", padding)}>
        <div className="flex min-h-6 min-w-0 items-center gap-2">
          <AiResponseTitle analysis={analysis} />
          {toolbar && <div className="ml-auto flex shrink-0 items-center gap-1">{toolbar}</div>}
        </div>
        <UsageStrip usage={analysis.usage} issues={analysis.usageIssues} />
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {requestMessages.length === 0 && responseMessages.length === 0 ? (
          <EmptyStateText>{t("aiResponse.noConversation")}</EmptyStateText>
        ) : (
          <div className={classNames("flex min-w-0 flex-col gap-4 py-4", padding)}>
            {requestMessages.length > COLLAPSE_REQUEST_AFTER && (
              <button
                type="button"
                onClick={() => setShowEarlier((value) => !value)}
                className="mx-auto flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] text-text-subtle hover:bg-surface-highlight hover:text-text"
              >
                <Icon icon="chevrons_up_down" size="xs" />
                {showEarlier
                  ? t("aiResponse.showLess")
                  : t("aiResponse.earlierMessages", { count: hiddenCount })}
              </button>
            )}
            {visibleRequestMessages.map((message) => (
              <MessageRow
                key={message.id}
                message={message}
                renderMarkdown={renderMarkdown}
                showReasoning={showReasoning}
              />
            ))}
            {requestMessages.length > 0 && responseMessages.length > 0 && (
              <div className="h-px shrink-0 bg-border-subtle" />
            )}
            {responseMessages.map((message) => (
              <MessageRow
                key={message.id}
                message={message}
                renderMarkdown={renderMarkdown}
                showReasoning={showReasoning}
              />
            ))}
            {responseMessages.length === 0 && (
              <div className="text-center text-xs text-text-subtlest">
                {t("aiResponse.noOutput")}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export function aiResponseOutputText(analysis: AiResponseAnalysis): string {
  return analysis.responseMessages
    .flatMap((message) => message.parts)
    .filter((part) => part.type === "text" && part.text)
    .map((part) => part.text)
    .join("\n\n");
}

export function AiResponseTextView({
  analysis,
  toolbar,
}: {
  analysis: AiResponseAnalysis;
  toolbar?: ReactNode;
}) {
  const { t } = useTranslation();
  const text = useMemo(() => aiResponseOutputText(analysis), [analysis]);
  return (
    <div className="h-full min-h-0 flex flex-col bg-surface">
      <header className="flex min-h-6 min-w-0 shrink-0 items-center gap-2 border-b border-border-subtle px-4 py-2.5">
        <AiResponseTitle analysis={analysis} />
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {text && (
            <CopyIconButton
              size="xs"
              iconColor="secondary"
              title={t("aiResponse.copyMessage")}
              text={text}
            />
          )}
          {toolbar}
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4">
        {text ? (
          <LongText
            text={text}
            className="whitespace-pre-wrap wrap-break-word text-[13px] leading-relaxed"
          />
        ) : (
          <EmptyStateText>{t("aiResponse.noOutput")}</EmptyStateText>
        )}
      </div>
    </div>
  );
}

export function AiResponseTitle({ analysis }: { analysis: AiResponseAnalysis }) {
  const { t } = useTranslation();
  const rawOutcomes = [analysis.status, ...analysis.finishReasons].filter(
    (value): value is string => value != null && value !== "",
  );
  const outcomes = [...new Set(rawOutcomes.map((value) => outcomeLabel(value, t)))];

  return (
    <div className="flex min-w-0 items-center gap-2 text-xs">
      <span className="shrink-0 font-semibold text-text">{formatLabel(analysis.format)}</span>
      {analysis.model && (
        <span className="min-w-0 truncate text-text-subtle" title={analysis.model}>
          {analysis.model}
        </span>
      )}
      {analysis.streaming && (
        <Icon
          icon="arrow_big_down_dash"
          size="xs"
          color="secondary"
          title={t("aiResponse.streaming")}
        />
      )}
      {!analysis.complete && (
        <Icon icon="alert_triangle" size="xs" color="warning" title={t("aiResponse.incomplete")} />
      )}
      {outcomes.length > 0 && (
        <span className="shrink-0 text-[11px] text-text-subtlest" title={rawOutcomes.join(" · ")}>
          {outcomes.join(" · ")}
        </span>
      )}
    </div>
  );
}

const USAGE_ISSUE_MESSAGE_KEYS: Record<string, string> = {
  negative_tokens: "aiResponse.issueNegativeTokens",
  reasoning_exceeds_output: "aiResponse.issueReasoningExceedsOutput",
  total_mismatch: "aiResponse.issueTotalMismatch",
  cache_exceeds_input: "aiResponse.issueCacheExceedsInput",
  missing_usage: "aiResponse.issueMissingUsage",
  missing_key_field: "aiResponse.issueMissingKeyField",
  invalid_field_type: "aiResponse.issueInvalidFieldType",
  zero_output_with_content: "aiResponse.issueZeroOutputWithContent",
  stream_usage_conflict: "aiResponse.issueStreamUsageConflict",
};

function useUsageIssueText() {
  const { t } = useTranslation();
  return (issue: AiUsageIssue): string => {
    const values: Record<string, string | number> = { ...issue.values };
    if (issue.ruleId === "missing_key_field") {
      values.field =
        issue.field === "input"
          ? t("aiResponse.issueFieldInput")
          : issue.field === "output"
            ? t("aiResponse.issueFieldOutput")
            : t("aiResponse.issueFieldTotal");
    }
    const key = USAGE_ISSUE_MESSAGE_KEYS[issue.ruleId];
    if (key == null) return issue.ruleId;
    return t(key as never, values) as string;
  };
}

function issuesByField(issues: AiUsageIssue[]): Map<string, AiUsageIssue[]> {
  const map = new Map<string, AiUsageIssue[]>();
  for (const issue of issues) {
    const list = map.get(issue.field) ?? [];
    list.push(issue);
    map.set(issue.field, list);
  }
  return map;
}

function severityOf(issues: AiUsageIssue[] | undefined): "error" | "warning" | null {
  if (issues == null || issues.length === 0) return null;
  return issues.some((issue) => issue.severity === "error") ? "error" : "warning";
}

function UsageIssueTooltip({ issues, children }: { issues: AiUsageIssue[]; children: ReactNode }) {
  const issueText = useUsageIssueText();
  return (
    <Tooltip
      contentClassName="bg-surface-highlight/85 backdrop-blur-md shadow-lg rounded-lg border-border-subtle"
      content={
        <div className="flex flex-col gap-1.5 text-[12px] leading-snug">
          {issues.map((issue, index) => (
            <div key={`${issue.ruleId}.${index}`} className="flex items-start gap-1.5">
              <span
                className={classNames(
                  "mt-[5px] h-1.5 w-1.5 shrink-0 rounded-full",
                  issue.severity === "error" ? "bg-danger" : "bg-warning",
                )}
              />
              <span className="text-text">{issueText(issue)}</span>
            </div>
          ))}
        </div>
      }
    >
      {children}
    </Tooltip>
  );
}

function UsageStrip({ usage, issues }: { usage: AiUsageSummary; issues: AiUsageIssue[] }) {
  const { t, i18n } = useTranslation();
  const [showDetails, setShowDetails] = useState(false);
  const locale = i18n.language;
  const issueText = useUsageIssueText();
  const grouped = issuesByField(issues);
  const stripIssues = grouped.get("usage");
  const extraMetrics = usage.metrics.filter((metric) => !CORE_USAGE_METRIC_KEYS.has(metric.key));
  const hasDetails = usage.serviceTier != null || extraMetrics.length > 0;
  const stats = [
    { key: "input", label: t("aiResponse.inputTokens"), value: usage.inputTokens },
    { key: "output", label: t("aiResponse.outputTokens"), value: usage.outputTokens },
    { key: "cacheWrite", label: t("aiResponse.cacheWriteTokens"), value: usage.cacheWriteTokens },
    { key: "cacheRead", label: t("aiResponse.cacheReadTokens"), value: usage.cacheReadTokens },
    ...(usage.reasoningTokens != null || grouped.has("reasoning")
      ? [{ key: "reasoning", label: t("aiResponse.reasoningTokens"), value: usage.reasoningTokens }]
      : []),
  ];
  const totalIssues = grouped.get("total");
  const totalSeverity = severityOf(totalIssues);

  return (
    <div className="mt-2">
      <div className="flex flex-wrap items-end gap-x-5 gap-y-2">
        <div className="flex items-end gap-1.5">
          {stripIssues != null && stripIssues.length > 0 && (
            <UsageIssueTooltip issues={stripIssues}>
              <span
                aria-label={stripIssues.map(issueText).join("；")}
                className="mb-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-warning"
              />
            </UsageIssueTooltip>
          )}
          {totalIssues != null && totalIssues.length > 0 ? (
            <UsageIssueTooltip issues={totalIssues}>
              <div className="min-w-0">
                <StatLabel>{t("aiResponse.totalTokens")}</StatLabel>
                <div
                  className={classNames(
                    "text-lg font-semibold leading-tight tabular-nums",
                    totalSeverity === "error"
                      ? "text-danger"
                      : totalSeverity === "warning"
                        ? "text-warning"
                        : "text-text",
                  )}
                >
                  {usage.totalTokens == null
                    ? "—"
                    : `${usage.totalTokensEstimated ? "≈ " : ""}${formatNumber(usage.totalTokens, locale)}`}
                </div>
              </div>
            </UsageIssueTooltip>
          ) : (
            <div
              className="min-w-0"
              title={usage.totalTokensEstimated ? t("aiResponse.computedTotal") : undefined}
            >
              <StatLabel>{t("aiResponse.totalTokens")}</StatLabel>
              <div className="text-lg font-semibold leading-tight tabular-nums text-text">
                {usage.totalTokens == null
                  ? "—"
                  : `${usage.totalTokensEstimated ? "≈ " : ""}${formatNumber(usage.totalTokens, locale)}`}
              </div>
            </div>
          )}
        </div>
        {stats.map((stat) => (
          <Stat
            key={stat.key}
            label={stat.label}
            value={stat.value == null ? null : formatNumber(stat.value, locale)}
            issues={grouped.get(stat.key)}
          />
        ))}
        {usage.costAmounts.map((cost) => (
          <Stat
            key={`${cost.key}:${cost.currency ?? ""}`}
            label={t("aiResponse.cost")}
            value={formatCost(cost, locale)}
            title={cost.currency == null ? t("aiResponse.costCurrencyUnknown") : cost.key}
            tone="success"
          />
        ))}
        {hasDetails && (
          <button
            type="button"
            aria-expanded={showDetails}
            title={t("aiResponse.moreUsageDetails")}
            onClick={() => setShowDetails((v) => !v)}
            className="ml-auto flex h-6 w-6 items-center justify-center self-center rounded-full text-text-subtle hover:bg-surface-highlight hover:text-text"
          >
            <Icon icon={showDetails ? "chevron_down" : "ellipsis"} size="sm" />
          </button>
        )}
      </div>
      {showDetails && hasDetails && (
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px]">
          {usage.serviceTier != null && (
            <DetailItem label={t("aiResponse.serviceTier")} value={usage.serviceTier} />
          )}
          {extraMetrics.map((metric) => (
            <DetailItem
              key={metric.key}
              label={metric.label}
              value={formatNumber(metric.value, locale)}
              title={metric.key}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function StatLabel({ children }: { children: ReactNode }) {
  return <div className="truncate text-[11px] leading-4 text-text-subtlest">{children}</div>;
}

function Stat({
  label,
  value,
  title,
  tone,
  issues,
}: {
  label: string;
  value: string | null;
  title?: string;
  tone?: "success";
  issues?: AiUsageIssue[];
}) {
  const severity = severityOf(issues);
  const body = (
    <div className="min-w-0" title={severity == null ? title : undefined}>
      <StatLabel>{label}</StatLabel>
      <div
        className={classNames(
          "text-[13px] leading-5 tabular-nums",
          severity === "error"
            ? "font-medium text-danger"
            : severity === "warning"
              ? "font-medium text-warning"
              : value == null
                ? "text-text-subtlest"
                : tone === "success"
                  ? "font-medium text-success"
                  : "text-text",
        )}
      >
        {value ?? "—"}
      </div>
    </div>
  );
  if (issues != null && issues.length > 0) {
    return <UsageIssueTooltip issues={issues}>{body}</UsageIssueTooltip>;
  }
  return body;
}

function DetailItem({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <span className="min-w-0 truncate" title={title}>
      <span className="text-text-subtlest">{label}</span>{" "}
      <span className="tabular-nums text-text-subtle">{value}</span>
    </span>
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

const MessageRow = memo(
  function MessageRow({
    message,
    renderMarkdown,
    showReasoning,
  }: {
    message: AiConversationMessage;
    renderMarkdown: boolean;
    showReasoning: boolean;
  }) {
    const { t } = useTranslation();
    const isUser = message.role === "user";
    const caption = isUser || message.role === "assistant" ? null : roleLabel(message.role, t);
    const copyText = useMemo(
      () =>
        message.parts
          .map((part) => part.text)
          .filter((text): text is string => text != null && text.length > 0)
          .join("\n\n"),
      [message.parts],
    );

    const copyButton = copyText ? (
      <CopyIconButton
        className="h-6 w-6 shrink-0 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
        size="xs"
        iconColor="secondary"
        title={t("aiResponse.copyMessage")}
        text={copyText}
      />
    ) : null;

    return (
      <div
        className={classNames(
          "group flex min-w-0 flex-col gap-1 [content-visibility:auto] [contain-intrinsic-size:auto_64px]",
          isUser ? "items-end" : "items-stretch",
        )}
      >
        {caption && (
          <div className="flex items-center gap-1.5 text-[11px] text-text-subtlest">
            <RoleIcon role={message.role} />
            <span>{caption}</span>
          </div>
        )}
        <div
          className={classNames(
            "flex min-w-0 max-w-full items-start gap-1",
            isUser && "justify-end",
          )}
        >
          {isUser && copyButton}
          <div
            className={classNames(
              "flex min-w-0 flex-col gap-2",
              isUser ? "max-w-[85%] rounded-2xl bg-surface-highlight px-3.5 py-2" : "flex-1",
              message.role === "system" && "text-text-subtle",
            )}
          >
            {message.parts.map((part, index) => (
              <PartView
                key={index}
                part={part}
                renderMarkdown={renderMarkdown && !isUser}
                showReasoning={showReasoning}
              />
            ))}
          </div>
          {!isUser && copyButton}
        </div>
      </div>
    );
  },
  (prev, next) =>
    prev.renderMarkdown === next.renderMarkdown &&
    prev.showReasoning === next.showReasoning &&
    sameMessage(prev.message, next.message),
);

function PartView({
  part,
  renderMarkdown,
  showReasoning,
}: {
  part: AiConversationPart;
  renderMarkdown: boolean;
  showReasoning: boolean;
}) {
  const { t } = useTranslation();

  if (part.type === "reasoning") {
    return (
      <Disclosure icon="sparkles" label={t("aiResponse.reasoning")} defaultOpen={showReasoning}>
        {part.text ? (
          <LongText
            text={part.text}
            className="whitespace-pre-wrap wrap-break-word text-xs leading-relaxed text-text-subtle"
          />
        ) : (
          <div className="text-xs text-text-subtlest">
            {part.detail ?? t("aiResponse.redactedReasoning")}
          </div>
        )}
      </Disclosure>
    );
  }

  if (part.type === "tool_call" || part.type === "tool_result") {
    const isCall = part.type === "tool_call";
    const text = part.text ?? "";
    return (
      <Disclosure
        icon={isCall ? "wrench" : "corner_right_down"}
        label={part.name ?? (isCall ? t("aiResponse.toolCall") : t("aiResponse.toolResult"))}
        title={isCall ? t("aiResponse.toolCall") : t("aiResponse.toolResult")}
        preview={text ? text.slice(0, 160).replace(/\s+/g, " ") : undefined}
        meta={part.detail}
        defaultOpen={text.length > 0 && text.length <= AUTO_OPEN_TOOL_TEXT_LIMIT}
      >
        {text && <CodeBlock text={text} json={part.language === "json"} />}
      </Disclosure>
    );
  }

  if (part.type === "image" && part.href) {
    return <GeneratedImage part={part} label={t("aiResponse.image")} />;
  }

  if (part.type === "image" || part.type === "audio" || part.type === "file") {
    const label =
      part.type === "image"
        ? t("aiResponse.image")
        : part.type === "audio"
          ? t("aiResponse.audio")
          : t("aiResponse.file");
    return (
      <div className="flex w-fit max-w-full min-w-0 items-center gap-1.5 rounded-lg bg-surface-highlight/60 px-2.5 py-1 text-xs text-text-subtle">
        <Icon icon="file" size="xs" />
        <span className="shrink-0 text-text">{label}</span>
        {part.mimeType && <span className="shrink-0 font-mono text-[11px]">{part.mimeType}</span>}
        {(part.name ?? part.detail) && (
          <span className="min-w-0 truncate text-text-subtlest">{part.name ?? part.detail}</span>
        )}
      </div>
    );
  }

  if (part.type === "data" || part.type === "other") {
    if (!part.text) return null;
    const label =
      part.name === "settings"
        ? t("aiResponse.generationSettings")
        : part.name === "revised_prompt"
          ? t("aiResponse.revisedPrompt")
          : (part.name ?? t("aiResponse.data"));
    return (
      <Disclosure icon="code" label={label} preview={part.text.slice(0, 160).replace(/\s+/g, " ")}>
        <CodeBlock text={part.text} json />
      </Disclosure>
    );
  }

  if (!part.text) return null;
  return renderMarkdown ? (
    <LongText text={part.text} markdown />
  ) : (
    <LongText
      text={part.text}
      className="whitespace-pre-wrap wrap-break-word text-[13px] leading-relaxed"
    />
  );
}

function GeneratedImage({ part, label }: { part: AiConversationPart; label: string }) {
  const [expanded, setExpanded] = useState(false);
  const caption = [part.mimeType, part.detail].filter(Boolean).join(" · ");
  return (
    <div className="flex max-w-full min-w-0 flex-col items-start gap-1">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
        className="block overflow-hidden rounded-xl border border-border-subtle/60 bg-surface-highlight/40 transition-colors hover:border-border"
      >
        <img
          src={part.href}
          alt={part.detail ?? label}
          loading="lazy"
          decoding="async"
          draggable={false}
          className={classNames(
            "block object-contain",
            expanded ? "max-h-[480px] max-w-full" : "h-24 w-24 object-cover",
          )}
        />
      </button>
      {caption && <div className="text-[11px] text-text-subtlest">{caption}</div>}
    </div>
  );
}

function Disclosure({
  icon,
  label,
  title,
  preview,
  meta,
  defaultOpen = false,
  children,
}: {
  icon: IconProps["icon"];
  label: string;
  title?: string;
  preview?: string;
  meta?: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="min-w-0">
      <button
        type="button"
        aria-expanded={open}
        title={title}
        onClick={() => setOpen((v) => !v)}
        className="flex max-w-full min-w-0 items-center gap-1.5 rounded-md py-0.5 pr-1.5 text-xs text-text-subtle hover:text-text"
      >
        <Icon
          icon="chevron_right"
          size="xs"
          className={classNames("transition-transform duration-150", open && "rotate-90")}
        />
        <Icon icon={icon} size="xs" />
        <span className="shrink-0 font-medium">{label}</span>
        {!open && preview && (
          <span className="min-w-0 truncate font-mono text-[11px] text-text-subtlest">
            {preview}
          </span>
        )}
        {open && meta && (
          <span className="min-w-0 truncate font-mono text-[11px] text-text-subtlest">{meta}</span>
        )}
      </button>
      {open && (
        <div className="mt-1.5 ml-1.5 min-w-0 border-l border-border-subtle pl-3">{children}</div>
      )}
    </div>
  );
}

const CodeBlock = memo(function CodeBlock({ text, json }: { text: string; json: boolean }) {
  const formatted = useMemo(() => (json ? prettyMaybeJson(text) : text), [json, text]);
  return (
    <LongText
      text={formatted}
      className="max-h-80 overflow-auto whitespace-pre-wrap wrap-break-word rounded-lg bg-surface-highlight/50 px-3 py-2 font-mono text-xs leading-relaxed"
    />
  );
});

const LongText = memo(function LongText({
  text,
  markdown,
  className,
}: {
  text: string;
  markdown?: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const truncated = !expanded && text.length > LONG_TEXT_LIMIT;
  const visibleText = truncated ? `${text.slice(0, LONG_TEXT_LIMIT)}…` : text;

  return (
    <div className="min-w-0">
      {markdown ? (
        <Markdown className="select-auto cursor-auto text-[13px] leading-relaxed">
          {visibleText}
        </Markdown>
      ) : (
        <div className={classNames("select-auto cursor-auto", className)}>{visibleText}</div>
      )}
      {text.length > LONG_TEXT_LIMIT && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="mt-1 text-[11px] font-medium text-primary hover:underline"
        >
          {expanded ? t("aiResponse.showLess") : t("aiResponse.showMore")}
        </button>
      )}
    </div>
  );
});

function sameMessage(a: AiConversationMessage, b: AiConversationMessage): boolean {
  if (a === b) return true;
  if (
    a.id !== b.id ||
    a.role !== b.role ||
    a.itemType !== b.itemType ||
    a.finishReason !== b.finishReason ||
    a.parts.length !== b.parts.length
  ) {
    return false;
  }
  return a.parts.every((part, index) => {
    const other = b.parts[index];
    return (
      other != null &&
      part.type === other.type &&
      part.text === other.text &&
      part.name === other.name &&
      part.detail === other.detail &&
      part.mimeType === other.mimeType &&
      part.language === other.language &&
      part.href === other.href
    );
  });
}

function RoleIcon({ role }: { role: string }) {
  if (role === "system" || role === "developer") return <Icon icon="settings" size="xs" />;
  if (role === "tool") return <Icon icon="wrench" size="xs" />;
  return <Icon icon="chat" size="xs" />;
}

function roleLabel(role: string, t: (key: string) => string): string {
  if (role === "user") return t("aiResponse.roleUser");
  if (role === "system") return t("aiResponse.roleSystem");
  if (role === "tool") return t("aiResponse.roleTool");
  if (role === "assistant") return t("aiResponse.roleAssistant");
  return role;
}

const OUTCOME_LABEL_KEYS: Record<string, string> = {
  completed: "aiResponse.outcomeDone",
  stop: "aiResponse.outcomeDone",
  end_turn: "aiResponse.outcomeDone",
  stop_sequence: "aiResponse.outcomeDone",
  finish_reason_stop: "aiResponse.outcomeDone",
  length: "aiResponse.outcomeTruncated",
  max_tokens: "aiResponse.outcomeTruncated",
  max_output_tokens: "aiResponse.outcomeTruncated",
  incomplete: "aiResponse.outcomeTruncated",
  tool_calls: "aiResponse.outcomeToolCall",
  tool_use: "aiResponse.outcomeToolCall",
  function_call: "aiResponse.outcomeToolCall",
  content_filter: "aiResponse.outcomeFiltered",
  safety: "aiResponse.outcomeFiltered",
  recitation: "aiResponse.outcomeFiltered",
  blocklist: "aiResponse.outcomeFiltered",
  prohibited_content: "aiResponse.outcomeFiltered",
  spii: "aiResponse.outcomeFiltered",
  refusal: "aiResponse.outcomeFiltered",
  failed: "aiResponse.outcomeFailed",
  error: "aiResponse.outcomeFailed",
  cancelled: "aiResponse.outcomeCancelled",
  canceled: "aiResponse.outcomeCancelled",
  in_progress: "aiResponse.outcomeInProgress",
  queued: "aiResponse.outcomeInProgress",
};

function outcomeLabel(raw: string, t: (key: string) => string): string {
  const normalized = raw.toLowerCase();
  const key = OUTCOME_LABEL_KEYS[normalized];
  return key ? t(key) : normalized.replaceAll("_", " ");
}

function formatLabel(format: AiResponseFormat): string {
  if (format === "openai_chat") return "OpenAI Chat";
  if (format === "openai_responses") return "OpenAI Responses";
  if (format === "openai_images") return "OpenAI Images";
  if (format === "anthropic") return "Anthropic";
  return "Gemini";
}

const numberFormatters = new Map<string, Intl.NumberFormat>();

function formatNumber(value: number, locale: string): string {
  let formatter = numberFormatters.get(locale);
  if (formatter == null) {
    try {
      formatter = new Intl.NumberFormat(locale);
    } catch {
      formatter = new Intl.NumberFormat();
    }
    numberFormatters.set(locale, formatter);
  }
  return formatter.format(value);
}

function formatCost(cost: AiCostAmount, locale: string): string {
  if (cost.currency != null && /^[A-Za-z]{3}$/.test(cost.currency)) {
    try {
      return new Intl.NumberFormat(locale, {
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

function prettyMaybeJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}
