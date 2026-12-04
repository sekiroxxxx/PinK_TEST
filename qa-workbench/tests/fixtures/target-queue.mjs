import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

// Non-product fixture. Deliberately uses different queue keys from Creator.
export function createPlugin(context) {
  const queue = {
    itemsKey: "destinations",
    itemIdKey: "rowId",
    resultFields: [
      { key: "label", title: "目标" },
      {
        key: "state",
        title: "现场状态",
        labels: {
          waiting: "待启动",
          connected: "已接入",
          handed: "已交接",
          closed: "已关闭",
        },
      },
    ],
  };
  const id = "sample-queue",
    chainId = "verify";
  const chain = {
    id: chainId,
    title: "样例接入",
    description: "隔离样例",
    revision: "1",
    selectionMode: "target",
    targetQueue: queue,
    setupActions: [
      {
        id: "discover",
        title: "读取可用目标",
        inputSchema: { type: "object", properties: {} },
      },
    ],
    targetSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        destinations: {
          type: "array",
          items: {
            type: "object",
            properties: {
              rowId: { type: "string" },
              label: { type: "string", title: "目标名称" },
            },
            required: ["rowId", "label"],
            additionalProperties: false,
          },
        },
      },
    },
    targetDefaults: { destinations: [{ label: "A" }] },
    cases: [],
    presets: [],
  };
  const plugin = { id, name: "目标样例", version: "1" };
  let request, preview, task;
  const record = () => ({
    kind: "qa-automation-record",
    schemaVersion: 1,
    plugin,
    request,
    preview,
    task,
    cases: [],
    logs: "fixture",
    artifacts: [],
  });
  const save = async () => {
    const dir = join(context.outputDirectory, task.id);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "record.json"), JSON.stringify(record()));
  };
  const actions = () => {
    if (!task || task.lifecycle !== "running") return [];
    const [a, b] = task.actualTarget.destinations;
    if (a.state === "connected")
      return [{ id: "handoff", title: "交给 QA", targetId: a.rowId }];
    if (a.state === "handed" && b.state === "waiting")
      return [{ id: "continue", title: "继续队列", targetId: a.rowId }];
    return [{ id: "close", title: "关闭此项", targetId: b.rowId }];
  };
  return {
    describe: async () => ({
      kind: "qa-automation-plugin",
      protocolVersion: 1,
      ...plugin,
      chains: [chain],
    }),
    setupAction: async () => ({
      message: "找到 1 项",
      items: [{ title: "样例 B", values: { label: "B" } }],
    }),
    preview: async (r) => {
      request = r;
      const rows = r.target.destinations;
      return (preview = {
        id: randomUUID(),
        pluginId: id,
        chainId,
        requestId: r.requestId,
        title: r.title,
        canStart: rows.length === 2,
        reason: "样例预览",
        selectedCount: rows.length,
        resolvedCount: rows.length,
        plannedSubmissions: 0,
        items: rows.map((v) => ({
          id: v.rowId,
          title: v.label,
          status: "ready",
        })),
      });
    },
    start: async () => {
      task = {
        id: randomUUID(),
        pluginId: id,
        pluginVersion: "1",
        chainId,
        requestId: request.requestId,
        collectionId: request.collection.id,
        title: request.title,
        startedAt: new Date().toISOString(),
        lifecycle: "running",
        outcome: "running",
        phase: { id: "active", label: "等待操作" },
        counts: { total: 2, completed: 0 },
        requestedTarget: request.target,
        targetQueue: queue,
        actualTarget: {
          destinations: request.target.destinations.map((r, i) => ({
            ...r,
            state: i ? "waiting" : "connected",
          })),
        },
        items: [],
        errors: [],
      };
      await save();
      return structuredClone(task);
    },
    list: async () => (task ? [structuredClone(task)] : []),
    detail: async (tid) => {
      if (task?.id !== tid) throw new Error("样例任务无活动会话");
      return {
        task: structuredClone(task),
        logs: "fixture",
        actions: actions(),
      };
    },
    taskAction: async (tid, cmd) => {
      if (
        task?.id !== tid ||
        !actions().some(
          (a) => a.id === cmd.actionId && a.targetId === cmd.targetId,
        )
      )
        throw new Error("此操作已过期");
      const [a, b] = task.actualTarget.destinations;
      if (cmd.actionId === "handoff") {
        a.state = "handed";
        task.counts.completed = 1;
      }
      if (cmd.actionId === "continue") b.state = "connected";
      if (cmd.actionId === "close") {
        b.state = "closed";
        task.counts.completed = 2;
        task.lifecycle = "finished";
        task.outcome = "passed";
      }
      await save();
    },
    stop: async () => {
      task.lifecycle = "finished";
      task.outcome = "stopped";
      await save();
    },
    shutdown: async () => {},
  };
}
