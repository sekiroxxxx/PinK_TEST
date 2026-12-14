// Desktop integration fixture. Uses the same host messages as the two production plugins.
import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { appendFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { createPlugin as grouped } from "./execution-groups.mjs";
export async function createPlugin(context) {
  const id = basename(context.dataDirectory),
    creator = id === "creator-build";
  const base = await grouped(context, id);
  const {
    chains: [original],
    ...meta
  } = await base.describe();
  const text = (title) => ({ type: "string", title });
  const targetProps = creator
    ? {
        version: text("Creator 版本"),
        launchMode: { type: "string", enum: ["direct", "dashboard"] },
        creatorPath: text("Creator 应用"),
        dashboardPath: text("Dashboard 应用"),
        platformIds: {
          type: "array",
          title: "平台 ID",
          items: text("平台 ID"),
        },
        agcServiceConfigPath: {
          ...text("华为 AGC 服务配置文件"),
          format: "file",
        },
        replaceAgcServiceConfig: {
          type: "boolean",
          title: "允许替换未通过校验的 AGC 配置",
        },
      }
    : {
        executable: text("PinK 程序"),
        materialsPath: { ...text("材料清单位置"), format: "file" },
        platforms: { type: "array", items: { type: "string", enum: ["web"] } },
      };
  const targetSchema = {
    type: "object",
    properties: { projectPath: text("工程目录"), ...targetProps },
  };
  const chain = {
    ...original,
    targetSchema,
    supportsPrepareCases: creator,
    targetDefaults: {
      projectPath: creator ? "" : context.dataDirectory,
      ...(creator && { platformIds: [] }),
      ...(!creator && { executable: process.execPath, platforms: ["web"] }),
    },
    cases: creator
      ? []
      : [
          {
            id: "field.md5",
            title: "MD5",
            summary: "测试样例",
            revision: "1",
            steps: [],
            parameters: {
              type: "object",
              properties: { value: { type: "boolean", title: "测试值" } },
              required: ["value"],
            },
            defaults: { value: false },
          },
        ],
    setupActions: creator
      ? [
          {
            id: "configureAndroidTools",
            title: "配置 Android SDK / NDK",
            inputSchema: {
              ...targetSchema,
              properties: {
                ...targetSchema.properties,
                sdkPath: { ...text("Android SDK 目录"), format: "directory" },
                ndkPath: { ...text("Android NDK 目录"), format: "directory" },
              },
              description: "显式应用后回读工具路径。",
            },
          },
        ]
      : [],
  };
  const events = join(context.dataDirectory, "studio.ndjson"),
    log = (action, data) =>
      appendFile(events, JSON.stringify({ action, data }) + "\n");
  let stopping, queuePlan, queueTask;
  let failNextDashboardOpen = true;
  return {
    ...base,
    describe: () => ({
      ...meta,
      id,
      ...(id.startsWith("catalog-sample-") && {
        name: "目录样例 " + id.slice(-1),
      }),
      chains: id.startsWith("catalog-sample-")
        ? [
            { ...chain, id: "inspect", title: "规格核对" },
            { ...chain, id: "report", title: "清单检查" },
          ]
        : [
            chain,
            ...(creator
              ? [
                  {
                    ...chain,
                    id: "connect",
                    title: "版本接入",
                    targetQueue: {
                      itemsKey: "versionItems",
                      itemIdKey: "versionItemId",
                    },
                    targetSchema: {
                      type: "object",
                      properties: {
                        versionItems: {
                          type: "array",
                          items: {
                            type: "object",
                            properties: {
                              versionItemId: text("编号"),
                              version: text("版本"),
                              creatorPath: text("安装"),
                              projectPath: text("工程目录"),
                              launchMode: text("启动方式"),
                              cleanup: text("处置"),
                            },
                            required: ["projectPath", "versionItemId"],
                          },
                        },
                      },
                    },
                    targetDefaults: { versionItems: [] },
                    selectionMode: "target",
                    supportsPrepareCases: false,
                    cases: [],
                    setupActions: [
                      {
                        id: "listCreators",
                        title: "读取安装列表",
                        inputSchema: {
                          type: "object",
                          properties: { dashboardPath: text("Dashboard 路径") },
                        },
                      },
                    ],
                  },
                ]
              : []),
          ],
    }),
    async setupAction(req) {
      await log("setup", req);
      if (
        req.actionId === "listCreators" &&
        req.input.dashboardPath.endsWith("offline-Dashboard.app") &&
        failNextDashboardOpen
      ) {
        failNextDashboardOpen = false;
        throw new Error(
          "执行器未能开启 Dashboard：当前实例由其他会话持有（测试样例）",
        );
      }
      if (req.actionId === "listCreators")
        return {
          message: "已读取",
          items: [
            {
              title: "Creator 3.8.7",
              values: { creatorPath: process.execPath, version: "3.8.7" },
            },
            {
              title: "Creator 3.8.8（未就绪）",
              values: { creatorPath: "/fixture/pending", version: "3.8.8" },
            },
          ],
        };
      return {
        message: "部分 Android 工具路径未能确认",
        items: [
          {
            title: "SDK 已回读",
            values: { field: "sdkPath", path: req.input.sdkPath },
          },
          {
            title: "NDK 不可用",
            values: { field: "ndkPath", path: "", error: "目录不可用" },
          },
        ],
      };
    },
    async prepareCases(req) {
      await log("prepare", req);
      const gate = join(context.dataDirectory, "hold-prepare");
      for (let i = 0; i < 300 && existsSync(gate); i++) await delay(20);
      const result = await base.prepareCases(req);
      result.actualTarget = {
        actualVersion: req.target.version,
        builderUiVersion: "3.8.7",
        builderWebVersion: "1.1.0",
        projectPath: join(context.dataDirectory, "actual-builder-project"),
        pid: 4107,
        state: "disconnected",
        processState: "running",
      };
      result.definitions = result.definitions.map((d) => ({
        ...d,
        source: {
          kind: "prepared",
          context: {
            creatorVersion: req.target.version,
            projectPath: req.target.projectPath,
          },
        },
      }));
      return result;
    },
    async preview(req) {
      await log("preview", req);
      if (req.chainId === "connect") {
        const items = req.target.versionItems.map((row) => {
          const ready = !!(row.version && row.creatorPath && row.projectPath);
          return {
            id: row.versionItemId,
            title: row.version || "待补环境",
            status: ready ? "ready" : "blocked",
            reason: ready ? "" : "样例执行器：版本项缺少安装或工程",
          };
        });
        const canStart =
          items.length > 0 && items.every((item) => item.status === "ready");
        if (canStart) queuePlan = req;
        return {
          id: "fixture-queue-preview",
          requestId: req.requestId,
          pluginId: id,
          chainId: req.chainId,
          title: req.title,
          canStart,
          reason: canStart ? "队列已就绪" : "请调整受阻版本项",
          selectedCount: req.target.versionItems.length,
          resolvedCount: items.filter((item) => item.status === "ready").length,
          plannedSubmissions: 0,
          items,
        };
      }
      return base.preview(req);
    },
    async start(previewId) {
      if (previewId !== "fixture-queue-preview") return base.start(previewId);
      const req = queuePlan;
      const actual = req.target.versionItems.map((row, index) =>
        index === 0
          ? {
              versionItemId: row.versionItemId,
              verified: true,
              actualVersion: row.version,
              projectPath: "/projects/verified-game",
              state: "connected",
              processState: "running",
              pid: 4120,
            }
          : {
              versionItemId: row.versionItemId,
              verified: false,
              state: "pending",
              projectPath: row.projectPath,
            },
      );
      queueTask = {
        id: "fixture-live-queue",
        requestId: req.requestId,
        pluginId: id,
        pluginVersion: "1",
        chainId: "connect",
        collectionId: req.collection.id,
        title: req.title,
        startedAt: new Date().toISOString(),
        lifecycle: "running",
        outcome: "running",
        phase: { id: "waiting", label: "已核验首项" },
        requestedTarget: req.target,
        targetQueue: { itemsKey: "versionItems", itemIdKey: "versionItemId" },
        actualTarget: {
          versionItems: actual.reverse(),
          queueCheckpoint: {
            versionItemId: req.target.versionItems[0].versionItemId,
          },
        },
        counts: { total: actual.length, completed: 0 },
        errors: [],
        items: [],
      };
      return queueTask;
    },
    async list() {
      const tasks = await base.list();
      return queueTask ? [...tasks, queueTask] : tasks;
    },
    async taskAction(taskId, input) {
      if (taskId !== queueTask?.id) throw new Error("当前队列不可用");
      const row = queueTask.actualTarget.versionItems.find(
        (r) => r.versionItemId === input.targetId,
      );
      if (!row) throw new Error("版本项不匹配");
      await log("queue-action", input);
      if (input.actionId === "handoff" && row.state === "connected") {
        row.state = "handed-off";
        queueTask.phase = { id: "paused", label: "等待明确继续" };
      } else if (
        input.actionId === "continue" &&
        queueTask.phase.id === "paused"
      ) {
        const next = queueTask.actualTarget.versionItems.find(
          (r) => r.state === "pending",
        );
        const wanted = queueTask.requestedTarget.versionItems.find(
          (r) => r.versionItemId === next.versionItemId,
        );
        Object.assign(next, {
          verified: true,
          actualVersion: wanted.version,
          state: "connected",
          projectPath: wanted.projectPath,
        });
        queueTask.phase = { id: "waiting", label: "已接入下一项" };
        queueTask.actualTarget.queueCheckpoint.versionItemId =
          next.versionItemId;
      } else throw new Error("动作已失效");
    },
    async stop(taskId) {
      await log("stop", taskId);
      stopping = taskId;
      if (taskId === queueTask?.id) {
        queueTask.lifecycle = "stopping";
        queueTask.phase = { id: "stopping", label: "停止派发，正在收尾" };
      }
    },
    async detail(taskId) {
      if (taskId === queueTask?.id) {
        const actions = queueTask.actualTarget.versionItems.flatMap((r) =>
          r.state === "connected"
            ? [{ id: "handoff", title: "交给 QA", targetId: r.versionItemId }]
            : r.state === "handed-off" && queueTask.phase.id === "paused"
              ? [
                  {
                    id: "continue",
                    title: "继续队列",
                    targetId: r.versionItemId,
                  },
                ]
              : [],
        );
        return { task: queueTask, actions, logs: "队列回报样例" };
      }
      const detail = await base.detail(taskId);
      if (detail.task.requestedTarget.launchMode === "dashboard") {
        detail.task.actualTarget = {
          actualVersion: "3.8.7",
          projectPath: "/projects/verified-build",
          state: "connected",
          processState: "running",
          pid: 4121,
        };
      }
      if (stopping === taskId && detail.task.lifecycle !== "finished")
        return {
          ...detail,
          task: {
            ...detail.task,
            lifecycle: "stopping",
            phase: { id: "stopping", label: "等待本轮收尾" },
          },
        };
      return detail;
    },
  };
}
