import { chooseChain } from "./automation-navigation.mjs";
import assert from "node:assert/strict";
import {
  copyFile,
  unlink,
  mkdir,
  mkdtemp,
  readFile,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import electron from "electron";
import { _electron } from "playwright-core";
const temp = await mkdtemp(join(tmpdir(), "qa-studio-materials-")),
  pkgs = join(temp, "plugins");
for (const id of [
  "creator-build",
  "pink-build",
  "catalog-sample-1",
  "catalog-sample-2",
  "catalog-sample-3",
  "catalog-sample-4",
]) {
  const dir = join(pkgs, id);
  await mkdir(dir, { recursive: true });
  for (const name of ["build-studio.mjs", "execution-groups.mjs"])
    await copyFile(
      join(import.meta.dirname, "fixtures", name),
      join(dir, name),
    );
  await writeFile(
    join(dir, "qa-plugin.json"),
    JSON.stringify({ id, entry: "build-studio.mjs" }),
  );
}
const app = await _electron.launch({
  executablePath: electron,
  args: [resolve(import.meta.dirname, "..")],
  env: {
    ...process.env,
    QA_DATA_DIR: join(temp, "data"),
    QA_PLUGINS_DIR: pkgs,
  },
});
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const studio = page.locator(".build-studio"),
    dlg = (name) => page.getByRole("dialog", { name, exact: true }),
    button = (loc, name) => loc.getByRole("button", { name, exact: true }),
    label = (loc, name) => loc.getByLabel(name, { exact: true });
  const material = () =>
      studio.getByRole("button", { name: /^材料与工具/ }).click(),
    mat = dlg("材料与工具");
  async function log() {
    try {
      const contents = await readFile(
        join(temp, "data/plugins/creator-build/studio.ndjson"),
        "utf8",
      );
      return contents
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((x) => JSON.parse(x));
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
  }
  await page.getByRole("button", { name: /自动化测试/ }).click();
  await chooseChain(page, "creator-build:build");
  const firstEditor = studio.getByRole("region", { name: "构建编辑区" });
  await firstEditor.getByText("选择本轮启动方式", { exact: true }).waitFor();
  const env = dlg("启动环境");
  await button(firstEditor, "直接启动 Creator").click();
  await label(env, "Creator 安装路径").waitFor();
  assert.equal(await label(env, "Dashboard 安装路径").count(), 0);
  await button(env, "取消").click();
  await button(firstEditor, "通过 Dashboard").click();
  await label(env, "Dashboard 安装路径").waitFor();
  const offlinePath = join(temp, "offline-Dashboard.app");
  await app.evaluate(({ dialog }, file) => {
    dialog.showMessageBoxSync = () => 1;
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [file],
    });
  }, offlinePath);
  await button(env, "选择应用…").click();
  await page.waitForFunction(
    (path) =>
      document.querySelector('input[aria-label="Dashboard 安装路径"]')
        ?.value === path,
    offlinePath,
  );
  assert.equal(
    await label(env, "Dashboard 安装路径").inputValue(),
    offlinePath,
  );
  assert.equal(await label(env, "Creator 安装路径").count(), 0);
  await button(env, "保存环境").click();
  await button(studio, "选择本轮构建版本").waitFor();
  // A saved Dashboard path can open explicitly, or reopen the existing queue draft.
  await button(firstEditor, "开启 Dashboard").waitFor();
  await button(studio, "查看启动现场").click();
  await button(studio, "编排接入队列").click();
  const inlineQueue = studio.locator('[data-page="scene-queue"]');
  await button(inlineQueue, "添加待补项").click();
  assert.equal(await label(dlg("版本项"), "工程目录").inputValue(), "");
  await label(dlg("版本项"), "工程目录").fill("/legacy-project");
  await button(dlg("版本项"), "用于此版本项").click();
  await label(inlineQueue, "任务名称").fill("旧队列");
  await button(studio, "返回本轮").click();
  assert.deepEqual(await log(), []);
  await page.waitForFunction(() =>
    window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
  );
  // A real manual session can be started and resumed alongside the build draft.
  await page.evaluate(async (projectPath) => {
    const { state } = await window.qa.bootstrap();
    state.projects = [
      { id: "manual-project", name: "WebSmoke", description: "" },
    ];
    state.environments = [
      {
        id: "manual-env",
        projectId: "manual-project",
        name: "本地 Mac",
        version: "3.8.7",
        softwarePath: "",
        projectPath,
        materialsPath: "",
        notes: "",
      },
    ];
    state.selectedProjectId = "manual-project";
    state.selectedEnvironmentId = "manual-env";
    await window.qa.saveState(state, state.revision);
  }, temp);
  // Restore drafts from the version that exposed a manual platform filter.
  await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open("qa-workbench-architecture-v3");
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction("drafts", "readwrite");
          const drafts = tx.objectStore("drafts");
          const roundKey = "build-round:creator-build:build:v2";
          const previous = drafts.get(roundKey);
          previous.onsuccess = () => {
            const row = previous.result;
            row.value.target.platformIds = ["web-desktop"];
            drafts.put(row, roundKey);
          };
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
        request.onerror = () => reject(request.error);
      }),
  );
  await page.reload({ waitUntil: "domcontentloaded", timeout: 10000 });
  await page.getByRole("button", { name: /自动化测试/ }).click();
  await chooseChain(page, "creator-build:build");
  const chooseBuildVersion = button(studio, "选择本轮构建版本");
  await chooseBuildVersion.waitFor();
  assert.equal(
    await studio
      .locator(".studio-target-summary dd")
      .first()
      .getAttribute("title"),
    offlinePath,
  );
  assert.deepEqual(await log(), []);
  const versions = dlg("选择本轮构建版本");
  const panel = studio.getByRole("region", { name: "Dashboard 启动面板" });
  const dashboardSelection = inlineQueue.getByRole("region", {
    name: "选择接入版本",
    exact: true,
  });
  await button(firstEditor, "开启 Dashboard").click();
  await panel
    .getByRole("alert")
    .getByText(/当前实例由其他会话持有/)
    .waitFor();
  assert.equal(await dashboardSelection.count(), 0);
  await button(studio, "返回本轮").click();
  await button(studio, "更改环境").click();
  assert.equal(
    await label(env, "Dashboard 安装路径").inputValue(),
    offlinePath,
  );
  await button(env, "保存环境").click();
  assert.equal((await log()).length, 1);
  await button(firstEditor, "重试开启 Dashboard").click();
  await panel.getByText(/上次读取/).waitFor();
  await button(studio, "编排接入队列").click();
  await dashboardSelection
    .getByRole("checkbox", { name: /Creator 3.8.7/ })
    .waitFor();
  await dashboardSelection
    .getByRole("checkbox", { name: /Creator 3.8.8/ })
    .waitFor();
  assert.equal(await button(inlineQueue, "添加版本").count(), 0);
  assert.equal(await panel.getByText(/目标工程/).count(), 0);
  assert.equal(await page.getByRole("dialog").count(), 0);
  await button(studio, "返回本轮").click();
  await chooseBuildVersion.click();
  await versions.getByRole("radio", { name: /Creator 3.8.8/ }).check();
  const supportedVersion = versions.getByRole("radio", {
    name: /Creator 3.8.7/,
  });
  await supportedVersion.check();
  assert.equal(await versions.getByRole("radio", { checked: true }).count(), 1);
  assert.equal(await button(versions, "加入队列").count(), 0);
  await versions.screenshot({
    path: join(temp, "dashboard-build-version.png"),
  });
  await button(versions, "用于本轮构建").click();
  await versions.waitFor({ state: "hidden" });
  const launches = await log();
  assert.deepEqual(
    launches.map((x) => [x.data.chainId, x.data.actionId, x.data.input]),
    [
      ["connect", "listCreators", { dashboardPath: offlinePath }],
      ["connect", "listCreators", { dashboardPath: offlinePath }],
    ],
  );
  await button(studio, "选择工程").click();
  const project = dlg("本轮目标");
  assert.equal(await label(project, "工程目录").inputValue(), "");
  await label(project, "工程目录").fill(temp);
  await button(project, "用于本轮").click();
  const file = join(temp, "agconnect-services.json");
  await writeFile(file, "{}");
  await material();
  await label(mat, "华为 AGC 服务配置文件").fill(file);
  await button(mat, "取消").click();
  await material();
  assert.equal(await label(mat, "华为 AGC 服务配置文件").inputValue(), "");
  await label(mat, "华为 AGC 服务配置文件").fill(file);
  await label(mat, "允许替换未通过校验的 AGC 配置").check();
  await button(mat, "用于本轮").click();
  assert.deepEqual(
    (await log()).map((x) => x.action),
    ["setup", "setup"],
  );
  await material();
  await button(mat, "Android 工具路径").click();
  await label(mat, "Android SDK 目录").fill(temp);
  await label(mat, "Android NDK 目录").fill(join(temp, "missing-ndk"));
  await button(mat, "应用到 Creator 并回读").click();
  await mat.getByText("NDK 不可用", { exact: true }).waitFor();
  await button(mat, "关闭").click();
  const applied = (await log()).at(-1).data;
  assert.equal(applied.actionId, "configureAndroidTools");
  assert.equal(applied.input.sdkPath, temp);
  assert.equal(applied.input.creatorPath, electron);
  const buildProgress = studio.getByRole("region", { name: "当前阶段工作区" });
  const prepareGate = join(temp, "data/plugins/creator-build/hold-prepare");
  await buildProgress
    .getByText("等待通过 Dashboard 接入 Creator", { exact: true })
    .waitFor();
  assert.equal(
    await button(
      studio.getByRole("region", { name: "构建编辑区" }),
      "载入已有集合",
    ).count(),
    0,
  );
  await writeFile(prepareGate, "hold");
  await button(studio, "接入并获取用例").click();
  await buildProgress
    .getByText("正在接入并获取用例", { exact: true })
    .waitFor();
  await buildProgress
    .getByText("等待执行器回报接入结果和 Builder 用例目录")
    .waitFor();
  await buildProgress.getByText(/检查结果会随用例目录一起返回/).waitFor();
  await page.screenshot({
    path: join(temp, "creator-preparation-progress.png"),
    scale: "css",
  });
  await unlink(prepareGate);
  await label(studio, "选入设计宽度").waitFor();
  await buildProgress.getByText("用例已就绪，可以配置测试组合").waitFor();
  await buildProgress
    .getByText(/已读取 Builder 配置.*Builder UI 3.8.7.*Builder Web 1.1.0/)
    .waitFor();
  const prepared = (await log()).find((x) => x.action === "prepare");
  assert.equal(prepared.data.target.agcServiceConfigPath, file);
  assert.deepEqual(prepared.data.target.platformIds, []);
  await button(studio, "查看启动现场").click();
  await panel.getByText("实际工程 · actual-builder-project").waitFor();
  await panel.getByText("已断开连接", { exact: true }).waitFor();
  await button(studio, "返回本轮").click();
  const gate = join(temp, "data/plugins/creator-build/hold-prepare");
  await writeFile(gate, "hold");
  await button(studio, "重新读取").click();
  await page
    .getByRole("navigation", { name: "工作台导航" })
    .getByRole("button", { name: "自己测试" })
    .click();
  await unlink(gate);
  await studio
    .locator(".studio-layout[aria-busy=false]")
    .waitFor({ state: "attached" });
  await page
    .getByRole("heading", { name: "带着一条链路，或直接开始" })
    .waitFor();
  await page
    .getByRole("navigation", { name: "工作台导航" })
    .getByRole("button", { name: "自动化测试" })
    .click();
  await button(studio, "新组").click();
  const ng = dlg("新建执行组");
  await label(ng, "名称").fill("基线");
  await button(ng, "确认").click();
  await label(studio, "选入设计宽度").check();
  await label(studio, "设计宽度").fill("960");
  await label(studio, "选入MD5").check();
  await button(
    studio.getByRole("group", { name: "MD5", exact: true }),
    "关",
  ).click();
  await button(studio, "另存为集合").click();
  const save = dlg("保存个人集合");
  await label(save, "名称").fill("双组回归");
  await button(save, "确认").click();
  await save.waitFor({ state: "hidden" });
  await label(studio, "设计宽度").fill("962");
  await button(studio, "载入已有集合").click();
  await button(dlg("载入用例集合"), "追加到本轮").click();
  const units = studio.locator(".studio-unit");
  assert.equal(await units.count(), 2);
  assert.match(await units.first().textContent(), /本轮临时/);
  assert.match(await units.last().textContent(), /来自 双组回归/);
  const dock = page.getByRole("navigation", { name: "工作台导航" });
  await button(dock, "自己测试").click();
  await page.screenshot({
    path: join(temp, "compact-manual.png"),
    scale: "css",
  });
  await button(page, "空白开始").click();
  await button(dlg("准备本轮测试"), "开始测试").click();
  await button(page, "＋ 添加检查项").click();
  const addCheck = dlg("添加检查项");
  await label(addCheck, "名称").fill("核对首场景");
  await label(addCheck, "检查项操作").fill("打开预览");
  await label(addCheck, "检查项预期").fill("首场景显示正常");
  await button(addCheck, "添加").click();
  await button(dock, "自动化测试").click();
  const groupButtons = studio.locator(".studio-groupbar button[aria-pressed]");
  await groupButtons.nth(1).click();
  assert.equal(await label(studio, "设计宽度").inputValue(), "960");
  await label(studio, "设计宽度").fill("961");
  await button(dock, "自己测试").click();
  await page.getByText("核对首场景", { exact: true }).first().waitFor();
  await button(page, "✓ 通过并继续").click();
  await button(dock, "自动化测试").click();
  assert.equal(await label(studio, "设计宽度").inputValue(), "961");
  assert.equal(await groupButtons.nth(1).getAttribute("aria-pressed"), "true");
  const studioBounds = await studio.boundingBox();
  assert.ok(studioBounds.y < 5);
  const layoutOrder = await studio.evaluate((el) =>
    [".studio-groupbar", ".studio-config-card", ".studio-source"].map(
      (sel) => el.querySelector(sel).getBoundingClientRect().y,
    ),
  );
  assert.deepEqual(
    layoutOrder,
    [...layoutOrder].sort((a, b) => a - b),
  );
  assert.equal(await studio.locator('[data-page="scene-queue"]').count(), 0);
  await button(studio, "组合对照").click();
  const comparison = studio.getByRole("region", {
    name: "组合对照",
    exact: true,
  });
  const table = comparison.getByRole("table");
  await table.getByRole("rowheader", { name: /设计宽度/ }).waitFor();
  const toolbar = table.getByRole("columnheader");
  assert.equal(await toolbar.count(), 3);
  await label(comparison, "基线组合").selectOption({ index: 1 });
  assert.match(await toolbar.nth(1).innerText(), /^2\./);
  await label(comparison, "查找字段名称或标识").fill("md5");
  await comparison.getByText(/当前筛选没有差异/).waitFor();
  await comparison.getByRole("checkbox", { name: "只看差异" }).uncheck();
  await table.getByRole("rowheader", { name: /MD5/ }).waitFor();
  assert.equal(
    await table.getByText(/^(关|关闭)$/, { exact: true }).count(),
    2,
  );
  await page.screenshot({
    path: join(temp, "creator-field-comparison.png"),
    scale: "css",
  });
  await button(comparison, "返回配置").click();
  await comparison.waitFor({ state: "hidden" });
  assert.equal(await label(studio, "设计宽度").inputValue(), "961");
  assert.equal(await groupButtons.nth(1).getAttribute("aria-pressed"), "true");

  if (await panel.isVisible()) await button(studio, "返回本轮").click();
  await studio
    .locator(".studio-inspector-scroll")
    .evaluate((el) => (el.scrollTop = 0));
  await page.screenshot({
    path: join(temp, "compact-workspace.png"),
    scale: "css",
  });
  await button(studio, "切换业务链路").click();
  const selector = dlg("切换业务链路");
  assert.equal(
    await selector.locator(".chain-picker-results section").count(),
    6,
  );
  assert.equal(await selector.locator("[data-chain]").count(), 10);
  await page.screenshot({
    path: join(temp, "compact-expanded-catalog.png"),
    scale: "css",
  });
  await label(selector, "搜索执行器或业务链路").fill("pink-build");
  assert.equal(await selector.locator("[data-chain]").count(), 1);
  await page.screenshot({
    path: join(temp, "compact-catalog.png"),
    scale: "css",
  });
  await label(selector, "搜索执行器或业务链路").fill(
    "catalog-sample-2 inspect",
  );
  // Search is keyword based; two matching words may refer to the plugin and route separately.
  await label(selector, "搜索执行器或业务链路").press("Enter");
  await page.locator(".collection-editor").waitFor();
  await chooseChain(page, "creator-build:build");
  assert.equal(await label(studio, "设计宽度").inputValue(), "961");
  await page.waitForFunction(() =>
    window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
  );
  await page.reload({ waitUntil: "domcontentloaded" });
  await label(studio, "设计宽度").waitFor();
  assert.equal(await label(studio, "设计宽度").inputValue(), "961");
  assert.equal(await groupButtons.nth(1).getAttribute("aria-pressed"), "true");
  assert.match(await chooseBuildVersion.innerText(), /3.8.7/);
  await label(studio, "设计宽度").fill("960");
  await button(studio, "更换工程").click();
  await label(project, "工程目录").fill(join(temp, "project-B"));
  await button(project, "用于本轮").click();
  await button(studio, "预览执行计划").click();
  await studio.getByText(/用例取自/).waitFor();
  const req = (await log()).filter((x) => x.action === "preview").at(-1).data;
  assert.deepEqual(req.target.platformIds, []);
  assert.deepEqual(
    (await log())
      .filter((x) => x.action === "prepare")
      .map((x) => x.data.target.platformIds),
    [[], []],
  );
  assert.equal(req.target.agcServiceConfigPath, file);
  assert.equal(req.target.replaceAgcServiceConfig, undefined);
  assert.equal(req.collection.groups.length, 2);
  assert.equal(req.collection.groups[0].members[0].parameters.width, 962);
  assert.equal(req.collection.groups[1].members[0].parameters.width, 960);
  const layout = await studio.evaluate((el) =>
    Object.fromEntries(
      ["directory", "editor", "inspector"].map((k) => {
        const r = el.querySelector(".studio-" + k).getBoundingClientRect();
        return [k, { x: r.x, y: r.y, right: r.right }];
      }),
    ),
  );
  assert.ok(
    layout.directory.right <= layout.editor.x + 1 &&
      layout.editor.right <= layout.inspector.x + 1,
  );
  await button(studio.locator(".studio-foot"), "开始执行").click();
  const monitor = page.locator(".studio-run-monitor");
  await page
    .getByRole("region", { name: "当前阶段工作区" })
    .getByText("执行构建", { exact: true })
    .waitFor();
  await page
    .getByRole("region", { name: "Dashboard 启动面板" })
    .getByText("实际工程 · verified-build")
    .waitFor();
  await button(monitor, "停止后续执行").click();
  await button(monitor, "等待收尾…").waitFor();
  const stoppedBuild = (await log()).find((x) => x.action === "stop");
  assert.ok(stoppedBuild?.data);
  await writeFile(
    join(temp, "data/plugins/creator-build", stoppedBuild.data + ".finish"),
    "",
  );
  await button(page, "导出本轮记录").waitFor();
  await button(page, "← 返回").click();
  await chooseChain(page, "pink-build:build");
  await material();
  await label(mat, "材料清单位置").fill(join(temp, "private-materials.json"));
  await button(mat, "用于本轮").click();
  await material();
  assert.equal(
    await label(mat, "材料清单位置").inputValue(),
    join(temp, "private-materials.json"),
  );
  await button(mat, "取消").click();
  await button(studio, "切换业务链路").click();
  assert.equal(
    await dlg("切换业务链路")
      .locator('[data-chain="creator-build:connect"]')
      .count(),
    0,
  );
  await page.keyboard.press("Escape");
  await chooseChain(page, "creator-build:build");
  assert.equal(await button(studio, "集合与草稿").count(), 0);
  await button(studio, "查看启动现场").click();
  await button(studio, "编排接入队列").click();
  const legacyRow = inlineQueue.locator(".studio-queue-item").first();
  await button(legacyRow, "编辑").click();
  await label(dlg("版本项"), "工程目录").fill("/changed-project");
  await button(dlg("版本项"), "用于此版本项").click();
  await legacyRow.getByText("/changed-project").waitFor();
  await inlineQueue.getByText("/changed-project").waitFor();
  const buildRequestsBeforeQueue = (await log()).filter(
    (x) =>
      x.action === "prepare" ||
      (x.action === "preview" && x.data.chainId === "build"),
  ).length;
  await button(studio, "开启 Dashboard").click();
  await panel.getByText(/上次读取/).waitFor();
  const queuePicker = dashboardSelection;
  const lookupsBeforePick = (await log()).length;
  await queuePicker.getByRole("checkbox", { name: /Creator 3.8.8/ }).check();
  await queuePicker.getByRole("checkbox", { name: /Creator 3.8.7/ }).check();
  assert.equal(await button(queuePicker, "用于本轮构建").count(), 0);
  await queuePicker.screenshot({
    path: join(temp, "dashboard-queue-picker.png"),
  });
  await button(queuePicker, "加入队列 · 2 项").click();
  assert.equal((await log()).length, lookupsBeforePick);
  const rows = inlineQueue.locator(".studio-queue-item");
  assert.equal(await rows.count(), 3);
  await rows.nth(1).getByText(/3.8.8/).waitFor();
  await rows.nth(2).getByText(/3.8.7/).waitFor();
  await button(rows.nth(2), "前移").click();
  await rows.nth(1).getByText(/3.8.7/).waitFor();
  const item = dlg("版本项");
  await button(rows.nth(1), "编辑").click();
  assert.equal(await label(item, "工程目录").inputValue(), "");
  await label(item, "工程目录").fill("/projects/WebSmoke");
  await button(item, "用于此版本项").click();
  await button(inlineQueue, "预览接入队列").click();
  await inlineQueue
    .getByText(/样例执行器：版本项缺少安装或工程/)
    .first()
    .waitFor();
  assert.equal(await button(inlineQueue, "开始接入").isDisabled(), true);
  const queueReq = (await log()).at(-1).data;
  assert.equal(queueReq.target.versionItems[1].creatorPath, electron);
  assert.equal(queueReq.target.versionItems[1].launchMode, "dashboard");
  assert.equal(
    new Set(queueReq.target.versionItems.map((r) => r.versionItemId)).size,
    3,
  );
  await button(inlineQueue, "返回调整").click();
  await button(rows.first(), "移出").click();
  await button(rows.nth(1), "编辑").click();
  assert.equal(await label(item, "工程目录").inputValue(), "");
  await label(item, "工程目录").fill("/projects/next-game");
  await button(item, "用于此版本项").click();
  await button(studio, "返回本轮").click();
  assert.match(await chooseBuildVersion.innerText(), /3.8.7/);
  assert.match(await button(studio, "更换工程").innerText(), /project-B/);
  await button(studio, "查看启动现场").click();
  await button(rows.nth(1), "前移").click();
  await rows.first().getByText("/projects/next-game").waitFor();
  await button(rows.first(), "后移").click();
  await rows.first().getByText("/projects/WebSmoke").waitFor();
  await button(inlineQueue, "预览接入队列").click();
  await inlineQueue.getByText("队列已就绪", { exact: true }).waitFor();
  await button(inlineQueue, "开始接入").click();
  await button(studio, "查看刚启动的接入任务").waitFor();
  assert.equal(
    (await log()).filter(
      (x) =>
        x.action === "prepare" ||
        (x.action === "preview" && x.data.chainId === "build"),
    ).length,
    buildRequestsBeforeQueue,
  );
  assert.equal(
    (await log()).filter((x) => x.action === "preview").at(-1).data.collection
      .cases.length,
    0,
  );
  const runningQueue = panel
    .locator("section")
    .filter({ has: page.getByRole("button", { name: /接入队列 · 旧队列/ }) });
  const queueRows = runningQueue.getByRole("listitem");
  await queueRows.first().getByText("实际工程 · verified-game").waitFor();
  assert.equal(await queueRows.first().getAttribute("aria-current"), "step");
  await queueRows
    .first()
    .getByText("当前版本项 · 1 / 2", { exact: true })
    .waitFor();
  await queueRows
    .first()
    .locator(".queue-next-item")
    .getByText("Creator 3.8.8")
    .waitFor();
  await queueRows.nth(1).getByText("目标工程 · next-game").waitFor();
  assert.equal(
    await queueRows
      .nth(1)
      .getByText(/^实际工程 ·/)
      .count(),
    0,
  );
  await queueRows.first().getByText("实际工程 · verified-game").click();
  await queueRows
    .first()
    .getByText("/projects/verified-game", { exact: true })
    .waitFor();
  await queueRows.first().getByText("实际工程 · verified-game").click();
  if (!(await panel.isVisible())) await button(studio, "查看启动现场").click();
  await panel.getByText(/上次读取/).waitFor();
  await button(runningQueue, "交给 QA").click();
  await runningQueue.getByText(/等待明确继续/).waitFor();
  assert.equal(await queueRows.first().getAttribute("aria-current"), "step");
  await runningQueue.screenshot({
    path: join(temp, "dashboard-queue-paused.png"),
  });
  await button(runningQueue, "继续队列").click();
  await runningQueue.getByText("实际工程 · next-game").waitFor();
  await queueRows
    .nth(1)
    .getByText("当前版本项 · 2 / 2", { exact: true })
    .waitFor();
  assert.equal(await queueRows.first().getAttribute("aria-current"), null);
  assert.equal(
    await runningQueue.getByText("下一项", { exact: true }).count(),
    0,
  );
  assert.equal(
    (await log()).filter((x) => x.action === "queue-action").length,
    2,
  );
  await runningQueue.screenshot({ path: join(temp, "dashboard-queue.png") });
  await button(runningQueue, "结束本轮").click();
  await runningQueue.getByText(/停止派发，正在收尾/).waitFor();
  assert.equal(await button(runningQueue, "继续队列").count(), 0);
  await panel.screenshot({ path: join(temp, "dashboard-panel.png") });
  await page.setViewportSize({ width: 580, height: 780 });
  await studio.getByRole("button", { name: /^启动与本轮/ }).click();
  if (!(await panel.isVisible())) await button(studio, "查看启动现场").click();
  await panel.waitFor({ state: "visible" });
  await button(studio, "返回本轮").click();
  await button(studio, "目录").click();
  await page.setViewportSize({ width: 1320, height: 900 });

  await button(page, "自己测试").click();
  await button(page, "自动化测试").click();
  assert.equal(await units.count(), 2);
  await button(studio, "另存为集合").click();
  await label(save, "名称").fill("双组保存边界");
  await button(save, "确认").click();
  await save.waitFor({ state: "hidden" });
  await button(studio, "管理个人集合").click();
  const personal = studio
    .locator(".automation-collection")
    .filter({ hasText: "双组保存边界" });
  await button(personal, "继续编辑").click();
  await units.first().getByRole("checkbox").uncheck();
  await button(studio, "保存个人集合").click();
  await button(save, "确认").click();
  await save.waitFor({ state: "hidden" });
  const persisted = () =>
    page.evaluate(
      async () =>
        (await window.qa.bootstrap()).state.automationCollections.find(
          (v) => v.collection.title === "双组保存边界",
        ).collection.groups,
    );
  const savedGroups = await persisted();
  assert.equal(savedGroups.length, 2);
  await button(studio, "预览执行计划").click();
  await studio.getByRole("heading", { name: "执行器确认的计划" }).waitFor();
  assert.deepEqual(
    (await log()).at(-1).data.collection.groups.map((g) => g.groupId),
    [savedGroups[1].groupId],
  );
  await button(studio, "返回调整").click();
  await units.first().locator("summary").click();
  await button(units.first(), "从集合移除").click();
  assert.equal((await persisted()).length, 2);
  await button(studio, "保存个人集合").click();
  await button(save, "确认").click();
  await save.waitFor({ state: "hidden" });
  assert.equal((await persisted()).length, 1);
  await page.setViewportSize({ width: 580, height: 780 });
  await button(studio, "目录").click();
  await studio.locator(".studio-directory").waitFor();
  await button(studio, "配置").click();
  await studio.locator(".studio-editor").waitFor();
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
    true,
  );
  await page.setViewportSize({ width: 1320, height: 900 });
  await button(studio, "更改环境").click();
  await button(env, "直接启动 Creator").click();
  await label(env, "Creator 安装路径").fill("/fixture/Creator-3.8.9");
  await label(env, "Creator 版本").fill("3.8.9");
  await button(env, "保存环境").click();
  await studio
    .locator(".studio-target-summary")
    .getByText("3.8.9", { exact: true })
    .waitFor();
  await button(studio, "集合与草稿").click();
  await button(studio, "查看全部链路").click();
  await page.locator('[data-round="creator-build:build"]').click();
  assert.match(await chooseBuildVersion.innerText(), /3.8.7/);
  assert.match(await button(studio, "更换工程").innerText(), /project-B/);
  await page.waitForFunction(() =>
    window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
  );
  await page.reload({ waitUntil: "domcontentloaded" });
  await chooseBuildVersion.waitFor();
  assert.match(await chooseBuildVersion.innerText(), /3.8.7/);
  await button(studio, "新一轮测试").click();
  await button(dlg("开始新一轮测试？"), "开始新一轮").click();
  await studio
    .locator(".studio-target-summary")
    .getByText("3.8.9", { exact: true })
    .waitFor();
  assert.match(await button(studio, "更换工程").innerText(), /project-B/);
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      passed: true,
      temp,
      checks: [
        "real desktop bridge / isolated executors",
        "Dashboard path-only save/reopen: zero executor calls; explicit launch errors retain path; selection follows successful retry",
        "before-read materials, cancel, partial SDK readback, AGC overwrite consent reset on project change",
        "two identically named groups and origins; source vs run target; real stop dispatch",
        "PinK local manifest selection",
        "executor availability labels; legacy queue resume, incomplete rows and zero-build preview",
        "temporary round resume; excluding a group preserves both saved groups, explicit removal persists on save",
        "single build picker and independent multi-select queue picker share a path-only read; fresh queue rows do not inherit the build project",
        "Dashboard launch, verified Creator and project, current and next rows by item ID even with out-of-order observations and while paused",
        "remembering a new environment in personal collection editing leaves the existing round and its project intact across reload; a new round uses the preference",
        "Creator 960→961; resume actual manual run; group, value and route restored on return and reload",
        "scope and source below the fields; dedicated baseline comparison, filters, and draft focus retained on return",
        "shared stage header and current panel during real IPC preparation, preview, and task details",
        "fresh zero-build queue from the launch scene; per-row version and project, reordering, blocked preview, item-bound handoff/continue/stop",
        "desktop panes and narrow-window navigation",
      ],
    }),
  );
} catch (error) {
  const p = await app.firstWindow();
  console.error((await p.locator("body").innerText()).slice(-2500));
  throw error;
} finally {
  await app.close();
}
