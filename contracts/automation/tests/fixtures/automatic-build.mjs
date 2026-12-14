// Synthetic records. No installed Creator or Dashboard is required to consume them.
export function automaticBuildFixture() {
  const caseTargets = { itemsKey: "versionItems", itemIdKey: "versionItemId" };
  const plugin = { id: "sample", name: "自动构建样例", version: "1" };
  const base = { pluginId: plugin.id, chainId: "build" };
  const requestId = "preview-request",
    taskId = "run",
    title = "全平台构建";
  const descriptor = {
    kind: "qa-automation-plugin",
    protocolVersion: 1,
    ...plugin,
    chains: [
      {
        id: "build",
        title,
        description: "",
        revision: "1",
        selectionMode: "cases",
        caseTargets,
        supportsAutomaticBuild: true,
        targetSchema: { type: "object" },
        targetDefaults: {},
        cases: [],
        presets: [],
      },
    ],
  };
  const target = {
    buildMode: "automatic",
    projectRoot: "/fixture/projects",
    defaultTemplate: "hello-world",
    versionItems: [
      {
        versionItemId: "A",
        launchMode: "dashboard",
        version: "2.4.12",
        creatorPath: "/fixture/2.app",
        dashboardPath: "/fixture/Dashboard.app",
      },
      {
        versionItemId: "B",
        launchMode: "dashboard",
        version: "3.8.7",
        creatorPath: "/fixture/3.app",
        dashboardPath: "/fixture/Dashboard.app",
        template: "gi",
      },
    ],
  };
  const request = {
    requestId,
    title,
    chainId: base.chainId,
    target,
    collection: { id: "round", title, ...base, revision: "1", cases: [] },
  };
  const automaticPlan = {
    platformScope: "all",
    groupingRevision: "fixture-1",
    targets: target.versionItems.map((row) => ({
      targetItemId: row.versionItemId,
      project: {
        source: "template",
        template: row.template ?? target.defaultTemplate,
        expectedProjectPath: target.projectRoot + "/" + row.versionItemId,
      },
    })),
  };
  const preview = {
    ...base,
    id: "plan",
    requestId,
    title,
    canStart: true,
    reason: "",
    selectedCount: 2,
    resolvedCount: null,
    plannedSubmissions: null,
    items: [],
    automaticPlan,
  };
  const discoveries = automaticPlan.targets.map(({ targetItemId }) => ({
    targetItemId,
    status: "complete",
    platforms: (targetItemId === "A" ? ["web", "mobile"] : ["web"]).map(
      (platformId) => {
        const key = targetItemId + "-" + platformId;
        return {
          platformId,
          title: platformId,
          groups: [
            {
              groupId: "g-" + key,
              title: key,
              expectedItems: [
                {
                  id: "out-" + key,
                  instanceId: "member-" + key,
                  caseId: "build-" + platformId,
                },
              ],
            },
          ],
        };
      },
    ),
  }));
  const groups = [],
    items = [],
    artifacts = [];
  for (const d of discoveries)
    for (const p of d.platforms)
      for (const g of p.groups) {
        const status = groups.length ? "passed" : "failed",
          ref = {
            groupId: g.groupId,
            targetItemId: d.targetItemId,
            platformId: p.platformId,
          };
        const path = d.targetItemId + "/" + p.platformId + "/report.json",
          title = g.title;
        groups.push({
          ...ref,
          title,
          status,
          nativeTasks: [
            { id: p.platformId === "mobile" ? "43" : "42", state: status },
          ],
          evidence: [{ title, path }],
        });
        items.push({
          ...ref,
          ...g.expectedItems[0],
          title,
          target: p.platformId,
          status,
          checks: [],
          evidence: [],
          nativeTasks: [],
        });
        artifacts.push({
          id: "report-" + g.groupId,
          title,
          path,
          kind: "report",
        });
      }
  const task = {
    ...base,
    id: taskId,
    requestId,
    collectionId: "round",
    pluginVersion: "1",
    title,
    startedAt: "2026-12-09",
    finishedAt: "2026-12-09",
    lifecycle: "finished",
    outcome: "failed",
    phase: { id: "done", label: "已结束" },
    counts: { total: items.length, completed: items.length },
    caseTargets,
    requestedTarget: target,
    actualTarget: {
      versionItems: automaticPlan.targets.map((row, index) => ({
        versionItemId: row.targetItemId,
        actualVersion: target.versionItems[index].version,
        projectPath: row.project.expectedProjectPath,
        creationReceiptId: "create-" + row.targetItemId,
        status: index === 0 ? "failed" : "passed",
      })),
    },
    discoveries,
    groups,
    items,
    errors: ["A / web 原生构建明确失败"],
  };
  const record = {
    kind: "qa-automation-record",
    schemaVersion: 1,
    plugin,
    request,
    preview,
    task,
    cases: [],
    logs: "",
    artifacts,
  };
  const interrupted = structuredClone(record);
  const t = interrupted.task,
    reason = "原生任务归属待核验";
  t.lifecycle = "unknown";
  t.outcome = "unknown";
  t.phase = { id: "hold", label: reason };
  t.errors = [reason];
  t.counts = { total: null, completed: 0 };
  t.discoveries[1] = {
    targetItemId: "B",
    status: "pending",
    platforms: [],
    reason: "上一版现场待确认",
  };
  t.groups = t.groups.filter((g) => g.targetItemId === "A");
  t.items = t.items.filter((i) => i.targetItemId === "A");
  for (const row of [...t.groups, ...t.items]) {
    row.status = row.platformId === "web" ? "unknown" : "skipped";
    row.reason = reason;
    row.nativeTasks = [];
    row.evidence = [];
  }
  t.actualTarget.versionItems[0].status = "unknown";
  t.actualTarget.versionItems[1] = {
    versionItemId: "B",
    status: "skipped",
    reason,
  };
  interrupted.artifacts = [];
  const receipt = task.actualTarget.versionItems[1];
  const priorTarget = target.versionItems[1];
  const { template: override, ...installation } = priorTarget;
  const retryRequest = {
    ...structuredClone(request),
    requestId: "retry-request",
    target: {
      buildMode: "automatic",
      versionItems: [
        {
          ...installation,
          projectPath: receipt.projectPath,
          creationReceiptId: receipt.creationReceiptId,
        },
      ],
    },
  };
  const retryPreview = {
    ...structuredClone(preview),
    id: "retry-preview",
    requestId: retryRequest.requestId,
    selectedCount: 1,
    automaticPlan: {
      ...automaticPlan,
      targets: [
        {
          targetItemId: "B",
          project: { source: "existing", projectPath: receipt.projectPath },
        },
      ],
    },
  };
  const retry = {
    request: retryRequest,
    preview: retryPreview,
    targetItemId: "B",
    creationReceiptId: receipt.creationReceiptId,
    projectPath: receipt.projectPath,
    attempts: [
      { status: "blocked", reason: "首次启动受阻" },
      { status: "connected" },
    ].map((a) => ({
      ...a,
      creationReceiptId: receipt.creationReceiptId,
      projectPath: receipt.projectPath,
    })),
    creationCount: 1,
  };
  return { descriptor, request, preview, task, record, interrupted, retry };
}
