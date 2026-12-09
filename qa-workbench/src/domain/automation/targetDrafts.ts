import { z } from "zod";
import {
  caseSchema,
  caseTargetIds,
  prepareCasesResultSchema,
  type CaseDefinition,
  type CaseTargets,
  type Collection,
  type PrepareCasesResult,
} from "@qa/automation-contracts";

const attemptSchema = z.object({
  requestId: z.string().min(1),
  fingerprint: z.string(),
  status: z.enum(["ready", "partial", "failed"]).optional(),
  actualTarget: z.record(z.string(), z.unknown()).optional(),
  diagnostics: prepareCasesResultSchema.shape.diagnostics.optional(),
  dispatchHold: prepareCasesResultSchema.shape.dispatchHold,
});
export const targetCaseDraftSchema = z.object({
  targetItemId: z.string().min(1),
  definitions: z.array(caseSchema),
  preparedFingerprint: z.string().optional(),
  attempt: attemptSchema.optional(),
  replacement: z.array(caseSchema).optional(),
});
export type TargetCaseDraft = z.infer<typeof targetCaseDraftSchema>;
type Target = Record<string, unknown>;
type TargetDraftState = {
  target: Target;
  collection: Collection;
  caseTargets?: CaseTargets;
  targetDrafts?: TargetCaseDraft[];
};

