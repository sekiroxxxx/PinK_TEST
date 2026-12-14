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

const temp = await mkdtemp(join(tmpdir(), "qa-creator-project-creation-"));
const projects = join(temp, "projects");
const plugins = join(temp, "plugins");
const plugin = join(plugins, "creator-build");
const gate = join(temp, "gi-create-gate");
await mkdir(join(projects, "Occupied"), { recursive: true });
await writeFile(join(projects, "Occupied", "keep.txt"), "原项目");
await mkdir(plugin, { recursive: true });
await copyFile(
  new URL(
    "../../contracts/automation/tests/fixtures/case-targets.mjs",
    import.meta.url,
  ),
  join(plugin, "case-targets.mjs"),
);
await copyFile(
  new URL("./fixtures/creator-project-creation.mjs", import.meta.url),
  join(plugin, "plugin.mjs"),
);
await writeFile(
  join(plugin, "qa-plugin.json"),
  JSON.stringify({
    id: "creator-build",
    entry: "plugin.mjs",
  }),
);

const button = (scope, name) =>
  scope.getByRole("button", { name, exact: typeof name === "string" });

async function run(name, test) {
  const multi = name !== "single";
  const ledger = join(temp, name, "ledger");
  const logPath = join(temp, name, "calls.ndjson");
  await mkdir(ledger, { recursive: true });
  const app = await _electron.launch({
    executablePath: electron,
    args: [resolve(import.meta.dirname, "..")],
    env: {
      ...process.env,
      QA_DATA_DIR: join(temp, name, "data"),
      QA_PLUGINS_DIR: plugins,
      QA_CREATE_MULTI: multi ? "1" : "",
      QA_CREATE_AUTOMATIC: name === "automatic" ? "1" : "",
      QA_CREATE_LOG: logPath,
      QA_CREATE_LEDGER: ledger,
      QA_CREATE_GATE: gate,
    },
  });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(8500);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const studio = page.locator('[data-page="build-studio"]');
    const dialog = (title) =>
      page.getByRole("dialog", { name: title, exact: true });
    const calls = async (action) =>
      (await readFile(logPath, "utf8"))
        .trim()
        .split("\n")
        .map(JSON.parse)
        .filter((entry) => entry.action === action)
        .map((entry) => entry.value);
    const setProject = async (path, selected = false) => {
      await button(studio, selected ? "更换工程" : "选择工程").click();
      const form = dialog("本轮目标");
      assert.equal(await form.getByLabel("工程创建回执").count(), 0);
      await form.getByLabel("工程目录").fill(path);
      await button(form, multi ? "用于此版本" : "用于本轮").click();
    };
    const create = async (name, gi = false) => {
      await button(studio, "新建工程").click();
      const form = dialog("新建工程");
      const helloWorld = form.getByRole("radio", {
        name: "Hello World",
        exact: true,
      });
      await helloWorld.waitFor();
      assert.equal(await helloWorld.isChecked(), true);
      await form.getByLabel(/父目录/).fill(projects);
      await form.getByLabel(/工程名称/).fill(name);
      await form.getByText(join(projects, name), { exact: true }).waitFor();
      if (gi)
        await form.getByRole("radio", { name: "GI", exact: true }).check();
      await button(form, "创建并用于此版本").click();
      return form;
    };
    await button(page, "自动化测试").click();
    await chooseChain(page, "creator-build:build");
    assert.equal(await button(studio, "新建工程").count(), 0);
    await button(studio, "通过 Dashboard").click();
    await dialog("启动环境")
      .getByLabel("Dashboard 安装路径")
      .fill("/fixture/Dashboard");
    await button(dialog("启动环境"), "保存环境").click();
    assert.equal(await button(studio, "新建工程").count(), 0);
    await button(studio, "选择本轮构建版本").click();
    const picker = dialog("选择本轮构建版本");
    await button(picker, "开启 Dashboard").click();
    if (multi) {
      await picker.getByRole("checkbox", { name: /2.4.12/ }).check();
      await picker.getByRole("checkbox", { name: /3.8.7/ }).check();
      await button(picker, "加入本轮构建 · 2 项").click();
    } else {
      await picker.getByRole("radio", { name: /3.8.7/ }).check();
      await button(picker, "用于本轮构建").click();
    }
    await test({ page, studio, dialog, calls, setProject, create });
    assert.deepEqual(errors, []);
  } catch (error) {
    const page = await app.firstWindow();
    console.error((await page.locator("body").innerText()).slice(-3300));
    throw error;
  } finally {
    await app.close();
  }
}

