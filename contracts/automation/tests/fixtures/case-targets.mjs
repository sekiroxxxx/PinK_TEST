// Shared wire sample for host, renderer and executor. Each call returns fresh objects.
export function caseTargetFixture() {
  const caseTargets = { itemsKey: "versionItems", itemIdKey: "versionItemId" };
  const target = {
    versionItems: [
      {
        versionItemId: "A",
        launchMode: "direct",
        version: "2.4.12",
        creatorPath: "/sample/2",
        projectPath: "/sample/A",
      },
      {
        versionItemId: "B",
        launchMode: "dashboard",
        version: "3.8.7",
        creatorPath: "/sample/3",
        dashboardPath: "/sample/Dashboard",
        projectPath: "/sample/B",
      },
    ],
  };
  const prepare = target.versionItems.map(
    ({ versionItemId: targetItemId, ...item }) => {
      const properties =
        targetItemId === "A"
          ? { compress: { type: "boolean" } }
          : { format: { type: "string", enum: ["zip", "plain"] } };
      const definition = {
        id: "package",
        revision: "revision-" + targetItemId,
        title: "示例平台",
        summary: "",
        steps: [],
        parameters: { type: "object", properties },
        defaults: {},
        groupScopes: [{ id: "package", title: "示例平台" }],
        source: {
          kind: "prepared",
          context: {
            creatorVersion: item.version,
            projectPath: item.projectPath,
          },
        },
      };
      const ref = { targetItemId, requestId: "prepare-" + targetItemId };
      return {
        request: { ...ref, chainId: "build", target: item },
        result: {
          ...ref,
          status: "ready",
          actualTarget: {
            actualVersion: item.version,
            projectPath: item.projectPath,
          },
          definitions: [definition],
          diagnostics: [],
        },
      };
    },
  );
  const groups = prepare.map(({ result }) => ({
    groupId: "group-" + result.targetItemId,
    title: "组合 " + result.targetItemId,
    targetItemId: result.targetItemId,
    scopeId: "package",
    members: [
      {
        caseId: "package",
        caseRevision: result.definitions[0].revision,
        instanceId: "member-" + result.targetItemId,
        parameters:
          result.targetItemId === "A" ? { compress: false } : { format: "zip" },
      },
    ],
  }));
  const pluginId = "sample",
    chainId = "build",
    requestId = "preview-request",
    title = "双目标";
  const collection = {
    id: "collection",
    title,
    pluginId,
    chainId,
    revision: "r1",
    cases: [],
    groups,
  };
  const request = {
    requestId,
    title,
    chainId,
    target,
    collection,
    targetDefinitions: prepare.map(
      ({ result: { targetItemId, definitions } }) => ({
        targetItemId,
        definitions,
      }),
    ),
  };
  const expectedItems = groups.map((g) => ({
    id: "result-" + g.targetItemId,
    groupId: g.groupId,
    instanceId: g.members[0].instanceId,
    targetItemId: g.targetItemId,
  }));
  const preview = {
    id: "preview",
    pluginId,
    chainId,
    requestId,
    title,
    canStart: true,
    reason: "",
    selectedCount: 2,
    resolvedCount: 2,
    plannedSubmissions: 2,
    groups: groups.map(({ groupId, title, targetItemId }) => ({
      groupId,
      title,
      targetItemId,
      status: "ready",
      plannedSubmissions: 1,
    })),
    items: expectedItems.map((i) => ({ ...i, title: i.id, status: "ready" })),
    expectedItems,
  };
  const taskGroups = groups.map(({ groupId, title, targetItemId }) => ({
    groupId,
    title,
    targetItemId,
    status: "passed",
    nativeTasks: [{ id: "42", state: "success" }],
    evidence: [{ title: "产物", path: targetItemId + "/42/report.txt" }],
  }));
  const items = expectedItems.map((i) => ({
    ...i,
    caseId: "package",
    title: i.id,
    target: "package",
    status: "passed",
    checks: [],
    nativeTasks: [],
    evidence: [],
  }));
  const task = {
    id: "task",
    pluginId,
    pluginVersion: "v1",
    chainId,
    collectionId: collection.id,
    requestId,
    title,
    startedAt: "2026-12-08",
    finishedAt: "2026-12-08",
    lifecycle: "finished",
    outcome: "passed",
    phase: { id: "done", label: "完成" },
    counts: { total: 2, completed: 2 },
    requestedTarget: target,
    caseTargets,
    actualTarget: {
      versionItems: prepare
        .map(({ result: r }) => ({
          versionItemId: r.targetItemId,
          ...r.actualTarget,
          state: "finished",
        }))
        .reverse(),
    },
    groups: [...taskGroups].reverse(),
    items: [...items].reverse(),
    errors: [],
  };
  const record = {
    kind: "qa-automation-record",
    schemaVersion: 1,
    plugin: { id: pluginId, name: pluginId, version: "v1" },
    request,
    preview,
    task,
    cases: [],
    logs: "",
    artifacts: taskGroups.map((g) => ({
      id: "report-" + g.targetItemId,
      title: g.title,
      kind: "report",
      path: g.evidence[0].path,
    })),
  };
  const chain = {
    id: chainId,
    title,
    description: "",
    revision: "r1",
    selectionMode: "cases",
    supportsPrepareCases: true,
    supportsExecutionGroups: true,
    caseTargets,
    targetSchema: { type: "object" },
    targetDefaults: {},
    cases: [],
    presets: [],
  };
  const descriptor = {
    kind: "qa-automation-plugin",
    protocolVersion: 1,
    id: pluginId,
    name: pluginId,
    version: "v1",
    chains: [chain],
  };
  const held = {
    ...prepare[1].result,
    status: "failed",
    definitions: [],
    diagnostics: [{ status: "unknown", reason: "窗口归属待确认" }],
    dispatchHold: { reason: "窗口归属待确认" },
  };
  const lateA = { ...prepare[0].result, requestId: "older-A" };
  const missing = structuredClone(record);
  missing.task.items.pop();
  const misbound = structuredClone(record);
  misbound.task.items[0].targetItemId = "A";
  return {
    descriptor,
    prepare,
    held,
    lateA,
    request,
    preview,
    task,
    record,
    missing,
    misbound,
  };
}
