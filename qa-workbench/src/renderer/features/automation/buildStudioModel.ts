import {
  collectionMembers,
  type CaseDefinition,
  type Collection,
  type CollectionMember,
  type PluginDescriptor,
} from "@qa/automation-contracts";
import { z } from "zod";
import type { SavedCollection } from "../../../domain/automation/collections";
import { editorDraftSchema } from "./collectionDrafts";

export type BuildChain = PluginDescriptor["chains"][number];
export type BuildTarget = Record<string, unknown>;
export const sameCreatorTarget = (a: BuildTarget, b: BuildTarget) =>
  [
    "launchMode",
    "dashboardPath",
    "version",
    "creatorPath",
    "projectPath",
  ].every((key) => a[key] === b[key]);
export const isBuildStudio = (pluginId: string, chainId: string) =>
  chainId === "build" && ["creator-build", "pink-build"].includes(pluginId);
export const newTestChains = (plugin: PluginDescriptor) =>
  plugin.chains.filter(
    (chain) => !(plugin.id === "creator-build" && chain.id === "connect"),
  );
export const roundKey = (pluginId: string, chainId: string) =>
  "build-round:" + pluginId + ":" + chainId;
const originSchema = z.object({
  label: z.string(),
  parameters: z.record(z.string(), z.unknown()),
});
export const buildDraftSchema = editorDraftSchema.extend({
  origins: z.record(z.string(), originSchema).optional(),
  excluded: z.array(z.string()).optional(),
});
export type BuildDraft = z.infer<typeof buildDraftSchema>;
export type BuildOrigins = NonNullable<BuildDraft["origins"]>;
export type BuildUnit = {
  id: string;
  title: string;
  members: CollectionMember[];
  scopeId?: string;
};
export const scopeOf = (d: CaseDefinition | undefined) =>
  d?.groupScopes?.length === 1 ? d.groupScopes[0].id : undefined;

export function studioUnits(
  collection: Collection,
  definitions: CaseDefinition[],
): BuildUnit[] {
  if (collection.groups)
    return collection.groups.map((g) => ({
      id: g.groupId,
      title: g.title,
      scopeId: g.scopeId,
      members: g.members,
    }));
  if (!collection.cases.length) return [];
  if (collection.pluginId === "pink-build")
    return [{ id: "fields", title: "本轮字段", members: collection.cases }];
  return collection.cases.map((m) => {
    const d = definitions.find((d) => d.id === m.caseId);
    return {
      id: m.instanceId,
      title: d?.title ?? m.caseId,
      scopeId: scopeOf(d),
      members: [m],
    };
  });
}
export function asGroups(
  collection: Collection,
  definitions: CaseDefinition[],
): NonNullable<Collection["groups"]> {
  return (
    collection.groups ??
    studioUnits(collection, definitions).map((u) => ({
      groupId: u.id,
      title: u.title,
      ...(u.scopeId && { scopeId: u.scopeId }),
      members: u.members,
    }))
  );
}
export function selectedCollection(draft: BuildDraft) {
  const c = draft.collection,
    excluded = new Set(draft.excluded);
  if (c.groups)
    return { ...c, groups: c.groups.filter((g) => !excluded.has(g.groupId)) };
  return {
    ...c,
    cases:
      c.pluginId === "pink-build" && excluded.has("fields")
        ? []
        : c.cases.filter((m) => !excluded.has(m.instanceId)),
  };
}
export function collectionOrigins(
  collection: Collection,
  label: string,
): BuildOrigins {
  return Object.fromEntries(
    collectionMembers(collection).map((m) => [
      m.instanceId,
      { label, parameters: m.parameters },
    ]),
  );
}
export function freshMaterialTarget(target: BuildTarget) {
  const result = { ...target };
  delete result.replaceAgcServiceConfig;
  return result;
}
export function loadBuildSelection(
  draft: BuildDraft,
  saved: SavedCollection,
  append: boolean,
  dynamic: boolean,
  currentDefinitions: CaseDefinition[],
): BuildDraft {
  const incoming = structuredClone(saved.collection),
    base = draft.collection;
  if (incoming.chainId !== base.chainId || incoming.pluginId !== base.pluginId)
    throw new Error("请选择当前链路的集合");
  if (append && incoming.revision !== base.revision)
    throw new Error("集合来源修订不同，请先在集合编辑中核对");
  const existing = append ? collectionMembers(base) : [];
  const used = collectionMembers(incoming);
  const definitions = dynamic
    ? append
      ? [...(draft.definitions ?? [])]
      : []
    : currentDefinitions;
  if (dynamic) {
    for (const m of used) {
      if (
        !saved.definitions.some(
          (d) => d.id === m.caseId && d.revision === m.caseRevision,
        )
      )
        throw new Error("保存版缺少选中成员的定义快照，请核对集合");
    }
    for (const definition of saved.definitions) {
      const at = definitions.findIndex((d) => d.id === definition.id);
      if (at < 0) {
        definitions.push(definition);
        continue;
      }
      if (definitions[at].revision === definition.revision) continue;
      if (!used.some((m) => m.caseId === definition.id)) continue;
      if (existing.some((m) => m.caseId === definition.id))
        throw new Error("同一用例的修订不同，无法追加。可另起一轮使用保存版。");
      definitions[at] = definition;
    }
  }
  const origins = append ? { ...draft.origins } : {};
  let collection = incoming;
  if (append && (existing.length || base.groups?.length)) {
    const groups = asGroups(base, currentDefinitions),
      added = asGroups(
        incoming,
        dynamic ? saved.definitions : currentDefinitions,
      );
    const groupIds = new Set(groups.map((g) => g.groupId)),
      memberIds = new Set(existing.map((m) => m.instanceId));
    for (const group of added) {
      if (groupIds.has(group.groupId)) group.groupId = crypto.randomUUID();
      groupIds.add(group.groupId);
      group.members = group.members.map((m) => {
        const member = memberIds.has(m.instanceId)
          ? { ...m, instanceId: crypto.randomUUID() }
          : m;
        memberIds.add(member.instanceId);
        return member;
      });
      Object.assign(
        origins,
        collectionOrigins(
          { ...incoming, cases: [], groups: [group] },
          saved.collection.title,
        ),
      );
    }
    collection = { ...base, cases: [], groups: [...groups, ...added] };
  } else
    Object.assign(
      origins,
      collectionOrigins(collection, saved.collection.title),
    );
  return {
    ...draft,
    collection,
    origins,
    excluded: append ? draft.excluded : [],
    ...(dynamic && { definitions }),
  };
}
