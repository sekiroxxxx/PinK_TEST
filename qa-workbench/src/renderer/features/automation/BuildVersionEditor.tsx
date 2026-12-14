import { useId } from "react";
import type { CaseTargets, PrepareCasesResult } from "@qa/automation-contracts";
import { collectionMembers } from "@qa/automation-contracts";
import {
  targetFingerprint,
  updateCaseTargets,
  type TargetCaseDraft,
} from "../../../domain/automation/targetDrafts";
import {
  asGroups,
  freshMaterialTarget,
  sameCreatorTarget,
  type BuildDraft,
  type BuildTarget,
} from "./buildStudioModel";
import {
  buildVersionRows,
  versionLabel,
  versionProject,
  versionTitle,
  versionWindowStatus,
} from "./BuildVersionTargets";
import "./buildVersionTargets.css";

export function versionEditorDraft(
  draft: BuildDraft,
  row: { id: string; target: BuildTarget },
): BuildDraft {
  const groups =
    draft.collection.groups?.filter((group) => group.targetItemId === row.id) ??
    [];
  const groupIds = new Set(groups.map((group) => group.groupId));
  const members = new Set(
    groups.flatMap((group) => group.members.map((member) => member.instanceId)),
  );
  return {
    target: row.target,
    definitions:
      draft.targetDrafts?.find((bucket) => bucket.targetItemId === row.id)
        ?.definitions ?? [],
    collection: { ...draft.collection, cases: [], groups },
    excluded: draft.excluded?.filter((id) => groupIds.has(id)),
    origins: Object.fromEntries(
      Object.entries(draft.origins ?? {}).filter(([id]) => members.has(id)),
    ),
  };
}

export function applyVersionEdits(
  draft: BuildDraft,
  descriptor: CaseTargets,
  id: string,
  edited: BuildDraft,
): BuildDraft {
  const rows = buildVersionRows(draft.target, descriptor);
  const original = rows.find((row) => row.id === id);
  if (!original) return draft;
  const previousGroups = draft.collection.groups ?? [];
  const previousItemGroups = previousGroups.filter(
    (group) => group.targetItemId === id,
  );
  const slotGroups = asGroups(edited.collection, edited.definitions ?? []).map(
    (group) => ({
      ...group,
      targetItemId: id,
    }),
  );
  const previousIds = new Set(previousItemGroups.map((group) => group.groupId));
  const previousMembers = new Set(
    previousItemGroups.flatMap((group) =>
      group.members.map((member) => member.instanceId),
    ),
  );
  const next = {
    ...draft,
    collection: {
      ...draft.collection,
      revision: edited.collection.revision,
      cases: [],
      groups: rows.flatMap((row) =>
        row.id === id
          ? slotGroups
          : previousGroups.filter((group) => group.targetItemId === row.id),
      ),
    },
    excluded: [
      ...(draft.excluded ?? []).filter((groupId) => !previousIds.has(groupId)),
      ...(edited.excluded ?? []),
    ],
    origins: {
      ...Object.fromEntries(
        Object.entries(draft.origins ?? {}).filter(
          ([memberId]) => !previousMembers.has(memberId),
        ),
      ),
      ...edited.origins,
    },
  };
  const nextTarget = { ...edited.target, [descriptor.itemIdKey]: id };
  return targetFingerprint(original.target) === targetFingerprint(nextTarget)
    ? next
    : updateCaseTargets(
        next,
        descriptor,
        rows.map((row) => (row.id === id ? nextTarget : row.target)),
      );
}

export function addBuildVersions(
  draft: BuildDraft,
  descriptor: CaseTargets,
  targets: BuildTarget[],
): BuildDraft {
  const rows = buildVersionRows(draft.target, descriptor).map(
    (row) => row.target,
  );
  const groups = [...(draft.collection.groups ?? [])];
  const buckets = [...(draft.targetDrafts ?? [])];
  let promoted: BuildTarget | undefined;
  if (!rows.length) {
    const members = collectionMembers(draft.collection);
    const matches = targets.some((target) =>
      ["launchMode", "dashboardPath", "creatorPath", "version"].every(
        (key) => draft.target[key] === target[key],
      ),
    );
    if (matches || members.length || draft.definitions?.length) {
      const id = crypto.randomUUID();
      promoted = {
        ...draft.target,
        platformIds: [],
        [descriptor.itemIdKey]: id,
      };
      rows.push(promoted);
      groups.splice(
        0,
        groups.length,
        ...asGroups(draft.collection, draft.definitions ?? []).map((group) => ({
          ...group,
          targetItemId: id,
        })),
      );
      if (draft.definitions?.length)
        buckets.push({ targetItemId: id, definitions: draft.definitions });
    }
  }
  for (const target of targets) {
    // Selection from an installation list adds a blank project for each version.
    // An existing matching installation remains in the same row.
    if (
      promoted &&
      ["launchMode", "dashboardPath", "creatorPath", "version"].every(
        (key) => promoted?.[key] === target[key],
      )
    )
      continue;
    if (rows.some((row) => sameCreatorTarget(row, target))) continue;
    rows.push({
      ...target,
      platformIds: [],
      [descriptor.itemIdKey]: crypto.randomUUID(),
    });
  }
  const seed = {
    ...draft,
    definitions: [],
    collection: { ...draft.collection, cases: [], groups },
    target: { [descriptor.itemsKey]: rows },
    caseTargets: descriptor,
    targetDrafts: buckets,
  };
  return updateCaseTargets(seed, descriptor, rows);
}

