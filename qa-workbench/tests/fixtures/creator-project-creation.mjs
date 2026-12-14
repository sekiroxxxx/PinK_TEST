import {
  appendFile,
  access,
  mkdir,
  readFile,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { caseTargetFixture } from "./case-targets.mjs";

const fixture = caseTargetFixture();
const id = "creator-build";
const version = "1.0.0";
const projectActions = [
  "listProjectTemplates",
  "createProject",
  "getProjectCreationStatus",
];
const action = (id) => ({ id, title: id, inputSchema: { type: "object" } });
const properties = {
  projectPath: { type: "string", title: "工程目录" },
  creationReceiptId: { type: "string", title: "工程创建回执" },
};
const existing = async (path) =>
  await access(path).then(
    () => true,
    () => false,
  );
const response = (values) => ({
  message: "样例建项回报",
  items: [{ title: "工程", values }],
});

export async function createPlugin() {
  const log = (action, value) =>
    appendFile(
      process.env.QA_CREATE_LOG,
      JSON.stringify({ action, value }) + "\n",
    );
  const recordPath = (requestId) =>
    join(process.env.QA_CREATE_LEDGER, requestId + ".json");
  return {
    describe: async () => ({
      ...fixture.descriptor,
      id,
      version,
      name: "Creator 建项样例",
      chains: [
        {
          ...fixture.descriptor.chains[0],
          title: "Builder 平台构建",
          targetSchema: { type: "object", properties },
          caseTargets: process.env.QA_CREATE_MULTI
            ? fixture.task.caseTargets
            : undefined,
          ...(process.env.QA_CREATE_AUTOMATIC && {
            supportsAutomaticBuild: true,
          }),
          setupActions: projectActions.map(action),
        },
        {
          id: "connect",
          title: "接入样例",
          description: "",
          revision: "r1",
          selectionMode: "target",
          setupActions: [action("listCreators")],
          targetDefaults: {},
          targetSchema: { type: "object" },
          cases: [],
          presets: [],
        },
      ],
    }),
    async setupAction({ actionId, input }) {
      await log(actionId, input);
      if (actionId === "listCreators")
        return {
          message: "已检测两个版本",
          items: fixture.prepare.map(({ request: { target } }) => ({
            title: "Creator " + target.version,
            values: {
              version: target.version,
              creatorPath: target.creatorPath,
            },
          })),
        };
      if (actionId === "listProjectTemplates")
        return {
          message: "已查询",
          items: [
            {
              title: "Hello World",
              values: {
                template: "hello-world",
                status: "available",
                creatorPath: input.creatorPath,
                version: input.version,
              },
            },
            {
              title: "GI",
              values: {
                template: "gi",
                creatorPath: input.creatorPath,
                version: input.version,
                status: input.version === "3.8.7" ? "available" : "unavailable",
                ...(input.version === "3.8.7"
                  ? {}
                  : { reason: "样例中该安装缺少 GI 模板" }),
              },
            },
          ],
        };
      if (actionId === "getProjectCreationStatus")
        return response(
          await readFile(recordPath(input.requestId), "utf8").then(
            JSON.parse,
            () => ({
              requestId: input.requestId,
              status: "unknown",
              reason: "无已确认记录",
            }),
          ),
        );
      const identity = {
        requestId: input.requestId,
        targetItemId: input.targetItemId,
      };
      const expectedProjectPath = join(
        input.parentDirectory,
        input.projectName,
      );
      const facts = { ...identity, expectedProjectPath };
      if (await existing(expectedProjectPath))
        return response({
          ...facts,
          status: "blocked",
          reasonCode: "destination_exists",
          reason: "工程目标路径已存在，请明确选择已有工程",
        });
      if (input.projectName === "Unverified")
        return response({
          ...facts,
          status: "unknown",
          reason: "尚未确认是否开始创建",
        });
      if (input.projectName === "QA_GI_387") {
        for (
          let i = 0;
          i < 120 && (await existing(process.env.QA_CREATE_GATE));
          i++
        )
          await new Promise((resolve) => setTimeout(resolve, 35));
      }
      await mkdir(expectedProjectPath);
      await writeFile(
        join(expectedProjectPath, "package.json"),
        JSON.stringify({
          creator: {
            version: input.template === "gi" ? "3.5.2" : input.version,
          },
        }),
      );
      const created = {
        ...facts,
        status: "created",
        creationReceiptId: input.requestId,
        version: input.version,
        projectPath: expectedProjectPath,
      };
      await writeFile(recordPath(input.requestId), JSON.stringify(created));
      if (input.projectName === "LostReply")
        throw new Error("建项确认已保存，样例回包丢失");
      if (["LateA", "RecoverB"].includes(input.projectName))
        return response({
          ...facts,
          status: "unknown",
          reason: "创建结果待核对",
        });
      return response(created);
    },
    async prepareCases(request) {
      await log("prepare", request);
      const sample = fixture.prepare.find(
        (item) => item.request.target.version === request.target.version,
      );
      return {
        ...sample.result,
        requestId: request.requestId,
        targetItemId: request.targetItemId,
        actualTarget: {
          actualVersion: request.target.version,
          projectPath: request.target.projectPath,
        },
      };
    },
    async preview() {
      throw new Error("这个样例不应触发预览");
    },
    async start() {
      throw new Error("这个样例不应提交构建");
    },
    async detail() {
      throw new Error("没有构建任务");
    },
    async list() {
      return [];
    },
    async stop() {},
    async shutdown() {},
  };
}