export function caseTargetRows(
  target: Target,
  descriptor: CaseTargets,
): Target[] {
  caseTargetIds(target, descriptor);
  return target[descriptor.itemsKey] as Target[];
}
export function targetFingerprint(target: Target, pluginId?: string): string {
  // These are run inputs. Neither is used by the Creator catalog reader.
  if (pluginId === "creator-build") {
    const { agcServiceConfigPath, replaceAgcServiceConfig, ...catalogTarget } =
      target;
    target = catalogTarget;
  }
  return JSON.stringify(target, (_key, value) => {
    if (value === null || typeof value !== "object" || Array.isArray(value))
      return value;
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, value[key]]),
    );
  });
}
function replaceBucket<T extends TargetDraftState>(
  draft: T,
  bucket: TargetCaseDraft,
): T {
  const entries = draft.targetDrafts ?? [];
  return {
    ...draft,
    targetDrafts: entries.some((d) => d.targetItemId === bucket.targetItemId)
      ? entries.map((d) =>
          d.targetItemId === bucket.targetItemId ? bucket : d,
        )
      : [...entries, bucket],
  };
}
function currentTarget(
  draft: TargetDraftState,
  descriptor: CaseTargets,
  id: string,
) {
  const rows = draft.target[descriptor.itemsKey];
  return Array.isArray(rows)
    ? (rows.find((row) => row?.[descriptor.itemIdKey] === id) as
        Target | undefined)
    : undefined;
}
/** A material edit ends the lifetime of any request for the old row, even if the edit is later undone. */
export function updateCaseTargets<T extends TargetDraftState>(
  draft: T,
  descriptor: CaseTargets,
  rows: Target[],
): T {
  const target = { ...draft.target, [descriptor.itemsKey]: rows };
  const ids = rows.length ? caseTargetIds(target, descriptor) : [];
  const nextRows = new Map(rows.map((row, i) => [ids[i], row]));
  const targetDrafts = (draft.targetDrafts ?? [])
    .filter((bucket) => nextRows.has(bucket.targetItemId))
    .map((bucket) => {
      const previous = currentTarget(draft, descriptor, bucket.targetItemId);
      const row = nextRows.get(bucket.targetItemId)!;
      if (
        previous &&
        targetFingerprint(previous, draft.collection.pluginId) ===
          targetFingerprint(row, draft.collection.pluginId)
      )
        return bucket;
      return {
        targetItemId: bucket.targetItemId,
        definitions: bucket.definitions,
      };
    });
  const groups = draft.collection.groups?.filter(
    (g) => !g.targetItemId || nextRows.has(g.targetItemId),
  );
  return {
    ...draft,
    target,
    caseTargets: descriptor,
    targetDrafts,
    collection: { ...draft.collection, groups },
  };
}
/** All transitions consume the latest draft (use setDraft(previous => ...)). */
export function beginTargetPreparation<T extends TargetDraftState>(
  draft: T,
  descriptor: CaseTargets,
  targetItemId: string,
  requestId: string,
): T {
  const target = currentTarget(draft, descriptor, targetItemId);
  if (!target) throw new Error("找不到待准备的目标项");
  const bucket = draft.targetDrafts?.find(
    (d) => d.targetItemId === targetItemId,
  );
  return replaceBucket(draft, {
    ...bucket,
    targetItemId,
    definitions: bucket?.definitions ?? [],
    replacement: undefined,
    attempt: {
      requestId,
      fingerprint: targetFingerprint(target, draft.collection.pluginId),
    },
  });
}
const releasedWindowSchema = z.object({
  targetItemId: z.string(),
  requestId: z.string(),
  state: z.literal("closed"),
  pid: z.number().int().positive().optional(),
  processState: z.string().optional(),
});
function applyReleasedWindow<T extends TargetDraftState>(
  draft: T,
  descriptor: CaseTargets,
  result: PrepareCasesResult,
): T {
  if (draft.collection.pluginId !== "creator-build") return draft;
  const parsed = releasedWindowSchema.safeParse(
    result.actualTarget?.releasedTarget,
  );
  if (!parsed.success) return draft;
  const { targetItemId, requestId, ...observed } = parsed.data;
  const bucket = draft.targetDrafts?.find(
    (d) => d.targetItemId === targetItemId,
  );
  const target = currentTarget(draft, descriptor, targetItemId);
  if (
    !bucket?.attempt ||
    !target ||
    bucket.attempt.requestId !== requestId ||
    bucket.attempt.fingerprint !==
      targetFingerprint(target, draft.collection.pluginId)
  )
    return draft;
  return replaceBucket(draft, {
    ...bucket,
    attempt: {
      ...bucket.attempt,
      actualTarget: { ...bucket.attempt.actualTarget, ...observed },
    },
  });
}
export function receiveTargetPreparation<T extends TargetDraftState>(
  draft: T,
  descriptor: CaseTargets,
  result: PrepareCasesResult,
): T {
  if (!result.targetItemId || !result.requestId) return draft;
  draft = applyReleasedWindow(draft, descriptor, result);
  const bucket = draft.targetDrafts?.find(
    (d) => d.targetItemId === result.targetItemId,
  );
  const target = currentTarget(draft, descriptor, result.targetItemId);
  if (
    !bucket?.attempt ||
    !target ||
    bucket.attempt.status ||
    bucket.attempt.requestId !== result.requestId ||
    bucket.attempt.fingerprint !==
      targetFingerprint(target, draft.collection.pluginId)
  )
    return draft;
  const attempt = {
    ...bucket.attempt,
    status: result.status,
    actualTarget: result.actualTarget,
    diagnostics: result.diagnostics,
    dispatchHold: result.dispatchHold,
  };
  if (result.status === "failed")
    return replaceBucket(draft, { ...bucket, attempt });
  const members =
    draft.collection.groups
      ?.filter((g) => g.targetItemId === bucket.targetItemId)
      .flatMap((g) => g.members) ?? [];
  const compatible = members.every((m) =>
    result.definitions.some(
      (d) => d.id === m.caseId && d.revision === m.caseRevision,
    ),
  );
  return replaceBucket(
    draft,
    compatible
      ? {
          ...bucket,
          attempt,
          definitions: result.definitions,
          preparedFingerprint: attempt.fingerprint,
          replacement: undefined,
        }
      : { ...bucket, attempt, replacement: result.definitions },
  );
}
/** Explicitly accept a changed catalog and clear the selections for that target only. */
export function adoptTargetPreparation<T extends TargetDraftState>(
  draft: T,
  descriptor: CaseTargets,
  targetItemId: string,
): T {
  const bucket = draft.targetDrafts?.find(
    (d) => d.targetItemId === targetItemId,
  );
  const target = currentTarget(draft, descriptor, targetItemId);
  if (
    !bucket?.replacement ||
    !bucket.attempt ||
    !target ||
    bucket.attempt.fingerprint !==
      targetFingerprint(target, draft.collection.pluginId)
  )
    return draft;
  const next = replaceBucket(draft, {
    ...bucket,
    definitions: bucket.replacement,
    preparedFingerprint: bucket.attempt.fingerprint,
    replacement: undefined,
  });
  return {
    ...next,
    collection: {
      ...draft.collection,
      groups: draft.collection.groups?.map((g) =>
        g.targetItemId === targetItemId ? { ...g, members: [] } : g,
      ),
    },
  };
}
/** Preserve cached options in the draft; send only selected revisions to preview. */
export function targetDefinitionsForPreview(
  draft: TargetDraftState,
  descriptor: CaseTargets,
) {
  return caseTargetRows(draft.target, descriptor).map((row) => {
    const targetItemId = row[descriptor.itemIdKey] as string;
    const members =
      draft.collection.groups
        ?.filter((g) => g.targetItemId === targetItemId)
        .flatMap((g) => g.members) ?? [];
    // Include unconfigured rows in the complete request. The executor can explain
    // their blocked plan; the host rejects a startable plan that omitted a row.
    if (!members.length) return { targetItemId, definitions: [] };
    const bucket = draft.targetDrafts?.find(
      (d) => d.targetItemId === targetItemId,
    );
    const fingerprint = targetFingerprint(row, draft.collection.pluginId);
    if (
      !bucket ||
      bucket.preparedFingerprint !== fingerprint ||
      bucket.replacement ||
      (bucket.attempt &&
        bucket.attempt.fingerprint === fingerprint &&
        (!bucket.attempt.status || bucket.attempt.status === "failed"))
    )
      throw new Error("请先取得并确认当前目标的用例：" + targetItemId);
    const definitions: CaseDefinition[] = bucket.definitions.filter((d) =>
      members.some((m) => m.caseId === d.id && m.caseRevision === d.revision),
    );
    if (
      members.some(
        (m) =>
          !definitions.some(
            (d) => d.id === m.caseId && d.revision === m.caseRevision,
          ),
      )
    )
      throw new Error("所选成员与目标项目录修订不一致：" + targetItemId);
    return { targetItemId, definitions };
  });
}
