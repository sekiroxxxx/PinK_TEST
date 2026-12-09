import assert from "node:assert/strict";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import electron from "electron";
import { _electron } from "playwright-core";
import { chooseChain } from "./automation-navigation.mjs";

const temp = await mkdtemp(join(tmpdir(), "qa-creator-version-studio-"));
const plugins = join(temp, "plugins");
const plugin = join(plugins, "creator-build");
await mkdir(plugin, { recursive: true });
await copyFile(
  new URL(
    "../../contracts/automation/tests/fixtures/case-targets.mjs",
    import.meta.url,
  ),
  join(plugin, "case-targets.mjs"),
);
await writeFile(
  join(plugin, "qa-plugin.json"),
  JSON.stringify({ id: "creator-build", entry: "plugin.mjs" }),
);
const logPath = join(temp, "calls.ndjson");
const gatePath = join(temp, "prepare-b");
await writeFile(gatePath, "hold");
await writeFile(
  join(plugin, "plugin.mjs"),
  String.raw`
import { appendFile, mkdir, writeFile, access } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { caseTargetFixture } from "./case-targets.mjs";
const fixture = caseTargetFixture();
const build = fixture.descriptor.chains[0];
const projectPaths = ["/sample/A", "/sample/B"];
export async function createPlugin(context) {
  const id = "creator-build";
  const version = "1.0.0";
  const plans = new Map();
  const tasks = new Map();
  let prior;
  const log = (action, value) => appendFile(process.env.QA_VERSION_STUDIO_LOG, JSON.stringify({ action, value }) + "\n");
  return {
    describe: async () => ({
      ...fixture.descriptor, id, version, name: "Creator 多版本样例",
      chains: [
        build,
        { ...build, id: "connect", caseTargets: undefined, targetQueue: build.caseTargets,
          selectionMode: "target", setupActions: [{ id: "listCreators", title: "读取 Dashboard 版本", inputSchema: {type:"object"} }] },
      ],
    }),
    async setupAction(request) {
      await log("list", request);
      return {
        message: "已读取 Dashboard 两个版本",
        items: fixture.prepare.map(({ request: { target } }) => ({
          title: "Creator " + target.version,
          values: { version: target.version, creatorPath: target.creatorPath },
        })),
      };
    },
    async prepareCases(request) {
      await log("prepare", request);
      const { targetItemId, requestId, target } = request;
      const sample = fixture.prepare.find(({ request: item }) => item.target.version === target.version);
      if (target.projectPath === projectPaths[1]) {
        for (let i = 0; i < 160; i++) {
          try { await access(process.env.QA_VERSION_STUDIO_GATE); }
          catch { break; }
          await new Promise((resolve) => setTimeout(resolve, 35));
        }
      }
      const releasedTarget = prior
        ? { ...prior, state: "closed", processState: "closed" }
        : undefined;
      prior = { targetItemId, requestId };
      const sampleDefinition = sample.result.definitions[0];
      const definitions = [
        { ...sampleDefinition, source: { ...sampleDefinition.source,
           context: { ...sampleDefinition.source.context, platform: { categoryId: "native", platformId: "package" } } } },
        ...[
          ["wechatgame", "微信小游戏", "game", "appId", "应用 ID"],
          ["gi-preview", "场景预览", "gi", "sceneId", "场景 ID"],
        ].map(([platformId, title, categoryId, key, fieldTitle]) => ({
          ...sampleDefinition,
          id: platformId, title, groupScopes: [{id:platformId,title}],
          parameters: {type:"object", properties:{[key]: {title:fieldTitle, type:"string"}}},
          source: { ...sampleDefinition.source, context: { ...sampleDefinition.source.context,
            platform:{categoryId,platformId} } },
        })),
      ];
      return {
        ...sample.result, targetItemId, requestId, definitions,
        actualTarget: { actualVersion: target.version, projectPath: target.projectPath,
          state: "disconnected", ...(releasedTarget && { releasedTarget }) },
      };
    },
    async preview(request) {
      await log("preview", request);
      const id = randomUUID();
      const groups = request.collection.groups;
      const expectedItems = groups.flatMap((group) => group.members.map((member) => ({
        id: group.groupId + "-" + member.instanceId, targetItemId: group.targetItemId,
        groupId: group.groupId, instanceId: member.instanceId,
      })));
      const plan = { ...fixture.preview, id, pluginId: request.collection.pluginId,
        requestId: request.requestId, title: request.title, selectedCount: expectedItems.length,
        resolvedCount: expectedItems.length, plannedSubmissions: groups.length, expectedItems,
        groups: groups.map((group) => ({ groupId: group.groupId, targetItemId: group.targetItemId,
          status: "ready", plannedSubmissions: 1, title: group.title })),
        items: expectedItems.map((item) => ({...item, title: "预检通过", status:"ready"})),
      };
      plans.set(id, { request, plan });
      return plan;
    },
    async start(previewId) {
      await log("start", previewId);
      const { request, plan } = plans.get(previewId);
      const id = randomUUID();
      const rows = request.target.versionItems;
      const directory = join(context.outputDirectory, id);
      await mkdir(directory, { recursive: true });
      const groups = request.collection.groups.map((group) => ({
        groupId: group.groupId, title: group.title, targetItemId: group.targetItemId,
        status: "passed", nativeTasks: [{ id: "42", state: "success" }],
        evidence: [{ title: "同任务产物", path: group.targetItemId + "/report.txt" }],
      }));
      const items = plan.expectedItems.map((entry) => ({
        ...entry, caseId:"package", title:"示例平台", target:"package",
        status:"passed", checks:[], nativeTasks:[], evidence:[],
      }));
      const task = { ...fixture.task, id, pluginId: request.collection.pluginId,
        pluginVersion: version, chainId: request.chainId, requestId: request.requestId,
        collectionId: request.collection.id, title: request.title,
        requestedTarget: request.target, actualTarget: { versionItems: rows.map((row) => ({
          versionItemId: row.versionItemId, actualVersion:row.version, projectPath:row.projectPath,
          state:"finished", outcome:"passed", sessionState:"closed",
        })).reverse() },
        groups: [...groups].reverse(), items: [...items].reverse(),
      };
      const artifacts = groups.map((group) => ({
        id: "report-" + group.targetItemId, title: "版本产物", kind:"evidence", path:group.evidence[0].path,
      }));
      for (const artifact of artifacts) {
        const row = rows.find((target) => artifact.id === "report-" + target.versionItemId);
        await mkdir(join(directory, row.versionItemId), { recursive: true });
        await writeFile(join(directory, artifact.path), "证据 · " + row.version);
      }
      const record = { ...fixture.record, plugin:{ id:request.collection.pluginId, version, name:"Creator 多版本样例" },
        request, preview:plan, task, artifacts };
      await writeFile(join(directory, "task.json"), JSON.stringify(task));
      await writeFile(join(directory, "record.json"), JSON.stringify(record));
      tasks.set(id, {task, record, logs:""});
      return task;
    },
    async detail(id) { return tasks.get(id); },
    async list() { return [...tasks.values()].map(({task}) => task); },
    async stop() {},
    async shutdown() {},
  };
}
`,
);

