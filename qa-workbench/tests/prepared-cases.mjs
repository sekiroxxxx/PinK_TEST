import { chooseChain, resumeCollection } from "./automation-navigation.mjs";
import assert from "node:assert/strict";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import electron from "electron";
import { _electron } from "playwright-core";

const root = await mkdtemp(join(tmpdir(), "qa-prepared-cases-"));
const plugins = join(root, "plugins"),
  fixture = join(plugins, "fixture");
await mkdir(fixture, { recursive: true });
await copyFile(
  join(import.meta.dirname, "fixtures/plugin.mjs"),
  join(fixture, "plugin.mjs"),
);
await writeFile(
  join(fixture, "qa-plugin.json"),
  JSON.stringify({ id: "fixture", entry: "plugin.mjs" }),
);
const packaged = process.env.QA_SMOKE_EXECUTABLE;
const app = await _electron.launch({
  executablePath: packaged || electron,
  args: packaged ? [] : [resolve(import.meta.dirname, "..")],
  env: {
    ...process.env,
    QA_DATA_DIR: join(root, "data"),
    QA_PLUGINS_DIR: plugins,
  },
});
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const label = (name) => page.getByLabel(name, { exact: true });
  async function openEditor() {
    await page.getByRole("button", { name: /自动化测试/ }).click();
    await chooseChain(page, "fixture:build");
  }
  async function save() {
    await button("保存个人集合").click();
    await page.waitForFunction(
      () =>
        !document.querySelector(".application").disabled &&
        !document.querySelector(".collection-editor .plain-fieldset").disabled,
    );
    return page.evaluate(
      async () => (await window.qa.bootstrap()).state.automationCollections[0],
    );
  }
  await openEditor();
  await label("目标版本").fill("blocked");
  await button("获取用例").click();
  await page.getByText("获取用例失败", { exact: true }).waitFor();
  await page.getByText(/fixture-target.*模拟目标不可用/).waitFor();
  await button("修改测试目标").click();
  assert(
    await page
      .locator(".automation-target-form")
      .evaluate((el) => el.contains(document.activeElement)),
  );
  await label("目标版本").fill("partial");
  assert.equal(
    await page.getByText("获取用例失败", { exact: true }).count(),
    0,
  );
  await button("获取用例").click();
  await page.getByText("部分用例已就绪", { exact: true }).waitFor();
  assert.equal(await label("游戏名称").inputValue(), "fixture-name");
  await button("清空本项取值").click();
  let saved = await save();
  assert.deepEqual(saved.collection.cases[0].parameters, {});
  assert.equal(saved.definitions.length, 2);
  const memberId = saved.collection.cases[0].instanceId;
  await page.reload();
  await openEditor();
  await resumeCollection(page, saved.collection.id);
  assert.equal(await label("游戏名称").count(), 0);
  const picker = label("本轮取值 · 补充参数");
  const groupOptions = () =>
    picker
      .locator("optgroup")
      .evaluateAll((groups) =>
        groups.map((group) => [
          group.label,
          Array.from(group.children, (option) => option.value),
        ]),
      );
  assert.deepEqual(await groupOptions(), [
    ["标记与命名", ["md5", "name"]],
    ["阅读布局", ["layout.columns"]],
    ["其他字段", ["useCurrentConfiguration"]],
  ]);
  await button("预览执行计划").click();
  await page
    .getByText("请选择字段或明确沿用当前配置", { exact: true })
    .waitFor();
  await picker.selectOption("layout.columns");
  await label("列数").fill("3");
  await picker.selectOption("name");
  await label("游戏名称").fill("edited");
  await picker.selectOption("md5");
  await label("MD5").selectOption("false");
  const memberForm = page.getByRole("group", { name: "本轮取值", exact: true });
  assert.deepEqual(
    await memberForm.locator(":scope > fieldset > legend").allTextContents(),
    ["标记与命名", "阅读布局"],
  );
  assert.deepEqual(
    await memberForm
      .getByRole("group", { name: "标记与命名", exact: true })
      .locator(".parameter-entry > .field > :is(input, select)")
      .evaluateAll((inputs) =>
        inputs.map((input) => input.getAttribute("aria-label")),
      ),
    ["MD5", "游戏名称"],
  );
  saved = await save();
  assert.deepEqual(saved.collection.cases[0].parameters, {
    "layout.columns": 3,
    name: "edited",
    md5: false,
  });
  await page.reload();
  await openEditor();
  await resumeCollection(page, saved.collection.id);
  assert.equal(
    await memberForm
      .getByRole("group", { name: "阅读布局", exact: true })
      .getByLabel("列数", { exact: true })
      .inputValue(),
    "3",
  );
  assert.equal(
    await memberForm
      .getByRole("group", { name: "标记与命名", exact: true })
      .getByLabel("MD5", { exact: true })
      .inputValue(),
    "false",
  );
  await button("预览执行计划").click();
  await page.getByText(/实际展开 1 · 计划提交 1/).waitFor();
  await button("返回调整").click();
  await button("移除 layout.columns").click();
  await button("移除 name").click();
  assert.equal(await label("MD5").inputValue(), "false");
  await label("本轮取值 · 补充参数").selectOption("useCurrentConfiguration");
  await button("预览执行计划").click();
  await page.getByText("沿用当前配置与字段选值互斥", { exact: true }).waitFor();
  await button("移除 useCurrentConfiguration").click();
  // The provenance is preserved when this draft is reused with a new runtime target.
  await button("更改目标").click();
  await label("目标版本").fill("another-version");
  saved = await save();
  await page.reload();
  await page.getByRole("button", { name: /自动化测试/ }).click();
  await button("集合与草稿").click();
  await button("用于测试").click();
  const round = page.getByRole("dialog", { name: "准备本轮测试" });
  await round.getByRole("button", { name: "选择范围" }).click();
  const includedMember = round.getByRole("checkbox").first();
  await includedMember.uncheck();
  assert.equal(await button("预览执行计划").isDisabled(), true);
  await includedMember.check();
  await button("仅调整本轮参数").click();
  assert.equal(
    await round.getByLabel("MD5", { exact: true }).inputValue(),
    "false",
  );
  await round.getByLabel("MD5", { exact: true }).selectOption("true");
  await button("取消本轮").click();
  await resumeCollection(page, saved.collection.id);
  assert.equal(await label("MD5").inputValue(), "false");
  assert.equal(await label("游戏名称").count(), 0);
  const countPreparations = () =>
    readFile(join(root, "data/plugins/fixture/preparations.log"), "utf8");
  assert.equal(await countPreparations(), "prepare\nprepare\n");
  await button("预览执行计划").click();
  await page.getByText(/实际展开 1 · 计划提交 1/).waitFor();
  assert.deepEqual(
    (await page.evaluate(() => window.qa.listTasks())).tasks,
    [],
  );
  await button("开始执行").click();
  const row = page.locator(".record-case-row");
  await row.locator("summary").first().click();
  await row
    .locator(".run-selected-values")
    .getByText("MD5", { exact: true })
    .waitFor();
  assert.deepEqual(
    await row.locator(".run-selected-values dd").allTextContents(),
    ["关闭"],
  );
  await row.getByText("MD5 原生参数 · 通过", { exact: true }).waitFor();
  await row.getByText("实际：关闭", { exact: true }).waitFor();
  await row.getByText("index.html 检查 · 通过", { exact: true }).waitFor();
  await row.getByText(/原生任务 mock-native-1/).waitFor();
  const { record } = await page.evaluate(() =>
    window.qa.taskDetail({ pluginId: "fixture", taskId: "fixture-task" }),
  );
  const { request } = record;
  assert.deepEqual(request.collection.cases[0].parameters, { md5: false });
  assert.equal(request.collection.cases[0].caseRevision, "r1");
  assert.equal(request.target.version, "another-version");
  assert.equal(request.definitions.length, 1);
  assert.equal(request.definitions[0].source.context.creatorVersion, "partial");
  assert.deepEqual(
    request.definitions[0].fieldGroups,
    saved.definitions[0].fieldGroups,
  );
  assert.equal(record.task.items[0].instanceId, memberId);
  assert.equal(record.task.items[0].checks[0].actual, false);
  assert.match(
    await page.evaluate(() =>
      window.qa.readArtifact(
        { pluginId: "fixture", taskId: "fixture-task" },
        "report",
      ),
    ),
    /模拟 Web Desktop 报告/,
  );
  for (const field of ["caseRevision", "definitions"]) {
    const invalid = structuredClone(request);
    if (field === "caseRevision")
      invalid.collection.cases[0].caseRevision = "stale";
    else delete invalid.definitions;
    await assert.rejects(
      page.evaluate((r) => window.qa.previewTask("fixture", r), invalid),
      /定义快照/,
    );
  }
  // Same saved values, without display metadata: same plan and ordinary editor.
  const ungrouped = structuredClone(request);
  delete ungrouped.definitions[0].fieldGroups;
  const plainPreview = await page.evaluate(
    (r) => window.qa.previewTask("fixture", r),
    ungrouped,
  );
  assert.equal(plainPreview.canStart, record.preview.canStart);
  assert.equal(
    plainPreview.plannedSubmissions,
    record.preview.plannedSubmissions,
  );
  assert.deepEqual(plainPreview.items, record.preview.items);
  await page.evaluate(async () => {
    const { state } = await window.qa.bootstrap();
    const s = state.automationCollections[0];
    const old = structuredClone(s);
    old.collection.id = "older-revision";
    old.collection.revision = "review-required";
    for (const definition of s.definitions) delete definition.fieldGroups;
    state.automationCollections.push(old);
    await window.qa.saveState(state, state.revision);
  });
  await page.reload();
  await openEditor();
  await resumeCollection(page, saved.collection.id);
  assert.deepEqual(await groupOptions(), []);
  assert.equal(await label("MD5").inputValue(), "false");
  await picker.selectOption("layout.columns");
  await label("列数").fill("2");
  await resumeCollection(page, "older-revision");
  await button("核对当前修订").click();
  const review = page.getByRole("dialog");
  assert.equal(
    await review
      .getByRole("group", { name: "标记与命名", exact: true })
      .getByLabel("MD5", { exact: true })
      .isDisabled(),
    true,
  );
  await review.getByRole("button", { name: "返回调整", exact: true }).click();
  await resumeCollection(page, saved.collection.id);
  assert.equal(await label("列数").inputValue(), "2");
  await button("更改目标").click();
  await label("目标版本").fill("throw");
  await button("获取用例").click();
  const notice = page.locator(".preparation-diagnostic[role=alert]");
  await notice.getByText(/模拟获取请求中断/).waitFor();
  const attempts = await countPreparations();
  await button("修改测试目标").click();
  await label("目标版本").fill("ready");
  await label("目标版本").fill("throw");
  assert.equal(await notice.count(), 0);
  assert.equal(await countPreparations(), attempts);
  await label("目标版本").fill("ready");
  await button("获取用例").click();
  await page.getByText("用例已就绪", { exact: true }).waitFor();
  assert.equal(await label("MD5").inputValue(), "false");
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      passed: true,
      plugin: "fixture",
      evidenceRoot: root,
      checked: [
        "prepare diagnostics",
        "failed request localized, target changes clear stale feedback, manual retry retains explicit false",
        "clear and reopen",
        "typed false",
        "exclusive current configuration",
        "one preview submission",
        "snapshot revision and source",
        "native task, artifact and report",
        "group and field order, ungrouped choices, offline reopen and revision review",
        "unchanged preview and legacy editor without fieldGroups",
      ],
    }),
  );
} finally {
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBoxSync = () => 1;
  });
  await app.close();
}
