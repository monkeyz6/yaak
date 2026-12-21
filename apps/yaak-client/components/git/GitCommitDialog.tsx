import type { GitStatus, GitStatusEntry } from "@yaakapp-internal/git";
import { useGit } from "@yaakapp-internal/git";
import { useTranslation } from "@yaakapp-internal/i18n";
import type {
  Environment,
  Folder,
  GrpcRequest,
  HttpRequest,
  WebsocketRequest,
  Workspace,
} from "@yaakapp-internal/models";
import { Banner, HStack, Icon, InlineCode, SplitLayout } from "@yaakapp-internal/ui";
import { type ComponentProps, useCallback, useEffect, useMemo, useState } from "react";
import { modelToYaml } from "../../lib/diffYaml";
import { trackFeatureUsage } from "../../lib/featureFeedback";
import { resolvedModelName } from "../../lib/resolvedModelName";
import { showConfirm } from "../../lib/confirm";
import { showErrorToast } from "../../lib/toast";
import { sync } from "../../init/sync";
import { CommercialUseBanner } from "../CommercialUseBanner";
import { Button } from "../core/Button";
import { Chip } from "../core/Chip";
import type { CheckboxProps } from "../core/Checkbox";
import { Checkbox } from "../core/Checkbox";
import type { CheckboxTreeNode } from "../core/CheckboxTree";
import { CheckboxTree } from "../core/CheckboxTree";
import { DiffViewer } from "../core/Editor/DiffViewer";
import { Input } from "../core/Input";
import { Separator } from "../core/Separator";
import { EmptyStateText } from "../EmptyStateText";
import { useGitCallbacks } from "./callbacks";
import { handlePushResult } from "./git-util";

interface Props {
  syncDir: string;
  onDone: () => void;
  workspace: Workspace;
}

interface CommitTreeNode {
  model: HttpRequest | GrpcRequest | WebsocketRequest | Folder | Environment | Workspace;
  status: GitStatusEntry;
  children: CommitTreeNode[];
  ancestors: CommitTreeNode[];
}