export function versionPreparation(
  bucket: TargetCaseDraft | undefined,
): PrepareCasesResult | undefined {
  const attempt = bucket?.attempt;
  if (!bucket || !attempt?.status) return undefined;
  return {
    requestId: attempt.requestId,
    targetItemId: bucket.targetItemId,
    status: attempt.status,
    definitions: bucket.replacement ?? bucket.definitions,
    actualTarget: attempt.actualTarget,
    diagnostics: attempt.diagnostics ?? [],
    dispatchHold: attempt.dispatchHold,
  };
}

export function versionPreparationLabel(
  row: { id: string; target: BuildTarget },
  bucket: TargetCaseDraft | undefined,
  acquiring: boolean,
  pluginId: string,
) {
  if (acquiring) return "正在获取用例";
  if (bucket?.replacement) return "待确认新目录";
  if (bucket?.attempt?.dispatchHold) return "Creator 窗口状态待确认";
  if (bucket?.attempt?.status === "failed") return "获取受阻";
  if (bucket?.preparedFingerprint === targetFingerprint(row.target, pluginId)) {
    return bucket?.attempt?.status === "partial"
      ? "部分用例可用"
      : "用例已就绪";
  }
  if (bucket?.definitions.length) return "有旧目录，需重新获取";
  return "待获取用例";
}

export function BuildVersionEditorRail({
  rows,
  drafts = [],
  selected,
  acquiring = {},
  pluginId,
  projectLabel,
  readOnly = false,
  minimumRows = 1,
  folded,
  toggleFold,
  choose,
  add,
  move,
  remove,
}: {
  rows: ReturnType<typeof buildVersionRows>;
  drafts?: TargetCaseDraft[];
  selected: string;
  acquiring?: Readonly<Record<string, string>>;
  pluginId: string;
  projectLabel?: (row: ReturnType<typeof buildVersionRows>[number]) => string;
  readOnly?: boolean;
  minimumRows?: number;
  folded: boolean;
  toggleFold: () => void;
  choose: (id: string) => void;
  add: () => void;
  move: (position: number, direction: number) => void;
  remove: (id: string) => void;
}) {
  const contentId = useId();
  const position = rows.findIndex((row) => row.id === selected);
  const current = rows[position];
  const byId = new Map(drafts.map((bucket) => [bucket.targetItemId, bucket]));
  const attention = rows.filter(({ id }) => {
    const attempt = byId.get(id)?.attempt;
    return (
      attempt?.status === "failed" ||
      !!attempt?.dispatchHold ||
      !!byId.get(id)?.replacement
    );
  }).length;

  function labels(row: (typeof rows)[number]) {
    const bucket = byId.get(row.id);
    return {
      project:
        projectLabel?.(row) ??
        (versionProject(row.target).split(/[/\\]/).filter(Boolean).at(-1) ||
          "工程待选择"),
      status: versionPreparationLabel(
        row,
        bucket,
        !!acquiring[row.id],
        pluginId,
      ),
    };
  }

  const currentLabels = current ? labels(current) : undefined;
  return (
    <section className="build-version-list" aria-label="本轮构建版本">
      <div className="build-version-disclosure">
        <button
          type="button"
          className="studio-rail-disclosure"
          aria-expanded={!folded}
          aria-controls={contentId}
          onClick={toggleFold}
        >
          <span aria-hidden="true">{folded ? "›" : "⌄"}</span>
          <strong>本轮版本</strong>
          <small>{rows.length} 项</small>
        </button>
        {!folded && !readOnly && (
          <button type="button" className="text-button" onClick={add}>
            添加版本
          </button>
        )}
      </div>
      {folded && current && currentLabels && (
        <div className="build-version-folded-summary">
          <strong title={versionProject(current.target)}>
            {versionTitle(current.target)} · {currentLabels.project}
          </strong>
          {currentLabels.status && <small>{currentLabels.status}</small>}
          {attention > 0 && <small>{attention} 个版本需处理</small>}
        </div>
      )}
      <div id={contentId} hidden={folded}>
        <ol>
          {rows.map((row, index) => {
            const bucket = byId.get(row.id);
            const window = versionWindowStatus(bucket?.attempt?.actualTarget);
            const { status, project } = labels(row);
            return (
              <li key={row.id}>
                <button
                  type="button"
                  aria-pressed={row.id === selected}
                  onClick={() => choose(row.id)}
                >
                  <strong>{versionLabel(row, index)}</strong>
                  {status && <small>{status}</small>}
                  {window && <small>{window}</small>}
                  <small title={versionProject(row.target)}>{project}</small>
                </button>
              </li>
            );
          })}
        </ol>
        {position >= 0 && !readOnly && (
          <div className="build-version-actions">
            <button
              type="button"
              disabled={position === 0}
              onClick={() => move(position, -1)}
            >
              前移
            </button>
            <button
              type="button"
              disabled={position === rows.length - 1}
              onClick={() => move(position, 1)}
            >
              后移
            </button>
            <button
              type="button"
              disabled={rows.length <= minimumRows || !!acquiring[selected]}
              onClick={() => remove(selected)}
            >
              移出此版本
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

export function freshVersionTarget(
  target: BuildTarget,
  inheritProject: boolean,
) {
  const result = freshMaterialTarget(target);
  if (!inheritProject) {
    delete result.projectPath;
    delete result.creationReceiptId;
    delete result.agcServiceConfigPath;
  }
  return result;
}