await run(
  "single",
  async ({ page, studio, dialog, calls, setProject, create }) => {
    const occupied = await create("Occupied");
    await occupied
      .getByRole("alert")
      .getByText("工程目标路径已存在，请明确选择已有工程")
      .waitFor();
    assert.equal(
      await readFile(join(projects, "Occupied", "keep.txt"), "utf8"),
      "原项目",
    );
    await button(occupied, "取消").click();

    await writeFile(gate, "hold");
    const success = await create("QA_GI_387", true);
    await success.getByText("正在创建工程…", { exact: true }).waitFor();
    await success.getByRole("button", { name: "关闭弹窗" }).click();
    await success.waitFor();
    assert.equal((await calls("createProject")).length, 2);
    assert.equal((await calls("listProjectTemplates")).length, 2);
    await unlink(gate);
    await success.getByText("工程已创建并用于此版本").waitFor();
    await success
      .getByText(join(projects, "QA_GI_387"), { exact: true })
      .waitFor();
    await page.screenshot({
      path: join(temp, "creator-project-created.png"),
      scale: "css",
    });
    await button(success, "完成").click();
    assert.equal(
      await button(studio, "更换工程").getAttribute("title"),
      join(projects, "QA_GI_387"),
    );
    assert.deepEqual(await calls("prepare"), []);
    await button(studio, "接入并获取用例").click();
    await studio.getByText("用例已就绪，可以配置测试组合").waitFor();
    const requests = await calls("createProject");
    assert.equal(requests[1].template, "gi");
    assert.equal(requests[1].targetItemId, undefined);
    assert.equal(
      (await calls("prepare"))[0].target.creationReceiptId,
      requests[1].requestId,
    );
    await setProject(join(projects, "manual-project"), true);
    await button(studio, "重新读取").click();
    await studio.getByText("用例已就绪，可以配置测试组合").waitFor();
    assert.equal(
      (await calls("prepare"))[1].target.creationReceiptId,
      undefined,
    );

    const lost = await create("LostReply");
    await lost.getByText("结果待核对", { exact: true }).waitFor();
    await button(lost, "关闭").click();
    await page.waitForFunction(() =>
      window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
    );
    await page.reload({ waitUntil: "domcontentloaded" });
    await button(page, "自动化测试").click();
    await chooseChain(page, "creator-build:build");
    await button(studio, "核对建项结果").click();
    const recovery = dialog("核对工程创建结果");
    await recovery.getByText("工程已创建并用于此版本").waitFor();
    await button(recovery, "完成").click();
    assert.equal(
      await button(studio, "更换工程").getAttribute("title"),
      join(projects, "LostReply"),
    );
    const created = await calls("createProject");
    assert.equal(created.length, 3);
    assert.deepEqual(await calls("getProjectCreationStatus"), [
      { requestId: created[2].requestId },
    ]);
    assert.equal((await calls("prepare")).length, 2);
  },
);

await run("multi", async ({ studio, dialog, calls, setProject, create }) => {
  const rail = studio.getByRole("region", {
    name: "本轮构建版本",
    exact: true,
  });
  const a = button(rail, /^1\. Creator 2\.4\.12/);
  const b = button(rail, /^2\. Creator 3\.8\.7/);
  await a.click();
  await setProject(join(projects, "previous-A"));
  await button(studio, "新建工程").click();
  const menu = dialog("新建工程");
  await menu.getByText("样例中该安装缺少 GI 模板").waitFor();
  assert.equal(
    await menu.getByRole("radio", { name: "GI", exact: true }).isDisabled(),
    true,
  );
  await button(menu, "取消").click();
  const waiting = await create("LateA");
  await waiting.getByText("结果待核对", { exact: true }).waitFor();
  const [request] = await calls("createProject");
  assert.ok(request.targetItemId);
  await button(waiting, "关闭").click();

  // An intentional edit invalidates the pending binding, even if QA later restores the old path.
  await setProject(join(projects, "changed-A"), true);
  await setProject(join(projects, "previous-A"), true);
  await b.click();
  await setProject(join(projects, "previous-B"));
  await button(studio, "核对建项结果").click();
  const recovery = dialog("核对工程创建结果");
  await recovery.getByText("工程已创建，结果属于原版本目标").waitFor();
  await recovery.getByText(join(projects, "LateA"), { exact: true }).waitFor();
  await button(recovery, "完成").click();
  assert.equal(
    await button(studio, "更换工程").getAttribute("title"),
    join(projects, "previous-B"),
  );
  await a.click();
  assert.equal(
    await button(studio, "更换工程").getAttribute("title"),
    join(projects, "previous-A"),
  );
  await b.click();
  const pendingB = await create("RecoverB", true);
  await pendingB.getByText("结果待核对", { exact: true }).waitFor();
  await button(pendingB, "关闭").click();
  await a.click();
  await button(studio, "核对建项结果").click();
  await recovery.getByText("工程已创建并用于此版本").waitFor();
  await button(recovery, "完成").click();
  assert.equal(
    await button(studio, "更换工程").getAttribute("title"),
    join(projects, "previous-A"),
  );
  await b.click();
  assert.equal(
    await button(studio, "更换工程").getAttribute("title"),
    join(projects, "RecoverB"),
  );

  const unverifiable = await create("Unverified");
  await unverifiable.getByText("结果待核对", { exact: true }).waitFor();
  await button(unverifiable, "核对建项结果").click();
  await unverifiable.getByText("无已确认记录", { exact: true }).waitFor();
  await unverifiable
    .getByText(join(projects, "Unverified"), { exact: true })
    .waitFor();
  assert.equal(await button(unverifiable, "创建并用于此版本").count(), 0);
  await button(unverifiable, "关闭").click();
  assert.equal(
    await button(studio, "更换工程").getAttribute("title"),
    join(projects, "RecoverB"),
  );
  const sent = await calls("createProject");
  assert.equal(sent.length, 3);
  assert.equal(sent[1].targetItemId, sent[2].targetItemId);
  assert.notEqual(sent[1].targetItemId, request.targetItemId);
  assert.deepEqual(
    await calls("getProjectCreationStatus"),
    sent.map(({ requestId }) => ({ requestId })),
  );
  assert.deepEqual(await calls("prepare"), []);
});