const app = await _electron.launch({
  executablePath: electron,
  args: [resolve(import.meta.dirname, "..")],
  env: {
    ...process.env,
    QA_DATA_DIR: join(temp, "data"),
    QA_PLUGINS_DIR: plugins,
    QA_VERSION_STUDIO_LOG: logPath,
    QA_VERSION_STUDIO_GATE: gatePath,
  },
});
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const button = (scope, name) =>
    scope.getByRole("button", { name, exact: typeof name === "string" });
  const dialog = (name) => page.getByRole("dialog", { name, exact: true });
  const read = async () =>
    (await readFile(logPath, "utf8")).trim().split("\n").map(JSON.parse);
  await button(page, "自动化测试").click();
  await chooseChain(page, "creator-build:build");
  const studio = page.locator('[data-page="build-studio"]');
  const rail = studio.getByRole("region", { name: "本轮构建版本" });
  const openVersion = (pattern) => button(rail, pattern).click();
  await button(studio, "通过 Dashboard").click();
  await dialog("启动环境")
    .getByLabel("Dashboard 安装路径")
    .fill("/sample/Dashboard");
  await button(dialog("启动环境"), "保存环境").click();
  await button(studio, "开启 Dashboard").click();
  const picker = dialog("选择本轮构建版本");
  await picker.getByRole("checkbox", { name: /2.4.12/ }).check();
  await picker.getByRole("checkbox", { name: /3.8.7/ }).check();
  await button(picker, "加入本轮构建 · 2 项").click();
  await button(rail, /1.*Creator 2.4.12/).waitFor();
  await button(rail, /2.*Creator 3.8.7/).waitFor();
  const setProject = async (project) => {
    await button(studio, "选择工程").click();
    await dialog("本轮目标").getByLabel("工程目录").fill(project);
    await button(dialog("本轮目标"), "用于此版本").click();
  };
  const newGroup = async (name) => {
    await button(studio, "新组").click();
    const sheet = dialog("新建执行组");
    await sheet.getByLabel("名称").fill(name);
    await button(sheet, "确认").click();
  };
  await setProject("/sample/A");
  await button(studio, "获取此版本用例").click();
  await studio.getByText("用例已就绪，可以配置测试组合").waitFor();
  await newGroup("A 组合");
  await studio
    .getByRole("checkbox", { name: "选入compress", exact: true })
    .check();
  await button(
    studio.getByRole("group", { name: "compress", exact: true }),
    "关",
  ).click();
  const terminal = studio.getByRole("region", { name: "终端", exact: true });
  const application = studio.getByRole("region", { name: "应用", exact: true });
  const scenes = studio.getByRole("region", { name: "场景", exact: true });
  const packageButton = button(terminal, /示例平台.*1 组/);
  const category = (region, title) => button(region, new RegExp("^" + title));
  const foldVersions = button(rail, /^本轮版本/);
  const search = studio.getByLabel("查找平台、组合或字段", { exact: true });
  assert.equal(
    await category(terminal, "终端").getAttribute("aria-expanded"),
    "true",
  );
  assert.equal(
    await category(application, "应用").getAttribute("aria-expanded"),
    "false",
  );
  assert.equal(
    await category(scenes, "场景").getAttribute("aria-expanded"),
    "false",
  );
  await foldVersions.click();
  assert.equal(await foldVersions.getAttribute("aria-expanded"), "false");
  await rail.getByText("Creator 2.4.12 · A", { exact: true }).waitFor();
  assert.equal(await button(rail, "添加版本").count(), 0);
  await packageButton.waitFor();
  await studio.locator(".studio-directory").screenshot({
    path: join(temp, "creator-platform-groups-collapsed-versions.png"),
  });
  await foldVersions.click();
  await search.fill("应用 ID");
  await button(application, /应用 ID/).waitFor();
  assert.equal(
    await category(application, "应用").getAttribute("aria-expanded"),
    "true",
  );
  await search.clear();
  assert.equal(
    await category(application, "应用").getAttribute("aria-expanded"),
    "false",
  );
  await search.fill("不存在的平台");
  await studio.getByText("未找到匹配项", { exact: true }).waitFor();
  await studio.getByText("0 / 3 个平台", { exact: true }).waitFor();
  await search.clear();
  await category(application, "应用").click();
  await packageButton.click();
  assert.equal(await packageButton.getAttribute("aria-expanded"), "false");

  await button(rail, "添加版本").click();
  await picker.getByRole("checkbox", { name: /2.4.12/ }).check();
  await button(picker, "加入本轮构建 · 1 项").click();
  await openVersion(/3.*Creator 2.4.12/);
  await setProject("/sample/A-alt");
  await button(rail, /1.*Creator 2.4.12.*A$/).waitFor();
  await button(rail, /3.*Creator 2.4.12.*A-alt$/).waitFor();
  await button(rail, "移出此版本").click();
  await button(dialog("移出本轮版本"), "确认移出").click();
  await openVersion(/2.*Creator 3.8.7/);
  await setProject("/sample/B");
  await button(studio, "获取此版本用例").click();
  await button(rail, /2.*Creator 3.8.7.*正在获取用例/).waitFor();
  await openVersion(/1.*Creator 2.4.12/);
  await studio
    .getByRole("checkbox", { name: "选入compress", exact: true })
    .waitFor();
  assert.equal(
    await studio
      .getByRole("checkbox", { name: "选入compress", exact: true })
      .isChecked(),
    true,
  );
  const compress = studio.getByRole("group", { name: "compress", exact: true });
  await button(compress, "开").click();
  await button(compress, "关").click();
  await unlink(gatePath);
  await button(rail, /1.*Creator 2.4.12.*用例已就绪.*窗口已关闭/).waitFor();
  await page.screenshot({
    path: join(temp, "creator-version-preparation.png"),
    scale: "css",
  });
  await openVersion(/2.*Creator 3.8.7/);
  await newGroup("B 组合");
  await button(terminal, "B 组合").waitFor();
  assert.equal(await packageButton.getAttribute("aria-expanded"), "true");
  assert.equal(
    await category(application, "应用").getAttribute("aria-expanded"),
    "false",
  );
  await openVersion(/1.*Creator 2.4.12/);
  assert.equal(await packageButton.getAttribute("aria-expanded"), "false");
  assert.equal(
    await category(application, "应用").getAttribute("aria-expanded"),
    "true",
  );
  await openVersion(/2.*Creator 3.8.7/);
  await studio
    .getByRole("checkbox", { name: "选入format", exact: true })
    .check();
  await studio.getByLabel("format", { exact: true }).selectOption("zip");
  const prepared = (await read()).filter((e) => e.action === "prepare");
  assert.equal(prepared.length, 2);
  assert.notEqual(
    prepared[0].value.targetItemId,
    prepared[1].value.targetItemId,
  );
  assert.notEqual(prepared[0].value.requestId, prepared[1].value.requestId);
  assert.equal(
    (await read()).some((entry) => entry.action === "start"),
    false,
  );
  await button(studio, "另存为集合").click();
  await dialog("保存个人集合").getByLabel("名称").fill("多版本保存回看");
  await button(dialog("保存个人集合"), "确认").click();
  await dialog("保存个人集合").waitFor({ state: "hidden" });
  const saved = await page.evaluate(async () =>
    (await window.qa.bootstrap()).state.automationCollections.find(
      (entry) => entry.collection.title === "多版本保存回看",
    ),
  );
  assert.equal(saved.targetDrafts.length, 2);
  assert.equal(saved.caseTargets.itemsKey, "versionItems");
  await button(studio, "预览执行计划").click();
  const preview = studio.getByRole("region", { name: "执行器确认的计划" });
  await preview
    .getByRole("heading", { name: "1. Creator 2.4.12", exact: true })
    .waitFor();
  await preview
    .getByRole("heading", { name: "2. Creator 3.8.7", exact: true })
    .waitFor();
  const roundSummary = studio.getByRole("region", {
    name: "整轮清单",
    exact: true,
  });
  await roundSummary.getByText("2 个版本 · 2 组", { exact: true }).waitFor();
  await roundSummary.getByText("预计构建 2 次", { exact: true }).waitFor();
  assert.equal(
    await studio
      .locator(".studio-inspector")
      .getByText("此版本清单", { exact: true })
      .count(),
    0,
  );
  const request = (await read()).find(
    (entry) => entry.action === "preview",
  ).value;
  assert.deepEqual(
    request.targetDefinitions.map((d) => d.definitions[0].revision),
    ["revision-A", "revision-B"],
  );
  assert.deepEqual(
    request.collection.groups.map((group) => group.members[0].parameters),
    [{ compress: false }, { format: "zip" }],
  );
  await page.screenshot({
    path: join(temp, "creator-version-preview.png"),
    scale: "css",
  });
  await button(studio.locator(".studio-foot"), "开始执行").click();
  const task = page.locator('[data-page="automation-run"]');
  const versions = task.getByRole("region", { name: "本轮版本结果" });
  await button(versions, /2.*Creator 3.8.7/).click();
  await task.getByRole("heading", { name: /B 组合/, level: 3 }).waitFor();
  await task
    .getByText("Creator 构建任务 #42 · 成功", { exact: true })
    .waitFor();
  await button(task, "查看此组产物").click();
  await dialog("版本产物").getByText("证据 · 3.8.7").waitFor();
  await page.keyboard.press("Escape");
  await button(versions, /1.*Creator 2.4.12/).click();
  await task.getByRole("heading", { name: /A 组合/, level: 3 }).waitFor();
  await page.screenshot({
    path: join(temp, "creator-version-results.png"),
    scale: "css",
  });
  await button(task, "查看此组产物").click();
  await dialog("版本产物").getByText("证据 · 2.4.12").waitFor();
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      passed: true,
      temp,
      checks:
        "Dashboard multi-select, two zero-build preparations, edit A while B loads, independent close and ready states, persisted scopes, independent folds and search, full-round plan totals, and evidence for same native task ID after reversed result order",
    }),
  );
} catch (error) {
  const page = await app.firstWindow();
  console.error((await page.locator("body").innerText()).slice(-3000));
  throw error;
} finally {
  await app.close();
}
