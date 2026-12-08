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

const root = await mkdtemp(join(tmpdir(), "qa-execution-groups-"));
const plugins = join(root, "plugins"),
  pluginId = "group-fixture",
  fixture = join(plugins, pluginId);
await mkdir(fixture, { recursive: true });
await copyFile(
  join(import.meta.dirname, "fixtures/execution-groups.mjs"),
  join(fixture, "plugin.mjs"),
);
await writeFile(
  join(fixture, "qa-plugin.json"),
  JSON.stringify({ id: pluginId, entry: "plugin.mjs" }),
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
  page.on("pageerror", (e) => errors.push(e.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const label = (name) => page.getByLabel(name, { exact: true });
  const region = (name) => page.getByRole("region", { name, exact: true });
  const plan = (name) => region(name + " · 组合预览");
  const result = (name) => region(name + " · 组合结果");
  async function openEditor(chain) {
    await page.getByRole("button", { name: /自动化测试/ }).click();
    await chooseChain(page, pluginId + ":" + chain);
  }
  async function saved() {
    await button("保存个人集合").click();
    await page.waitForFunction(
      () =>
        !document.querySelector(".collection-editor .plain-fieldset").disabled,
    );
    return page.evaluate(
      async () => (await window.qa.bootstrap()).state.automationCollections[0],
    );
  }
  await openEditor("build");
  await button("获取用例").click();
  await button("将当前成员编为一组").click();
  await label("组合名称").fill("基线");
  await label("MD5").selectOption("false");
  await label("设计宽度").fill("960");
  const base = (await saved()).collection.groups[0];
  await button("复制组合").click();
  await label("组合名称").fill("对照");
  assert.equal(await label("MD5").inputValue(), "false");
  await label("MD5").selectOption("true");
  await button("上移组合").click();
  const snapshot = await saved(),
    [comparison, baseline] = snapshot.collection.groups;
  assert.deepEqual(snapshot.collection.cases, []);
  assert.deepEqual(baseline, base);
  assert.notEqual(comparison.groupId, baseline.groupId);
  assert.notEqual(
    comparison.members[0].instanceId,
    baseline.members[0].instanceId,
  );
  assert.equal(
    comparison.members[0].caseRevision,
    baseline.members[0].caseRevision,
  );
  assert.deepEqual(comparison.members[0].parameters, { md5: true, width: 960 });
  assert.deepEqual(baseline.members[0].parameters, { md5: false, width: 960 });

  await page.reload();
  await openEditor("build");
  await resumeCollection(page, snapshot.collection.id);
  await button("2. 基线（1 项）").click();
  await label("设计宽度").fill("961");
  await button("切换集合").click();
  const original = page.locator(
    '[data-collection-id="' + snapshot.collection.id + '"]',
  );
  await original.locator("summary").click();
  await original.getByRole("button", { name: "另存个人副本" }).click();
  const other = page
    .locator("article.automation-collection")
    .filter({ hasText: " · 副本" });
  await other.getByRole("button", { name: "继续编辑", exact: true }).click();
  assert.equal(await label("设计宽度").inputValue(), "960");
  await resumeCollection(page, snapshot.collection.id);
  assert.equal(await label("组合名称").inputValue(), "基线");
  assert.equal(await label("设计宽度").inputValue(), "961");
  await button("预览执行计划").click();
  await plan("基线").getByText("961", { exact: true }).waitFor();
  await plan("基线").getByRole("button", { name: "调整此组" }).click();
  assert.equal(await label("设计宽度").inputValue(), "961");
  await label("设计宽度").fill("960");
  await button("1. 对照（1 项）").click();
  await label("设计宽度").fill("0");
  await button("预览执行计划").click();
  await plan("对照").getByText("本组输入受阻").waitFor();
  await plan("对照").getByText("计划提交 待确认", { exact: true }).waitFor();
  await plan("基线")
    .getByText(/计划提交 1/)
    .waitFor();
  assert(await button("开始执行").isDisabled());
  await button("仅预览就绪组").click();
  await page.getByText(/实际展开 1 · 计划提交 1/).waitFor();
  await page.getByText("本次预览 1 / 2 个组合", { exact: true }).waitFor();
  await button("返回调整").click();
  assert.equal(await label("设计宽度").inputValue(), "0");
  await button("预览执行计划").click();
  await plan("对照").getByRole("button", { name: "定位受阻成员" }).click();
  assert.equal(await label("组合名称").inputValue(), "对照");
  await label("设计宽度").fill("960");
  await button("移除 md5").click();
  await button("预览执行计划").click();
  await plan("对照")
    .locator(".run-selected-values")
    .getByText("未选", { exact: true })
    .waitFor();
  await plan("基线")
    .locator(".run-selected-values")
    .getByText("关闭", { exact: true })
    .waitFor();
  await button("返回调整").click();
  await label("本轮取值 · 补充参数").selectOption("md5");
  await label("MD5").selectOption("true");
  await button("全选").click();
  assert.equal(await label("MD5").inputValue(), "true");
  await button("预览执行计划").click();
  await plan("对照")
    .getByText(/计划提交 1/)
    .waitFor();
  await page.getByText(/实际展开 2 · 计划提交 2/).waitFor();
  await button("开始执行").click();
  await result("基线")
    .getByText("原生任务 native-" + base.groupId + " · processing")
    .waitFor();
  assert.equal(
    await result("对照")
      .getByText(/原生任务/)
      .count(),
    0,
  );
  const ref = await page.evaluate(async () => {
    const { tasks } = await window.qa.listTasks();
    return { pluginId: tasks[0].pluginId, taskId: tasks[0].id };
  });
  await writeFile(
    join(root, "data/plugins", pluginId, ref.taskId + ".finish"),
    "ok",
  );
  await result("对照")
    .getByText("原生任务 native-" + comparison.groupId + " · success")
    .waitFor();
  for (const g of [comparison, baseline]) {
    const row = result(g.title);
    await row.getByText("MD5", { exact: true }).waitFor();
    await row
      .locator(".run-selected-values")
      .getByText(g.members[0].parameters.md5 ? "开启" : "关闭", { exact: true })
      .waitFor();
    await row.getByText("设计宽度", { exact: true }).waitFor();
    await row
      .locator(".run-selected-values")
      .getByText("960", { exact: true })
      .waitFor();
    await row.getByRole("button", { name: "查看组证据", exact: true }).click();
    const evidence = page.getByRole("dialog", { name: "组合证据文件" });
    await evidence
      .getByText("属于 " + g.title + " · " + g.groupId, { exact: true })
      .waitFor();
    await evidence.getByRole("button", { name: "关闭弹窗" }).click();
    await row.locator(".record-case-row > summary").click();
    await row.getByText("成员核验 · 通过", { exact: true }).waitFor();
  }
  const { record } = await page.evaluate(
    (ref) => window.qa.taskDetail(ref),
    ref,
  );
  assert.deepEqual(record.request.collection, snapshot.collection);
  assert.deepEqual(
    record.request.definitions.map((d) => d.id),
    ["web"],
  );
  assert.equal(record.preview.expectedItems.length, 2);
  assert.equal(record.task.items[0].groupId, baseline.groupId);

  await button("← 返回").click();
  await button("本集合运行历史").click();
  await page
    .locator("button.run-row")
    .getByText(snapshot.collection.title, { exact: true })
    .click();
  await result("对照").waitFor();
  await button("← 返回").click();
  await page.getByText("当前集合的记录", { exact: true }).waitFor();
  assert.equal(await page.locator("button.run-row").count(), 1);
  // One saved collection can be prepared with temporary inputs while its editor has another draft.
  await resumeCollection(page, snapshot.collection.id);
  await button("2. 基线（1 项）").click();
  await label("设计宽度").fill("961");
  await button("切换集合").click();
  await original.getByRole("button", { name: "用于测试", exact: true }).click();
  const preparation = page.getByRole("dialog", { name: "准备本轮测试" });
  await preparation.getByRole("button", { name: "预览执行计划" }).click();
  await plan("基线").getByText("960", { exact: true }).waitFor();
  await plan("基线").getByRole("button", { name: "调整此组" }).click();
  await preparation.getByLabel("设计宽度", { exact: true }).fill("962");
  await button("更改目标").click();
  await preparation.getByLabel("测试工程", { exact: true }).fill("工程 B");
  await button("选择范围").click();
  await preparation.getByRole("checkbox", { name: /对照/ }).uncheck();
  await button("预览执行计划").click();
  await plan("基线").getByText("962", { exact: true }).waitFor();
  assert.equal(await plan("对照").count(), 0);
  await button("返回调整").click();
  assert.equal(
    await preparation.getByLabel("测试工程", { exact: true }).inputValue(),
    "工程 B",
  );
  assert.equal(
    await preparation.getByLabel("设计宽度", { exact: true }).inputValue(),
    "962",
  );
  await button("预览执行计划").click();
  await button("开始执行").click();
  await result("基线").waitFor();
  const temporary = await page.evaluate(async () => {
    const { tasks } = await window.qa.listTasks();
    const task = tasks.find((t) => t.requestedTarget.projectPath === "工程 B");
    return { pluginId: task.pluginId, taskId: task.id };
  });
  await writeFile(
    join(root, "data/plugins", pluginId, temporary.taskId + ".finish"),
    "ok",
  );
  await result("基线")
    .getByText("原生任务 native-" + base.groupId + " · success")
    .waitFor();
  const round = await page.evaluate(
    async (ref) => (await window.qa.taskDetail(ref)).record,
    temporary,
  );
  assert.equal(round.request.target.projectPath, "工程 B");
  assert.deepEqual(
    round.request.collection.groups.map((g) => g.groupId),
    [base.groupId],
  );
  assert.equal(
    round.request.collection.groups[0].members[0].instanceId,
    base.members[0].instanceId,
  );
  assert.deepEqual(round.request.collection.groups[0].members[0].parameters, {
    md5: false,
    width: 962,
  });
  assert.deepEqual(
    round.request.definitions,
    snapshot.definitions.filter((d) => d.id === "web"),
  );
  assert.deepEqual(
    await page.evaluate(
      async (id) =>
        (await window.qa.bootstrap()).state.automationCollections.find(
          (s) => s.collection.id === id,
        ),
      snapshot.collection.id,
    ),
    snapshot,
  );
  await button("← 返回").click();
  await original.getByRole("button", { name: "用于测试" }).click();
  await button("预览执行计划").click();
  await plan("基线").getByText("960", { exact: true }).waitFor();
  await plan("对照").waitFor();
  await button("返回调整").click();
  await button("取消本轮").click();
  await original.getByRole("button", { name: "继续编辑", exact: true }).click();
  assert.equal(await label("设计宽度").inputValue(), "961");
  await page.reload();
  await openEditor("fixed");
  await button("新建执行组合").click();
  await label("组合名称").fill("无构建");
  await page.getByRole("checkbox", { name: "快捷键检查", exact: true }).check();
  await button("全选").click();
  const members = region("所选成员").locator("section[data-member-id]");
  assert.deepEqual(await members.locator("h4").allTextContents(), [
    "快捷键检查",
    "设置页检查",
  ]);
  await members
    .last()
    .getByRole("button", { name: "上移", exact: true })
    .click();
  assert.deepEqual(await members.locator("h4").allTextContents(), [
    "设置页检查",
    "快捷键检查",
  ]);
  await members
    .last()
    .getByRole("button", { name: "移除", exact: true })
    .click();
  await page.getByRole("checkbox", { name: "设置页检查", exact: true }).check();
  await button("预览执行计划").click();
  await plan("无构建").getByText("计划提交 0").waitFor();
  await button("开始执行").click();
  await result("无构建").waitFor();
  const fixedRef = await page.evaluate(async () => {
    const t = (await window.qa.listTasks()).tasks.find(
      (t) => t.chainId === "fixed",
    );
    return { pluginId: t.pluginId, taskId: t.id };
  });
  await writeFile(
    join(root, "data/plugins", pluginId, fixedRef.taskId + ".finish"),
    "missing",
  );
  await page.getByText(/结果不完整 · /).waitFor();
  await result("无构建")
    .getByText(/归档缺少计划执行项/)
    .waitFor();
  assert.equal(
    await result("无构建")
      .getByText(/原生任务/)
      .count(),
    0,
  );
  const incomplete = await page.evaluate(
    (ref) => window.qa.taskDetail(ref),
    fixedRef,
  );
  assert.equal(incomplete.task.outcome, "unknown");
  assert.equal(incomplete.record.task.outcome, "passed");
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      root,
      checks: [
        "create/scope/copy/reorder/save/reopen",
        "saved 960 / editor 961 / archived round 962, new target and entire-group scope",
        "unsaved width 961 and active baseline survive switching collections and preview return",
        "record detail returns to the same collection history",
        "explicit false and independent overrides",
        "blocked member and group correction",
        "live shared native task in second group",
        "reverse arrival, archive and group evidence",
        "each group opens its own artifact through the host",
        "zero-build, missing result, original record preserved",
      ],
      tasks: [ref, fixedRef],
    }),
  );
} finally {
  await app.close();
}
