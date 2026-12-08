import { randomUUID } from "node:crypto";
import { access, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

// Isolated desktop fixture. It exercises the real host and never connects to a product.
const web = {
  id: "web",
  title: "Web Desktop",
  summary: "分组接口样例",
  revision: "r1",
  groupScopes: [{ id: "web", title: "Web Desktop" }],
  source: { kind: "prepared", context: { platform: "web-desktop" } },
  parameters: {
    type: "object",
    properties: {
      md5: { type: "boolean", title: "MD5" },
      width: { type: "integer", title: "设计宽度" },
    },
  },
  defaults: { md5: true, width: 800 },
  steps: [],
};
const fixed = {
  id: "ui",
  title: "设置页检查",
  summary: "固定 UI 操作",
  revision: "1",
  parameters: { type: "object", properties: {}, additionalProperties: false },
  defaults: {},
  steps: [{ title: "打开设置", action: "检查设置页", expected: "分组可见" }],
};
const fixedCases = [fixed, { ...fixed, id: "shortcuts", title: "快捷键检查" }];
const pluginId = "group-fixture";
const baseDescriptor = {
  kind: "qa-automation-plugin",
  protocolVersion: 1,
  id: pluginId,
  name: "分组接口样例",
  version: "1",
  chains: ["build", "fixed"].map((id) => ({
    id,
    title: id === "build" ? "构建样例" : "设置页",
    description: "模拟数据",
    selectionMode: "cases",
    revision: "1",
    supportsExecutionGroups: true,
    supportsPrepareCases: id === "build",
    targetSchema: {
      type: "object",
      properties: { projectPath: { type: "string", title: "测试工程" } },
      required: ["projectPath"],
      additionalProperties: false,
    },
    targetDefaults: { projectPath: "工程 A" },
    cases: id === "build" ? [] : fixedCases,
    presets: [],
  })),
};

export async function createPlugin(context, identity = pluginId) {
  const descriptor = { ...baseDescriptor, id: identity };
  return groupPlugin(context, identity, descriptor);
}
async function groupPlugin(context, pluginId, descriptor) {
  await mkdir(context.dataDirectory, { recursive: true });
  const plans = new Map(),
    tasks = new Map();
  async function checkpoint(state) {
    const dir = join(context.outputDirectory, state.task.id);
    await mkdir(dir, { recursive: true });
    if (state.record) {
      for (const g of state.task.groups) {
        await mkdir(join(dir, g.groupId), { recursive: true });
        await writeFile(
          join(dir, g.evidence[0].path),
          "属于 " + g.title + " · " + g.groupId,
        );
      }
    }
    for (const [name, value] of [
      ["record.json", state.record],
      ["task.json", state.task],
    ]) {
      if (!value) continue;
      const file = join(dir, name),
        temp = file + "." + randomUUID() + ".tmp";
      await writeFile(temp, JSON.stringify(value));
      await rename(temp, file);
    }
  }
  function finish(state, missing) {
    const { request, preview, task } = state;
    task.lifecycle = "finished";
    task.outcome = "passed";
    task.phase = { id: "end", label: "模拟结束" };
    task.finishedAt = new Date().toISOString();
    task.items = preview.expectedItems
      .slice()
      .reverse()
      .flatMap((expected, i) => {
        if (missing && !i) return [];
        const group = request.collection.groups.find(
          (g) => g.groupId === expected.groupId,
        );
        const m = group.members.find(
          (m) => m.instanceId === expected.instanceId,
        );
        return [
          {
            ...expected,
            caseId: m.caseId,
            target: request.chainId === "build" ? "web-desktop" : "设置页",
            status: "passed",
            checks: [
              {
                id: "value",
                title: "成员核验",
                status: "passed",
                expected: m.parameters,
                actual: m.parameters,
              },
            ],
            nativeTasks: [],
            evidence: [],
          },
        ];
      });
    for (const g of task.groups) {
      g.status = "passed";
      g.nativeTasks =
        request.chainId === "build"
          ? [{ id: "native-" + g.groupId, state: "success" }]
          : [];
      g.evidence = [{ title: "组证据", path: g.groupId + "/evidence.txt" }];
    }
    task.counts.completed = task.items.length;
    state.record = {
      kind: "qa-automation-record",
      schemaVersion: 1,
      plugin: { id: pluginId, name: descriptor.name, version: "1" },
      request,
      preview,
      task,
      cases: request.definitions ?? fixedCases,
      logs: "模拟日志",
      artifacts: task.groups.map((g) => ({
        id: g.groupId,
        title: "组合证据文件",
        kind: "evidence",
        path: g.evidence[0].path,
      })),
    };
  }
  return {
    describe: async () => descriptor,
    prepareCases: async () => ({
      status: "ready",
      definitions: [web],
      diagnostics: [],
    }),
    preview: async (request) => {
      const groups = request.collection.groups;
      const items = [],
        expectedItems = [];
      const summaries = groups.map((g) => {
        const blocked =
          !g.members.length || g.members.some((m) => m.parameters.width === 0);
        for (const m of g.members) {
          const identity = {
            id: "item-" + m.instanceId,
            groupId: g.groupId,
            instanceId: m.instanceId,
            title:
              m.caseId === "web"
                ? web.title
                : fixedCases.find((c) => c.id === m.caseId).title,
          };
          items.push({
            ...identity,
            status: blocked ? "blocked" : "ready",
            ...(blocked && { reason: "宽度必须大于零" }),
          });
          expectedItems.push(identity);
        }
        return {
          groupId: g.groupId,
          title: g.title,
          status: blocked ? "blocked" : "ready",
          plannedSubmissions: blocked
            ? null
            : request.chainId === "build"
              ? 1
              : 0,
          ...(blocked && { reason: "本组输入受阻" }),
        };
      });
      const preview = {
        id: randomUUID(),
        requestId: request.requestId,
        pluginId,
        chainId: request.chainId,
        title: request.title,
        canStart:
          summaries.length > 0 && summaries.every((g) => g.status === "ready"),
        reason: "模拟预览",
        groups: summaries,
        items,
        expectedItems,
        selectedCount: items.length,
        resolvedCount: items.length,
        plannedSubmissions: summaries.reduce(
          (n, g) => n + g.plannedSubmissions,
          0,
        ),
      };
      plans.set(preview.id, { request, preview });
      return preview;
    },
    start: async (id) => {
      const { request, preview } = plans.get(id);
      const task = {
        id: randomUUID(),
        pluginId,
        pluginVersion: "1",
        chainId: request.chainId,
        collectionId: request.collection.id,
        requestId: request.requestId,
        title: request.title,
        startedAt: new Date().toISOString(),
        lifecycle: "running",
        outcome: "running",
        phase: { id: "run", label: "模拟执行中" },
        requestedTarget: request.target,
        counts: { total: preview.expectedItems.length, completed: 0 },
        errors: [],
        items: [],
        groups: request.collection.groups.map((g, i) => ({
          groupId: g.groupId,
          title: g.title,
          status: "running",
          nativeTasks:
            request.chainId === "build" && i === 1
              ? [{ id: "native-" + g.groupId, state: "processing" }]
              : [],
        })),
      };
      const state = { task, preview, request };
      tasks.set(task.id, state);
      await checkpoint(state);
      return task;
    },
    list: async () => [...tasks.values()].map((s) => s.task),
    detail: async (id) => {
      const state = tasks.get(id);
      if (state.task.lifecycle === "running") {
        const file = join(context.dataDirectory, id + ".finish");
        const ready = await access(file).then(
          () => true,
          (e) => {
            if (e.code === "ENOENT") return false;
            throw e;
          },
        );
        if (ready) {
          finish(state, (await readFile(file, "utf8")) === "missing");
          await checkpoint(state);
        }
      }
      return { task: state.task, record: state.record, logs: "模拟日志" };
    },
    stop: async () => {},
    shutdown: async () => {},
  };
}