await run("automatic", async ({ page, studio, dialog, calls }) => {
  const config = studio.getByRole("region", { name: "本轮工程配置" });
  const rail = studio.getByRole("region", { name: "本轮构建版本" });
  const a = button(rail, /^1\. Creator 2\.4\.12/);
  const b = button(rail, /^2\. Creator 3\.8\.7/);
  const createdPath = join(projects, "Dashboard_GI_387");

  await b.click();
  await config.getByLabel("新建工程根目录").fill(projects);
  await button(config, "工程设置").click();
  const settings = dialog("Creator 3.8.7 工程设置");
  await settings.getByLabel("工程来源").selectOption("gi");
  await button(settings, "保存新建计划").click();
  await config.getByText("构建时新建 · GI", { exact: true }).waitFor();
  assert.deepEqual(await calls("createProject"), []);

  // A previous build wrote `prepared` before an actual project or case request existed.
  await page.waitForFunction(() =>
    window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
  );
  await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open("qa-workbench-architecture-v3");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const transaction = db.transaction("drafts", "readwrite");
          const drafts = transaction.objectStore("drafts");
          const key = "build-round:creator-build:build:v2";
          const request = drafts.get(key);
          request.onsuccess = () => {
            const { value, revision } = request.result;
            value.creatorSettings.prepared = true;
            drafts.put({ value, revision: revision + 1 }, key);
          };
          transaction.oncomplete = () => {
            db.close();
            resolve();
          };
          transaction.onerror = () => reject(transaction.error);
        };
      }),
  );
  await page.reload({ waitUntil: "domcontentloaded" });
  await button(page, "自动化测试").click();
  await chooseChain(page, "creator-build:build");
  await b.click();
  await config.getByText("构建时新建 · GI", { exact: true }).waitFor();

  await button(config, "接入并获取用例").click();
  const form = dialog("新建工程");
  const template = form.getByRole("radio", { name: "GI", exact: true });
  await template.waitFor();
  assert.equal(await template.isChecked(), true);
  assert.equal(await form.getByLabel(/父目录/).inputValue(), projects);
  assert.equal(await studio.getAttribute("data-dashboard-build"), "true");
  assert.deepEqual(await calls("prepare"), []);
  await button(form, "取消").click();
  await config.getByText("构建时新建 · GI", { exact: true }).waitFor();

  await button(config, "新建工程").click();
  await form.getByLabel(/工程名称/).fill("Dashboard_GI_387");
  await button(form, "创建并用于此版本").click();
  await form.getByText("工程已创建并用于此版本").waitFor();
  const created = await calls("createProject");
  assert.equal(created.length, 1);
  assert.equal(created[0].version, "3.8.7");
  assert.equal(created[0].template, "gi");
  assert.deepEqual(await calls("prepare"), []);
  await button(form, "完成").click();
  await config.getByText(createdPath, { exact: true }).waitFor();
  assert.equal(await button(studio, "选择工程").count(), 0);

  await a.click();
  await config.getByText("构建时新建 · Hello World", { exact: true }).waitFor();
  await b.click();
  await config.getByText(createdPath, { exact: true }).waitFor();
  await button(config, "接入并获取用例").click();
  await studio.getByText("用例已就绪，可以配置测试组合").waitFor();
  await config.getByText(createdPath, { exact: true }).waitFor();
  await a.click();
  await config.getByText("构建时新建 · Hello World", { exact: true }).waitFor();
  assert.equal(
    await studio.getByLabel("执行范围").inputValue(),
    "all-platforms",
  );
  assert.equal(await button(studio, "预览整轮").isEnabled(), true);
  await b.click();
  await config.getByText(createdPath, { exact: true }).waitFor();
  const prepared = await calls("prepare");
  assert.equal(prepared.length, 1);
  assert.equal(prepared[0].targetItemId, created[0].targetItemId);
  assert.equal(prepared[0].target.projectPath, createdPath);
  assert.equal(prepared[0].target.creationReceiptId, created[0].requestId);
});

console.log(
  JSON.stringify({
    passed: true,
    temp,
    checks:
      "single/multi UI, automatic plan → create → prepare, scoped templates, occupied directory, receipt binding and invalidation, lost reply/reload, and late success after switching versions",
  }),
);
