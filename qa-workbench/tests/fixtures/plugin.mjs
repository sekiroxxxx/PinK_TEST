import { appendFile, mkdir, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
// Interface fixture only. It never launches or tests a product.
export async function createPlugin(context) {
  const definition = {
    id: "field",
    title: "接口联调字段（模拟数据）",
    summary: "仅用于工作台接入测试",
    revision: "fixture",
    parameters: {
      type: "object",
      properties: { value: { type: "boolean", title: "测试值" } },
      required: ["value"],
    },
    defaults: { value: true },
    steps: [
      { title: "样例检查", action: "不操作产品", expected: "展示接口数据" },
    ],
  };
  const descriptor = {
    kind: "qa-automation-plugin",
    protocolVersion: 1,
    id: "fixture",
    name: "接口联调样例（非实机）",
    version: "fixture",
    chains: [
      {
        id: "chain",
        selectionMode: "cases",
        revision: "fixture",
        title: "接口联调链路",
        description: "模拟数据，不代表产品通过",
        targetSchema: {
          type: "object",
          properties: { label: { type: "string", title: "样例目标" } },
          required: ["label"],
        },
        targetDefaults: { label: "接口样例" },
        cases: [definition],
        presets: [],
      },
    ],
  };
  descriptor.chains.push({
    ...descriptor.chains[0],
    id: "runtime",
    title: "宿主展开样例",
    selectionMode: "target",
    cases: [],
  });
  descriptor.chains.push({
    id: "build",
    title: "Web Desktop（模拟数据）",
    description: "动态字段往返样例",
    selectionMode: "cases",
    supportsPrepareCases: true,
    revision: "1",
    targetDefaults: {
      version: "fixture",
      projectPath: "/fixture/project",
      platformIds: ["web-desktop"],
    },
    targetSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        version: { type: "string", title: "目标版本" },
        projectPath: { type: "string" },
        platformIds: { type: "array", items: { enum: ["web-desktop"] } },
      },
    },
    cases: [],
    presets: [],
  });
  let task, request, preview;
  let closed = false;
  const record = () => ({
    kind: "qa-automation-record",
    schemaVersion: 1,
    plugin: {
      id: descriptor.id,
      name: descriptor.name,
      version: descriptor.version,
    },
    request,
    preview,
    task,
    cases: request.definitions ?? [definition],
    logs: "模拟接口日志",
    artifacts:
      request.chainId === "build"
        ? [
            {
              id: "report",
              title: "Web Desktop 接口报告",
              kind: "report",
              path: "report.html",
            },
          ]
        : [
            {
              id: "report",
              title: "原始报告",
              kind: "report",
              error: "模拟数据：HTML 报告写入失败",
            },
          ],
  });
  const publish = async () => {
    const dir = join(context.outputDirectory, task.id);
    await mkdir(dir, { recursive: true });
    for (const [name, value] of Object.entries({
      "task.json": task,
      "record.json": record(),
    })) {
      await writeFile(join(dir, name + ".tmp"), JSON.stringify(value));
      await rename(join(dir, name + ".tmp"), join(dir, name));
    }
  };
  return {
    describe: async () => descriptor,
    prepareCases: async ({ target }) => {
      await mkdir(context.dataDirectory, { recursive: true });
      await appendFile(
        join(context.dataDirectory, "preparations.log"),
        "prepare\n",
      );
      const diagnostics = [
        {
          targetId: "fixture-target",
          status: "blocked",
          reason: "模拟目标不可用",
        },
      ];
      if (target.version === "blocked")
        return { status: "failed", definitions: [], diagnostics };
      if (target.version === "throw") throw new Error("模拟获取请求中断");
      return {
        status: target.version === "partial" ? "partial" : "ready",
        actualTarget: target,
        diagnostics: target.version === "partial" ? diagnostics : [],
        definitions: [
          {
            id: "creator-build.native.web-desktop",
            revision: "r1",
            title: "Web Desktop 配置",
            summary: "仅展示所选字段",
            steps: [],
            source: {
              kind: "prepared",
              context: {
                creatorVersion: target.version,
                projectPath: target.projectPath,
              },
            },
            parameters: {
              type: "object",
              additionalProperties: false,
              properties: {
                name: { type: "string", title: "游戏名称" },
                md5: { type: "boolean", title: "MD5" },
                "layout.columns": { type: "integer", title: "列数" },
                useCurrentConfiguration: {
                  type: "boolean",
                  enum: [true],
                  title: "沿用当前配置构建",
                },
              },
            },
            defaults: { name: "fixture-name" },
            fieldGroups: [
              { title: "标记与命名", fieldIds: ["md5", "name"] },
              { title: "阅读布局", fieldIds: ["layout.columns"] },
            ],
          },
          {
            ...definition,
            id: "unselected",
            title: "无默认建议",
            source: { kind: "prepared", context: {} },
            defaults: {},
          },
        ],
      };
    },
    preview: async (value) => {
      const chain = descriptor.chains.find((c) => c.id === value.chainId);
      if (value.collection.revision !== chain.revision)
        throw new Error("模拟数据：集合修订尚未确认");
      if (value.chainId === "build") {
        const member = value.collection.cases[0],
          params = member?.parameters;
        if (!params || !Object.keys(params).length)
          throw new Error("请选择字段或明确沿用当前配置");
        if (params.useCurrentConfiguration && Object.keys(params).length !== 1)
          throw new Error("沿用当前配置与字段选值互斥");
      } else if (
        value.collection.cases.some(
          (member) => typeof member.parameters.value !== "boolean",
        )
      )
        throw new Error("模拟数据：本轮取值不符合当前定义");
      request = value;
      return (preview = {
        id: "fixture-preview",
        requestId: request.requestId,
        pluginId: descriptor.id,
        chainId: request.chainId,
        title: request.title,
        canStart: true,
        reason: "模拟数据：允许接口联调",
        selectedCount: request.collection.cases.length,
        resolvedCount:
          request.chainId === "runtime"
            ? null
            : request.collection.cases.length,
        plannedSubmissions: request.chainId === "runtime" ? null : 1,
        items: request.collection.cases.map((m) => ({
          id: m.instanceId,
          title: definition.title,
          status: "ready",
        })),
      });
    },
    start: async () => {
      if (closed) throw new Error("模拟执行器已关闭，不能启动任务");
      task = {
        id: "fixture-task",
        pluginId: descriptor.id,
        pluginVersion: descriptor.version,
        chainId: request.chainId,
        collectionId: request.collection.id,
        requestId: request.requestId,
        title: request.title,
        startedAt: new Date().toISOString(),
        lifecycle: "running",
        outcome: "running",
        phase: { id: "fixture", label: "模拟接口运行中" },
        counts: { total: 1, completed: 0 },
        requestedTarget: request.target,
        items: [
          {
            id: "field-instance",
            caseId: "field",
            title: definition.title,
            target: "模拟目标",
            status: "running",
            checks: [],
            nativeTasks: [],
            evidence: [],
          },
        ],
        errors: [],
      };
      if (request.chainId === "build") {
        const member = request.collection.cases[0];
        task.lifecycle = "finished";
        task.outcome = "passed";
        task.finishedAt = task.startedAt;
        task.phase = { id: "finished", label: "模拟执行结束" };
        task.counts.completed = 1;
        task.items = [
          {
            id: "fixture-result",
            instanceId: member.instanceId,
            caseId: member.caseId,
            title: "Web Desktop 配置",
            target: "web-desktop",
            status: "passed",
            checks: [
              {
                id: "md5.native-parameter",
                title: "MD5 原生参数",
                status: "passed",
                expected: member.parameters.md5,
                actual: member.parameters.md5,
              },
              {
                id: "artifact.index-html",
                title: "index.html 检查",
                status: "passed",
                actual: "index.html",
              },
            ],
            nativeTasks: [{ id: "mock-native-1", state: "success" }],
            evidence: [{ title: "原始报告", path: "report.html" }],
          },
        ];
        const dir = join(context.outputDirectory, task.id);
        await mkdir(dir, { recursive: true });
        await writeFile(
          join(dir, "report.html"),
          "<h1>模拟 Web Desktop 报告</h1>",
        );
      }
      await publish();
      return structuredClone(task);
    },
    stop: async () => {
      task = {
        ...task,
        lifecycle: "finished",
        outcome: "failed",
        finishedAt: new Date().toISOString(),
        phase: { id: "finished", label: "样例已收尾" },
        counts: { total: 1, completed: 1 },
        items: task.items.map((i) => ({
          ...i,
          status: "failed",
          checks: [
            {
              id: "check",
              title: "样例分项",
              status: "failed",
              expected: true,
              actual: false,
            },
          ],
          reason: "接口样例失败",
        })),
      };
      await publish();
    },
    list: async () => (task ? [task] : []),
    detail: async () => ({ task, logs: "模拟接口日志", record: record() }),
    shutdown: async () => {
      closed = true;
    },
  };
}
