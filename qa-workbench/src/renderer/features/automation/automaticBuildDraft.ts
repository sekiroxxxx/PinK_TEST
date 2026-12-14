import { z } from "zod";
import { readDraft } from "../../components/useDraft";
import {
  buildDraftSchema,
  defaultCreatorSettings,
  isCreatorBuild,
  legacyRoundKey,
  roundKey,
  type BuildChain,
  type BuildDraft,
  type CreatorSettings,
} from "./buildStudioModel";

import {
  automaticVersionSchema,
  clearAgcApprovals,
  creatorSettingsSchema,
  type AutomaticBuildVersion,
} from "../../../domain/automation/automaticBuild";
export {
  automaticVersions,
  automaticBuildTarget,
  automaticPreviewMatches,
  automaticRetryVersion,
  clearAgcApprovals,
  effectiveAgcMaterial,
  setAgcMaterial,
  updateAutomaticMaterials,
  type AgcMaterial,
  type AutomaticBuildVersion,
  type AutomaticBuildTemplate,
  type AutomaticBuildRetry,
} from "../../../domain/automation/automaticBuild";

const automaticBuildDraft = creatorSettingsSchema.extend({
  id: z.string().min(1),
  dashboardPath: z.string(),
  versionItems: z.array(automaticVersionSchema),
});
const automaticBuildWorkspaceSchema = z.object({
  activeRoundKey: z.string().optional(),
  rounds: z.record(z.string(), automaticBuildDraft),
});
export function dashboardBuildDraft(
  chain: BuildChain,
  rows: AutomaticBuildVersion[],
  settings: CreatorSettings,
  id: string,
): BuildDraft {
  const descriptor = chain.caseTargets!;
  return clearAgcApprovals({
    target: {
      launchMode: "dashboard",
      dashboardPath: rows[0]?.dashboardPath ?? "",
      [descriptor.itemsKey]: rows.map((row) => ({
        ...row,
        [descriptor.itemIdKey]: row.versionItemId,
        platformIds: [],
      })),
    },
    collection: {
      id,
      title: chain.title,
      pluginId: "creator-build",
      chainId: chain.id,
      revision: chain.revision,
      cases: [],
    },
    caseTargets: descriptor,
    creatorSettings: settings,
  });
}

export function readBuildRound(pluginId: string, chain: BuildChain) {
  const raw = readDraft(roundKey(pluginId, chain.id));
  if (raw != null) return buildDraftSchema.safeParse(raw).data;
  return isCreatorBuild(pluginId, chain.id)
    ? migrateCreatorRound(chain)
    : undefined;
}

export function migrateCreatorRound(chain: BuildChain) {
  // New edits use one key. The two previous drafts are kept as migration sources.
  const key = legacyRoundKey("creator-build", chain.id);
  if (chain.caseTargets && chain.supportsAutomaticBuild) {
    const legacy = automaticBuildWorkspaceSchema.safeParse(
      readDraft(key + ":automatic"),
    ).data;
    const active = legacy?.activeRoundKey
      ? legacy.rounds[legacy.activeRoundKey]
      : undefined;
    if (active?.versionItems.length)
      return dashboardBuildDraft(
        chain,
        active.versionItems,
        {
          ...creatorSettingsSchema.parse(active),
          retry: legacy?.activeRoundKey?.startsWith("retry:") || undefined,
        },
        active.id,
      );
  }
  const earlier = buildDraftSchema.safeParse(readDraft(key)).data;
  if (!earlier) return undefined;
  return clearAgcApprovals({
    ...earlier,
    creatorSettings: earlier.creatorSettings ?? defaultCreatorSettings,
  });
}

export function creatorRoundBeforeRetry(
  chain: BuildChain,
  dashboardPath: string,
) {
  if (!chain.caseTargets) return undefined;
  const legacy = automaticBuildWorkspaceSchema.safeParse(
    readDraft(legacyRoundKey("creator-build", chain.id) + ":automatic"),
  ).data;
  const previous = legacy?.rounds[dashboardPath];
  if (!previous?.versionItems.length) return undefined;
  return dashboardBuildDraft(
    chain,
    previous.versionItems,
    creatorSettingsSchema.parse(previous),
    previous.id,
  );
}

export function automaticTemplateLabel(value: string) {
  return value === "hello-world"
    ? "Hello World"
    : value === "gi"
      ? "GI"
      : value;
}
