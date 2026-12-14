import type { CaseTargets, PrepareCasesResult } from "@qa/automation-contracts";
import {
  beginTargetPreparation,
  receiveTargetPreparation,
  type TargetCaseDraft,
} from "../../../domain/automation/targetDrafts";
import { readStoredDraft, writeStoredDraft } from "../../draftStore";
import { buildDraftSchema, type BuildDraft } from "./buildStudioModel";
import { buildVersionRows } from "./BuildVersionTargets";
import { message } from "./presentation";

// A preparation can finish while its draft is open in a different workspace or offscreen.
const activePreparations = new Set<string>();

export function pendingVersionPreparations(drafts: TargetCaseDraft[]) {
  return Object.fromEntries(
    drafts.flatMap(({ targetItemId, attempt }) =>
      attempt && !attempt.status && activePreparations.has(attempt.requestId)
        ? [[targetItemId, attempt.requestId]]
        : [],
    ),
  );
}

export async function prepareBuildVersion(
  storage: string,
  visibleDraft: BuildDraft,
  descriptor: CaseTargets,
  targetItemId: string,
) {
  const draft = buildDraftSchema.parse(
    readStoredDraft(storage) ?? visibleDraft,
  );
  if (draft.collection.id !== visibleDraft.collection.id) return;
  if (pendingVersionPreparations(draft.targetDrafts ?? [])[targetItemId])
    return;
  const row = buildVersionRows(draft.target, descriptor).find(
    (row) => row.id === targetItemId,
  );
  if (!row) return;

  const { id: roundId, pluginId, chainId } = draft.collection;
  const requestId = crypto.randomUUID();
  const started = beginTargetPreparation(
    draft,
    descriptor,
    targetItemId,
    requestId,
  );
  activePreparations.add(requestId);
  const error = writeStoredDraft(storage, started);
  if (error) {
    activePreparations.delete(requestId);
    throw new Error(error);
  }

  const target = { ...row.target };
  delete target[descriptor.itemIdKey];
  let result: PrepareCasesResult;
  try {
    result = await window.qa.prepareCases(pluginId, {
      chainId,
      targetItemId,
      requestId,
      target,
    });
    if (result.targetItemId !== targetItemId || result.requestId !== requestId)
      throw new Error("用例回报与本次版本请求不一致");
  } catch (error) {
    result = {
      targetItemId,
      requestId,
      status: "failed",
      definitions: [],
      diagnostics: [{ status: "unknown", reason: message(error) }],
    };
  } finally {
    activePreparations.delete(requestId);
  }

  const latest = buildDraftSchema.safeParse(readStoredDraft(storage)).data;
  if (!latest || latest.collection.id !== roundId) return;
  const updated = receiveTargetPreparation(latest, descriptor, result);
  if (updated !== latest) writeStoredDraft(storage, updated);
}
