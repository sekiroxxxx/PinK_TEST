import { chooseChain, resumeCollection } from "./automation-navigation.mjs";
import { _electron } from "playwright-core";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  copyFile,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const workbench = resolve(import.meta.dirname, "..");
const packaged = process.env.QA_SMOKE_EXECUTABLE;
const expectedPackagedPlugins = (process.env.QA_SMOKE_EXPECTED_PLUGINS || "")
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean)
  .sort();
const expectBundledNode = process.env.QA_SMOKE_EXPECT_BUNDLED_NODE === "1";
const root = await mkdtemp(join(tmpdir(), "qa-workbench-smoke-"));
const plugins = join(root, "plugins");
const evidence = join(root, "evidence.txt");
await mkdir(join(plugins, "fixture"), { recursive: true });
await writeFile(
  join(plugins, "fixture/qa-plugin.json"),
  '{"id":"fixture","entry":"plugin.mjs"}',
);
await copyFile(
  join(import.meta.dirname, "fixtures/plugin.mjs"),
  join(plugins, "fixture/plugin.mjs"),
);
await writeFile(evidence, "isolated smoke evidence");
const errors = [];
async function launch(withDevelopmentFlags = false) {
  const env = { ...process.env, QA_DATA_DIR: join(root, "data") };
  for (const key of [
    "ELECTRON_FORCE_IS_PACKAGED",
    "QA_DEV_URL",
    "QA_WEB_DEV_SERVICE",
    "QA_WEB_BRIDGE_INFO",
  ])
    delete env[key];
  if (packaged) {
    delete env.QA_PLUGINS_DIR;
    delete env.QA_AUTOMATION_NODE;
    if (withDevelopmentFlags) {
      env.QA_DEV_URL = "http://127.0.0.1:5187";
      env.QA_WEB_DEV_SERVICE = "1";
    }
  } else {
    env.QA_PLUGINS_DIR = plugins;
    env.QA_AUTOMATION_NODE = process.execPath;
  }
  const app = await _electron.launch({
    executablePath: packaged || (await import("electron")).default,
    args: packaged ? [] : [workbench],
    cwd: packaged ? root : undefined,
    env,
  });
  try {
    const page = await app.firstWindow();
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.getByRole("navigation", { name: "工作台导航" }).waitFor();
    if (packaged) {
      const runtime = await app.evaluate(({ app }) => ({
        packaged: app.isPackaged,
        appPath: app.getAppPath(),
        resources: process.resourcesPath,
      }));
      assert.equal(runtime.packaged, true);
      assert.equal(
        fileURLToPath(page.url()),
        join(runtime.appPath, "dist", "index.html"),
      );
      if (!withDevelopmentFlags) {
        const settings = await page.evaluate(() => window.qa.getSettings());
        assert.equal(
          settings.pluginsDirectory,
          join(runtime.resources, "plugins"),
        );
        const expectedNode = expectBundledNode
          ? join(
              runtime.resources,
              "runtime",
              process.platform === "win32" ? "node.exe" : "node",
            )
          : "";
        assert.equal(settings.nodePath, expectedNode);
      }
    }
    return { app, page };
  } catch (error) {
    await app.close();
    throw error;
  }
}
let app, page;
try {
  ({ app, page } = await launch());
  if (packaged) {
    const catalog = await page.evaluate(() => window.qa.plugins());
    assert.deepEqual(
      catalog.plugins.map(({ id }) => id).sort(),
      expectedPackagedPlugins,
    );
    assert.deepEqual(catalog.errors, []);
  }
  await page.evaluate(async () => {
    const { state } = await window.qa.bootstrap();
    state.projects = [{ id: "project", name: "隔离测试工程", description: "" }];
    state.environments = [
      {
        id: "environment",
        projectId: "project",
        name: "测试环境",
        version: "fixture",
        softwarePath: "",
        projectPath: "",
        materialsPath: "",
        notes: "",
      },
    ];
    state.selectedProjectId = "project";
    state.selectedEnvironmentId = "environment";
    state.mounts = [
      {
        id: "library",
        name: "人工链路集合",
        sourceName: "smoke fixture",
        content: {
          kind: "qa-test-content",
          schemaVersion: 1,
          id: "library",
          name: "人工链路集合",
          groups: [
            {
              id: "group",
              title: "分组",
              units: [
                {
                  id: "route",
                  title: "人工链路",
                  summary: "",
                  details: [],
                  stages: ["检查"],
                  steps: [
                    {
                      id: "step",
                      title: "初始检查",
                      action: "检查初态",
                      expected: "符合预期",
                    },
                  ],
                },
              ],
            },
          ],
        },
      },
    ];
    await window.qa.saveState(state, state.revision);
  });
  await page.reload();
  await page.getByRole("button", { name: /自己测试/ }).click();
  await page.getByRole("button", { name: "开始测试", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "开始测试", exact: true })
    .click();
  await page.getByRole("button", { name: "✓ 通过并继续", exact: true }).click();
  await page
    .getByRole("button", { name: "＋ 添加检查项", exact: true })
    .click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("名称", { exact: true }).fill("途中补充");
  await dialog.getByLabel("检查项操作").fill("补充操作");
  await dialog.getByLabel("检查项预期").fill("补充预期");
  await dialog.getByRole("button", { name: "添加", exact: true }).click();
  await page.getByRole("button", { name: "记录问题", exact: true }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("问题现象").fill("待复查问题");
  await dialog.getByLabel("复现操作 / 补充说明").fill("隔离 smoke");
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [path],
    });
  }, evidence);
  await dialog
    .getByRole("button", { name: "＋ 添加证据", exact: true })
    .click();
  await dialog
    .getByRole("button", { name: "移除证据：evidence.txt", exact: true })
    .waitFor();
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await page.getByRole("button", { name: "记录问题", exact: true }).click();
  dialog = page.getByRole("dialog");
  assert.equal(await dialog.getByLabel("问题现象").inputValue(), "待复查问题");
  await dialog.getByRole("checkbox").check();
  await dialog.getByRole("button", { name: /保存.*失败|保存问题/ }).click();
  await page.getByRole("button", { name: "结束整理", exact: true }).click();
  dialog = page.getByRole("dialog");
  await dialog
    .getByLabel("本次结论与后续事项")
    .fill("初始检查通过，补充项失败，问题待复查");
  await dialog.getByRole("button", { name: "保存并结束", exact: true }).click();
  const state = await page.evaluate(
    async () => (await window.qa.bootstrap()).state,
  );
  assert.equal(state.runs.length, 1);
  assert.equal(state.runs[0].items.length, 2);
  assert.equal(state.runs[0].items[0].status, "passed");
  assert.equal(state.runs[0].issues[0].attachments.length, 1);
  assert.ok(state.runs[0].finishedAt);
  assert.equal(state.mounts[0].content.groups[0].units[0].steps.length, 1);
  await page.locator('summary[aria-label="更多功能"]').click();
  await page.getByRole("button", { name: "备忘录", exact: true }).click();
  dialog = page.getByRole("dialog");
  await dialog
    .getByRole("button", { name: "＋ 新增条目", exact: true })
    .click();
  await dialog.getByLabel("备忘内容").fill("重构后的 QA 工具备忘");
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  const backup = join(root, "personal-backup.json");
  await app.evaluate(({ dialog }, path) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: path });
  }, backup);
  await page.locator("summary[aria-label='更多功能']").click();
  await page.getByRole("button", { name: "备份与恢复", exact: true }).click();
  dialog = page.getByRole("dialog");
  await dialog
    .getByRole("button", { name: "导出个人备份", exact: true })
    .click();
  await page.getByText("个人备份已保存", { exact: true }).first().waitFor();
  const exported = JSON.parse(await readFile(backup, "utf8"));
  assert.equal(exported.state.memo[0].text, "重构后的 QA 工具备忘");
  assert.equal(Object.keys(exported.files).length, 1);
  await dialog.getByRole("button", { name: "关闭弹窗", exact: true }).click();
  await page.evaluate(async () => {
    const { state } = await window.qa.bootstrap();
    state.memo = [];
    await window.qa.saveState(state, state.revision);
  });
  await page.reload();
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [path],
    });
    dialog.showMessageBox = async () => ({
      response: 1,
      checkboxChecked: false,
    });
  }, backup);
  await page.locator("summary[aria-label='更多功能']").click();
  await page.getByRole("button", { name: "备份与恢复", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "从备份恢复", exact: true })
    .click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  const restored = await page.evaluate(
    async () => (await window.qa.bootstrap()).state,
  );
  assert.equal(restored.memo[0].text, "重构后的 QA 工具备忘");
  assert.equal(
    await readFile(restored.runs[0].issues[0].attachments[0].path, "utf8"),
    "isolated smoke evidence",
  );
  if (packaged) {
    await page.locator("summary[aria-label='更多功能']").click();
    await page.getByRole("button", { name: "设置", exact: true }).click();
    const settings = page.getByRole("dialog");
    await settings.getByLabel("插件目录", { exact: true }).fill(plugins);
    await settings
      .getByRole("button", { name: "保存设置", exact: true })
      .click();
    await settings.waitFor({ state: "hidden" });
    const catalog = await page.evaluate(() => window.qa.plugins());
    assert.deepEqual(
      catalog.plugins.map(({ id }) => id),
      ["fixture"],
    );
    assert.deepEqual(catalog.errors, []);
  }
  await page.getByRole("button", { name: /自动化测试/ }).click();
  await chooseChain(page, "fixture:runtime");
  await page.getByRole("button", { name: "预览执行计划", exact: true }).click();
  await page.getByText(/实际展开 待确认/).waitFor();
  await chooseChain(page, "fixture:chain");
  await page
    .getByRole("checkbox", { name: "接口联调字段（模拟数据）", exact: true })
    .check();
  await page.getByRole("button", { name: "保存个人集合", exact: true }).click();
  await page.getByRole("button", { name: "切换集合", exact: true }).click();
  const personal = page
    .getByRole("heading", { name: "个人集合与草稿", exact: true })
    .locator("..");
  await personal.locator("details").first().locator("summary").click();
  await personal
    .getByRole("button", { name: "另存个人副本", exact: true })
    .first()
    .click();
  const collections = await page.evaluate(
    async () => (await window.qa.bootstrap()).state.automationCollections,
  );
  assert.equal(collections.length, 2);
  await resumeCollection(page, collections[0].collection.id);
  assert.notEqual(collections[0].collection.id, collections[1].collection.id);
  await page.getByRole("button", { name: "预览执行计划", exact: true }).click();
  await page.getByRole("button", { name: "开始执行", exact: true }).click();
  await page.getByRole("button", { name: "停止后续执行", exact: true }).click();
  await page
    .getByText("模拟数据：HTML 报告写入失败", { exact: true })
    .waitFor();
  await page.getByText("样例分项 · 失败", { exact: true }).waitFor();
  await page.getByRole("button", { name: "转人工补查", exact: true }).click();
  await page.getByRole("heading", { name: /人工补查/ }).waitFor();
  const followup = await page.evaluate(async () =>
    (await window.qa.bootstrap()).state.runs.find(
      (run) => run.automationSource,
    ),
  );
  assert.equal(followup.automationSource.itemId, "field-instance");
  assert.equal(followup.automationSource.pluginId, "fixture");
  await page.getByRole("button", { name: /查看原记录/ }).click();
  await page.getByText("样例分项 · 失败", { exact: true }).waitFor();
  await page.screenshot({ path: join(root, "automation.png") });
  await app.close();
  app = undefined;
  await rm(join(plugins, "fixture"), { recursive: true });
  if (!packaged) {
    await writeFile(
      join(root, "data/settings-v2.json"),
      "invalid optional backend settings",
    );
  }
  ({ app, page } = await launch(Boolean(packaged)));
  if (packaged) {
    const saved = await page.evaluate(() => window.qa.bootstrap());
    const catalog = await page.evaluate(() => window.qa.plugins());
    assert.equal(saved.state.runs[0].id, state.runs[0].id);
    assert.equal(saved.state.runs[0].issues[0].attachments.length, 1);
    assert.deepEqual(catalog.plugins, []);
    assert.deepEqual(catalog.errors, []);
  }
  await page.addInitScript(() => {
    const open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (...args) {
      if (sessionStorage.getItem("simulate-draft-read-error"))
        throw new Error("测试注入：无法读取草稿");
      return open.apply(this, args);
    };
  });
  await page.evaluate(() =>
    sessionStorage.setItem("simulate-draft-read-error", "1"),
  );
  await page.waitForFunction(() =>
    window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
  );
  await page.reload({ waitUntil: "domcontentloaded" });
  const retryDrafts = page.getByRole("button", { name: "重试读取草稿" });
  await retryDrafts.waitFor();
  await page.getByRole("button", { name: /自动化测试/ }).click();
  await page.getByRole("button", { name: "测试记录", exact: true }).click();
  await page
    .getByRole("button")
    .filter({ hasText: "我的接口联调链路" })
    .last()
    .click();
  await page.getByText("样例分项 · 失败", { exact: true }).waitFor();
  await page.evaluate(() =>
    sessionStorage.removeItem("simulate-draft-read-error"),
  );
  await retryDrafts.click();
  await retryDrafts.waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      passed: true,
      evidenceRoot: root,
      checks: [
        ...(packaged
          ? ["发布版加载包内页面", "设置加载外部插件", "重启后保留个人记录"]
          : []),
        "两个入口",
        "人工快照与途中补项",
        "问题与真实附件复制",
        "结束结论",
        "备忘录和带附件备份恢复",
        "个人自动化集合",
        "任务发起与停止",
        "人工补查关联执行实例",
        "报告失败保留结果",
        "移除插件后回看",
        "草稿读取失败仍可查看归档，重试恢复",
      ],
    }),
  );
} finally {
  if (app) await app.close();
}
