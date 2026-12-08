import {
  collectionMembers,
  type CaseDefinition,
  type Collection,
  type PluginDescriptor,
} from "@qa/automation-contracts";

export function requestCollectionPreview(
  chain: PluginDescriptor["chains"][number],
  collection: Collection,
  target: Record<string, unknown>,
  definitions: CaseDefinition[],
) {
  const members = collectionMembers(collection);
  return window.qa.previewTask(collection.pluginId, {
    requestId: crypto.randomUUID(),
    chainId: chain.id,
    title: collection.title,
    target,
    collection,
    ...(chain.supportsPrepareCases && {
      definitions: definitions.filter((definition) =>
        members.some(
          (member) =>
            member.caseId === definition.id &&
            member.caseRevision === definition.revision,
        ),
      ),
    }),
  });
}