export function GitCommitDialog({ syncDir, onDone, workspace }: Props) {
  const { t } = useTranslation();
  const callbacks = useGitCallbacks(syncDir);
  const [{ status }, { commit, commitAndPush, add, unstage, restore }] = useGit(syncDir, callbacks);
  const [isPushing, setIsPushing] = useState(false);
  const [commitError, setCommitError] = useState<string | null>(null);
  const [message, setMessage] = useState<string>("");
  const [selectedEntry, setSelectedEntry] = useState<GitStatusEntry | null>(null);

  const handleCreateCommit = async () => {
    setCommitError(null);
    try {
      await commit.mutateAsync({ message });
      trackFeatureUsage("git-sync");
      onDone();
    } catch (err) {
      setCommitError(String(err));
    }
  };

  const handleCreateCommitAndPush = async () => {
    setIsPushing(true);
    try {
      const r = await commitAndPush.mutateAsync({ message });
      handlePushResult(r);
      trackFeatureUsage("git-sync");
      onDone();
    } catch (err) {
      showErrorToast({
        id: "git-commit-and-push-error",
        title: t("git.commitAndPushError"),
        message: String(err),
      });
    } finally {
      setIsPushing(false);
    }
  };

  // Optimistic staging state: checkboxes reflect the click immediately instead of
  // waiting for the git mutation + full status refetch round-trip. Entries are
  // dropped once the refetched status reflects them (or when the mutation fails).
  const [stagedOverrides, setStagedOverrides] = useState<Record<string, boolean>>({});
  useEffect(() => {
    setStagedOverrides((prev) => {
      const keys = Object.keys(prev);
      if (keys.length === 0) return prev;
      const entries = status.data?.entries ?? [];
      let changed = false;
      const next = { ...prev };
      for (const path of keys) {
        const entry = entries.find((e) => e.relaPath === path);
        if (entry != null && entry.staged === prev[path]) {
          delete next[path];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [status.data]);

  const setOptimisticStaged = useCallback((relaPaths: string[], staged: boolean | null) => {
    setStagedOverrides((prev) => {
      const next = { ...prev };
      for (const path of relaPaths) {
        if (staged == null) delete next[path];
        else next[path] = staged;
      }
      return next;
    });
  }, []);

  const effectiveEntries = useMemo(() => {
    const entries = status.data?.entries ?? [];
    if (Object.keys(stagedOverrides).length === 0) return entries;
    return entries.map((entry) => {
      const override = stagedOverrides[entry.relaPath];
      return override == null ? entry : { ...entry, staged: override };
    });
  }, [status.data?.entries, stagedOverrides]);

  const { internalEntries, externalEntries, allEntries } = useMemo(() => {
    const allEntries = [];
    const yaakEntries = [];
    const externalEntries = [];

    for (const entry of effectiveEntries) {
      allEntries.push(entry);
      if (entry.next == null && entry.prev == null) {
        externalEntries.push(entry);
      } else {
        yaakEntries.push(entry);
      }
    }
    return { internalEntries: yaakEntries, externalEntries, allEntries };
  }, [effectiveEntries]);

  const hasAddedAnything = allEntries.find((e) => e.staged) != null;
  const hasAnythingToAdd = allEntries.find((e) => e.status !== "current") != null;

  const tree: CommitTreeNode | null = useMemo(() => {
    // Index entries once by model id and parent id — scanning the full entry list
    // per node made tree construction quadratic, which dominated render time in
    // large workspaces.
    const entryByModelId = new Map<string, (typeof internalEntries)[number]>();
    const childrenByParentId = new Map<string, (typeof internalEntries)[number][]>();
    for (const entry of internalEntries) {
      const model = entry.next ?? entry.prev;
      if (model == null) continue;
      entryByModelId.set(model.id, entry);
      const parentId =
        "folderId" in model && model.folderId != null
          ? model.folderId
          : "workspaceId" in model
            ? model.workspaceId
            : null;
      if (parentId != null) {
        const siblings = childrenByParentId.get(parentId) ?? [];
        siblings.push(entry);
        childrenByParentId.set(parentId, siblings);
      }
    }

    const next = (
      model: CommitTreeNode["model"],
      ancestors: CommitTreeNode[],
    ): CommitTreeNode | null => {
      const statusEntry = entryByModelId.get(model.id);
      if (statusEntry == null) {
        return null;
      }

      const node: CommitTreeNode = {
        model,
        status: statusEntry,
        children: [],
        ancestors,
      };

      // TODO: Figure out why not all of these show up
      for (const childEntry of childrenByParentId.get(model.id) ?? []) {
        const childModel = childEntry.next ?? childEntry.prev;
        if (childModel == null) continue;
        const c = next(childModel, [...ancestors, node]);
        if (c != null) node.children.push(c);
      }

      return node;
    };

    return next(workspace, []);
  }, [workspace, internalEntries]);

  const treeNode: CheckboxTreeNode<CommitTreeNode> | null = useMemo(() => {
    const toTreeNode = (n: CommitTreeNode): CheckboxTreeNode<CommitTreeNode> => ({
      key: n.status.relaPath + n.status.status + n.status.staged,
      data: n,
      children: n.children.map(toTreeNode),
    });
    return tree == null ? null : toTreeNode(tree);
  }, [tree]);

  // Compute checked status for every node in one bottom-up pass — the naive
  // implementation rescanned the whole subtree per rendered row (quadratic).
  const checkedStatusByNode = useMemo(() => {
    const map = new Map<CommitTreeNode, CheckboxProps["checked"]>();
    if (tree == null) return map;
    const compute = (n: CommitTreeNode): { visited: number; checked: number; current: number } => {
      let visited = 0;
      let checked = 0;
      let current = 0;
      for (const child of n.children) {
        const r = compute(child);
        visited += r.visited;
        checked += r.checked;
        current += r.current;
      }
      visited += 1;
      if (n.status.status === "current") current += 1;
      else if (n.status.staged) checked += 1;
      map.set(n, visited === checked + current ? true : checked === 0 ? false : "indeterminate");
      return { visited, checked, current };
    };
    compute(tree);
    return map;
  }, [tree]);

  const stagePaths = useCallback(
    (relaPaths: string[], staged: boolean) => {
      setOptimisticStaged(relaPaths, staged);
      const rollback = () => setOptimisticStaged(relaPaths, null);
      if (staged) add.mutate({ relaPaths }, { onError: rollback });
      else unstage.mutate({ relaPaths }, { onError: rollback });
    },
    [add.mutate, unstage.mutate, setOptimisticStaged],
  );

  const checkNode = useCallback(
    (treeNode: CommitTreeNode) => {
      const checked = checkedStatusByNode.get(treeNode) ?? false;
      const newChecked = checked === "indeterminate" ? true : !checked;
      const toAdd: string[] = [];
      const toUnstage: string[] = [];
      collectStageablePaths(treeNode, newChecked, toAdd, toUnstage);
      if (toAdd.length > 0) stagePaths(toAdd, true);
      if (toUnstage.length > 0) stagePaths(toUnstage, false);
      // TODO: Also ensure parents are added properly
    },
    [checkedStatusByNode, stagePaths],
  );

  const checkEntry = useCallback(
    (entry: GitStatusEntry) => {
      stagePaths([entry.relaPath], !entry.staged);
    },
    [stagePaths],
  );

  const handleSelectChild = useCallback(
    (entry: GitStatusEntry) => {
      if (entry === selectedEntry) {
        setSelectedEntry(null);
      } else {
        setSelectedEntry(entry);
      }
    },
    [selectedEntry],
  );

  const handleDiscardChanges = useCallback(
    async (entry: GitStatusEntry) => {
      const confirmed = await showConfirm({
        id: "git-restore-commit-entry",
        title: t("git.discardChanges"),
        description: t("git.discardChangesDescription"),
        confirmText: t("git.discard"),
        color: "danger",
      });
      if (!confirmed) return;

      await restore.mutateAsync({ relaPaths: [entry.relaPath] });
      await sync({ force: true });
      setSelectedEntry(null);
    },
    [restore, t],
  );

  if (tree == null || treeNode == null) {
    return null;
  }

  if (!hasAnythingToAdd) {
    return (
      <div className="h-full px-6 pb-4">
        <EmptyStateText>{t("git.noChangesSinceLastCommit")}</EmptyStateText>
      </div>
    );
  }

  return (
    <div className="h-full px-2 pb-4">
      <SplitLayout
        storageKey="commit-horizontal"
        layout="horizontal"
        defaultRatio={0.6}
        firstSlot={({ style }) => (
          <div style={style} className="h-full px-4 flex flex-col gap-3">
            <CommercialUseBanner source="git-commit" title={t("git.usingGitForWork")} />
            <SplitLayout
              className="min-h-0 flex-1"
              storageKey="commit-vertical"
              layout="vertical"
              defaultRatio={0.35}
              firstSlot={({ style: innerStyle }) => (
                <div
                  style={innerStyle}
                  className="h-full overflow-y-auto pb-3 pr-0.5 transform-cpu"
                >
                  <CheckboxTree
                    node={treeNode}
                    checked={(n) => checkedStatusByNode.get(n.data) ?? false}
                    onCheck={(n) => checkNode(n.data)}
                    checkboxTitle={(n) =>
                      (checkedStatusByNode.get(n.data) ?? false)
                        ? t("git.unstageChange")
                        : t("git.stageChange")
                    }
                    isRelevant={(n) => n.data.status.status !== "current"}
                    canSelectRow={(n) => n.data.status.status !== "current"}
                    onSelectRow={(n) => handleSelectChild(n.data.status)}
                    isRowSelected={(n) => selectedEntry?.relaPath === n.data.status.relaPath}
                    renderRow={(n) => <CommitTreeRow node={n.data} />}
                  />
                  {externalEntries.find((e) => e.status !== "current") && (
                    <>
                      <Separator className="mt-3 mb-1">{t("git.otherFiles")}</Separator>
                      {externalEntries.map((entry) => (
                        <ExternalTreeNode
                          key={entry.relaPath + entry.status}
                          entry={entry}
                          relaDir={status.data?.relaDir ?? ""}
                          onCheck={checkEntry}
                        />
                      ))}
                    </>
                  )}
                </div>
              )}
              secondSlot={({ style: innerStyle }) => (
                <div style={innerStyle} className="grid grid-rows-[minmax(0,1fr)_auto] gap-3 pb-2">
                  <Input
                    className="text-base! font-sans rounded-md"
                    placeholder={t("git.commitMessagePlaceholder")}
                    onChange={setMessage}
                    stateKey={null}
                    label={t("git.commitMessage")}
                    fullHeight
                    multiLine
                    hideLabel
                  />
                  {commitError && <Banner color="danger">{commitError}</Banner>}
                  <HStack alignItems="center" space={2}>
                    <InlineCode>{status.data?.headRefShorthand}</InlineCode>
                    <HStack space={2} className="ml-auto">
                      <Button
                        color="secondary"
                        size="sm"
                        onClick={handleCreateCommit}
                        disabled={!hasAddedAnything || message.trim().length === 0}
                        isLoading={isPushing}
                      >
                        {t("git.commit")}
                      </Button>
                      <Button
                        color="primary"
                        size="sm"
                        disabled={!hasAddedAnything || message.trim().length === 0}
                        onClick={handleCreateCommitAndPush}
                        isLoading={isPushing}
                      >
                        {t("git.commitAndPush")}
                      </Button>
                    </HStack>
                  </HStack>
                </div>
              )}
            />
          </div>
        )}
        secondSlot={({ style }) => (
          <div style={style} className="h-full px-4 border-l border-l-border-subtle">
            {selectedEntry ? (
              <DiffPanel entry={selectedEntry} onDiscardChanges={handleDiscardChanges} />
            ) : (
              <EmptyStateText>{t("git.selectChangeToViewDiff")}</EmptyStateText>
            )}
          </div>
        )}
      />
    </div>
  );
}

function CommitTreeRow({ node }: { node: CommitTreeNode }) {
  return (
    <>
      {node.model.model !== "http_request" &&
      node.model.model !== "grpc_request" &&
      node.model.model !== "websocket_request" ? (
        <Icon
          color="secondary"
          icon={
            node.model.model === "folder"
              ? "folder"
              : node.model.model === "environment"
                ? "variable"
                : "house"
          }
        />
      ) : (
        <span aria-hidden className="w-4" />
      )}
      <div className="truncate flex-1">{resolvedModelName(node.model)}</div>
      {node.status.status !== "current" && (
        <Chip color={statusColor(node.status.status)}>{node.status.status}</Chip>
      )}
    </>
  );
}

function ExternalTreeNode({
  entry,
  relaDir,
  onCheck,
}: {
  entry: GitStatusEntry;
  relaDir: string;
  onCheck: (entry: GitStatusEntry) => void;
}) {
  if (entry.status === "current") {
    return null;
  }

  // Show paths relative to the sync directory when inside it
  const displayPath = entry.relaPath.startsWith(`${relaDir}/`)
    ? entry.relaPath.slice(relaDir.length + 1)
    : entry.relaPath;

  return (
    <Checkbox
      fullWidth
      className="h-xs w-full hover:bg-surface-highlight rounded-sm px-1 group"
      checked={entry.staged}
      onChange={() => onCheck(entry)}
      title={
        <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] gap-1 w-full items-center">
          <Icon color="secondary" icon="file_code" />
          <div className="truncate">{displayPath}</div>
          <Chip className="ml-auto" color={statusColor(entry.status)}>
            {entry.status}
          </Chip>
        </div>
      }
    />
  );
}

function collectStageablePaths(
  node: CommitTreeNode,
  checked: boolean,
  toAdd: string[],
  toUnstage: string[],
) {
  for (const child of node.children) {
    collectStageablePaths(child, checked, toAdd, toUnstage);
  }

  if (node.status.status === "current") {
    // Nothing required
  } else if (checked && !node.status.staged) {
    toAdd.push(node.status.relaPath);
  } else if (!checked && node.status.staged) {
    toUnstage.push(node.status.relaPath);
  }
}

function DiffPanel({
  entry,
  onDiscardChanges,
}: {
  entry: GitStatusEntry;
  onDiscardChanges: (entry: GitStatusEntry) => void | Promise<void>;
}) {
  const { t } = useTranslation();
  const prevYaml = modelToYaml(entry.prev);
  const nextYaml = modelToYaml(entry.next);

  return (
    <div className="h-full flex flex-col">
      <div className="text-text-subtle mb-2 px-1 grid items-center gap-2 grid-cols-[minmax(0,1fr)_auto]">
        <div className="min-w-0 truncate">
          {resolvedModelName(entry.next ?? entry.prev)} ({entry.status})
        </div>
        <Button
          className="ml-auto"
          color="warning"
          size="2xs"
          variant="border"
          onClick={() => onDiscardChanges(entry)}
        >
          {t("git.discardChanges")}
        </Button>
      </div>
      <DiffViewer original={prevYaml ?? ""} modified={nextYaml ?? ""} className="flex-1 min-h-0" />
    </div>
  );
}

function statusColor(status: GitStatus): ComponentProps<typeof Chip>["color"] {
  switch (status) {
    case "modified":
      return "info";
    case "untracked":
      return "success";
    case "removed":
      return "danger";
    case "conflict":
      return "warning";
    case "current":
    case "renamed":
    case "type_change":
      return "default";
  }
}
