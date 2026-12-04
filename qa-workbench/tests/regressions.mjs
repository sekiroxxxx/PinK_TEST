import { resumeCollection } from "./automation-navigation.mjs";
import { _electron } from "playwright-core";
import electron from "electron";
import { mkdtemp, mkdir, writeFile, copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";

const workbench = resolve(import.meta.dirname, "..");
const root = await mkdtemp(join(tmpdir(), "qa-workbench-regressions-"));
const plugins = join(root, "plugins");
await mkdir(join(plugins, "fixture"), { recursive: true });
await writeFile(
  join(plugins, "fixture/qa-plugin.json"),
  '{"id":"fixture","entry":"plugin.mjs"}',
);
await copyFile(
  join(import.meta.dirname, "fixtures/plugin.mjs"),
  join(plugins, "fixture/plugin.mjs"),
);
const badHistory = join(root, "invalid-history-directory");
await writeFile(badHistory, "isolated invalid history path");
await mkdir(join(root, "data"));
await writeFile(
  join(root, "data/settings-v2.json"),
  JSON.stringify({
    pluginsDirectory: plugins,
    outputDirectory: join(root, "output"),
    outputDirectories: [badHistory],
  }),
);
const packaged = process.env.QA_SMOKE_EXECUTABLE;
const app = await _electron.launch({
  executablePath: packaged || electron,
  args: packaged ? [] : [workbench],
  env: {
    ...process.env,
    QA_DATA_DIR: join(root, "data"),
    QA_PLUGINS_DIR: plugins,
  },
});
const errors = [];
async function waitUntil(check) {
  const deadline = Date.now() + 10_000;
  while (!(await check())) {
    if (Date.now() >= deadline) throw new Error("等待持久化结果超时");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
let page;
try {
  page = await app.firstWindow();
  page.on("dialog", () => {});
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.getByRole("heading", { name: "今天，从哪里开始？" }).waitFor();
  const initialHistory = await page.evaluate(() => window.qa.listTasks());
  assert.ok(initialHistory.errors.some((error) => error.includes(badHistory)));
  await page.locator("summary[aria-label='更多功能']").click();
  await page.getByRole("button", { name: "设置", exact: true }).click();
  const settingsDialog = page.getByRole("dialog");
  const repairedOutput = join(root, "repaired-output");
  await settingsDialog
    .getByLabel("默认测试输出目录", { exact: true })
    .fill(repairedOutput);
  await settingsDialog
    .getByRole("button", { name: "保存设置", exact: true })
    .click();
  await settingsDialog.waitFor({ state: "hidden" });
  assert.equal(
    (await page.evaluate(() => window.qa.getSettings())).outputDirectory,
    repairedOutput,
  );
  await page.evaluate(async () => {
    const { plugins } = await window.qa.plugins();
    const plugin = plugins[0],
      chain = plugin.chains[0];
    const saved = {
      pluginName: plugin.name,
      collection: {
        id: "personal",
        title: "待核对的个人集合",
        pluginId: plugin.id,
        chainId: chain.id,
        revision: "previous-revision",
        cases: [
          {
            instanceId: "chosen-member",
            caseId: "field",
            parameters: { value: false },
          },
        ],
      },
      definitions: chain.cases,
      target: { label: "保留的目标" },
    };
    const missing = structuredClone(saved);
    missing.collection.id = "missing";
    missing.collection.title = "含已移除成员的集合";
    missing.collection.cases[0].caseId = "removed";
    const { state } = await window.qa.bootstrap();
    state.automationCollections = [saved, missing];
    await window.qa.saveState(state, state.revision);
  });
  await page.reload();
  await page.getByRole("button", { name: /自动化测试/ }).click();
  await resumeCollection(page, "missing");
  await page.getByRole("button", { name: "核对当前修订", exact: true }).click();
  let dialog = page.getByRole("dialog");
  assert.equal(
    await dialog
      .getByRole("button", { name: "确认采用当前修订", exact: true })
      .isDisabled(),
    true,
  );
  await dialog.getByText(/当前修订已无此用例/).waitFor();
  await dialog.getByRole("button", { name: "返回调整", exact: true }).click();
  await resumeCollection(page, "personal");
  assert.equal(
    await page
      .getByRole("button", { name: "预览执行计划", exact: true })
      .isDisabled(),
    true,
  );
  assert.equal(
    await page
      .getByRole("button", { name: "保存个人集合", exact: true })
      .isDisabled(),
    true,
  );
  await page.getByRole("button", { name: "核对当前修订", exact: true }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByText("展示接口数据", { exact: false }).waitFor();
  await dialog.getByRole("button", { name: "返回调整", exact: true }).click();
  assert.equal(
    await page
      .getByRole("button", { name: "预览执行计划", exact: true })
      .isDisabled(),
    true,
  );
  await page.getByRole("button", { name: "核对当前修订", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "确认采用当前修订", exact: true })
    .click();
  assert.equal(
    await page.evaluate(
      async () =>
        (await window.qa.bootstrap()).state.automationCollections.find(
          (s) => s.collection.id === "personal",
        ).collection.revision,
    ),
    "previous-revision",
  );
  await page.getByRole("button", { name: "保存个人集合", exact: true }).click();
  await waitUntil(() =>
    page.evaluate(
      async () =>
        (await window.qa.bootstrap()).state.automationCollections.find(
          (s) => s.collection.id === "personal",
        ).collection.revision === "fixture",
    ),
  );
  const saved = await page.evaluate(async () =>
    (await window.qa.bootstrap()).state.automationCollections.find(
      (s) => s.collection.id === "personal",
    ),
  );
  assert.equal(saved.collection.cases[0].instanceId, "chosen-member");
  assert.equal(saved.collection.cases[0].parameters.value, false);
  assert.equal(saved.target.label, "保留的目标");
  await page.getByRole("button", { name: "预览执行计划", exact: true }).click();
  await page.getByRole("button", { name: "开始执行", exact: true }).waitFor();

  await page.getByRole("button", { name: "返回调整", exact: true }).click();
  const invalid = structuredClone(saved);
  invalid.collection.id = "invalid";
  invalid.collection.revision = "previous-revision";
  invalid.collection.cases[0].parameters.value = "invalid boolean";
  const fileChooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "导入集合", exact: true }).click();
  await (
    await fileChooser
  ).setFiles({
    name: "invalid.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(invalid)),
  });
  await page.getByRole("button", { name: "核对当前修订", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "确认采用当前修订", exact: true })
    .click();
  await page.getByRole("button", { name: "预览执行计划", exact: true }).click();
  await page
    .getByText("模拟数据：本轮取值不符合当前定义", { exact: true })
    .waitFor();
  assert.equal(
    await page.getByRole("button", { name: "开始执行", exact: true }).count(),
    0,
  );

  await page.evaluate(() => {
    window.originalTransaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (stores, mode, options) {
      if (String(stores).includes("drafts") && mode === "readwrite")
        throw new DOMException("isolated quota fixture", "QuotaExceededError");
      return window.originalTransaction.call(this, stores, mode, options);
    };
  });
  await page.getByLabel("集合名称", { exact: true }).fill("需要恢复的草稿");
  await page
    .locator('.draft-notice[role="alert"]')
    .getByText(/保存草稿未完成/)
    .waitFor();
  assert.equal(
    await page.getByLabel("集合名称", { exact: true }).inputValue(),
    "需要恢复的草稿",
  );
  await page.getByRole("button", { name: "重试保存草稿", exact: true }).click();
  await page.locator('.draft-notice[role="alert"]').waitFor();
  await page.evaluate(() => {
    IDBDatabase.prototype.transaction = window.originalTransaction;
  });
  await page.getByRole("button", { name: "重试保存草稿", exact: true }).click();
  await page
    .locator('.draft-notice[role="alert"]')
    .waitFor({ state: "hidden" });
  await waitUntil(() =>
    page.evaluate(async () => {
      const database = await new Promise((resolve, reject) => {
        const request = indexedDB.open("qa-workbench-architecture-v3");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        return await new Promise((resolve, reject) => {
          const request = database
            .transaction("drafts")
            .objectStore("drafts")
            .get("automation:fixture:chain:invalid");
          request.onsuccess = () =>
            resolve(
              request.result?.value?.collection?.title === "需要恢复的草稿",
            );
          request.onerror = () => reject(request.error);
        });
      } finally {
        database.close();
      }
    }),
  );
  await page.reload();
  await page.getByRole("button", { name: /自动化测试/ }).click();
  await resumeCollection(page, "invalid");
  assert.equal(
    await page.getByLabel("集合名称", { exact: true }).inputValue(),
    "需要恢复的草稿",
  );

  await page.evaluate(() => {
    window.cancelUnload = (event) => event.preventDefault();
    window.addEventListener("beforeunload", window.cancelUnload);
  });
  await app.evaluate(async ({ dialog, BrowserWindow }) => {
    const original = dialog.showMessageBoxSync;
    await new Promise((resolve) => {
      dialog.showMessageBoxSync = () => {
        queueMicrotask(resolve);
        return 0;
      };
      BrowserWindow.getAllWindows()[0].close();
    });
    dialog.showMessageBoxSync = original;
  });
  assert.equal((await app.windows()).length, 1);
  assert.equal(
    await page.evaluate(() => document.documentElement.inert),
    false,
  );
  await page.evaluate(() =>
    window.removeEventListener("beforeunload", window.cancelUnload),
  );
  const task = await page.evaluate(async () => {
    const { plugins } = await window.qa.plugins();
    const plugin = plugins[0],
      chain = plugin.chains[0];
    const preview = await window.qa.previewTask(plugin.id, {
      requestId: "after-cancel",
      title: "取消退出后继续执行",
      chainId: chain.id,
      target: { label: "隔离样例" },
      collection: {
        id: "after-cancel",
        title: "隔离集合",
        pluginId: plugin.id,
        chainId: chain.id,
        revision: chain.revision,
        cases: [
          { instanceId: "field", caseId: "field", parameters: { value: true } },
        ],
      },
    });
    return window.qa.startTask(plugin.id, preview.id);
  });
  assert.equal(task.lifecycle, "running");
  const settingsGuard = await page.evaluate(async () => {
    const settings = await window.qa.getSettings();
    try {
      await window.qa.saveSettings({
        outputDirectory: settings.outputDirectory,
        pluginsDirectory: settings.pluginsDirectory,
        nodePath: settings.nodePath,
      });
      return "unexpectedly saved";
    } catch (error) {
      return String(error);
    }
  });
  assert.match(settingsGuard, /等待执行任务收尾/);
  await page.evaluate(
    async (task) =>
      window.qa.stopTask({ pluginId: task.pluginId, taskId: task.id }),
    task,
  );
  // A pre-upgrade installation may still have a single unsaved draft at the chain key.
  await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("qa-workbench-architecture-v3");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction("drafts", "readwrite"),
          store = tx.objectStore("drafts");
        const request = store.get("automation:fixture:chain:invalid");
        request.onsuccess = () => {
          const draft = request.result.value;
          draft.collection.id = "legacy-round";
          draft.collection.title = "升级前的草稿";
          store.put({ revision: 1, value: draft }, "automation:fixture:chain");
        };
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  });
  await page.reload();
  await page.getByRole("button", { name: /自动化测试/ }).click();
  await resumeCollection(page, "legacy-round");
  assert.equal(
    await page.getByLabel("集合名称", { exact: true }).inputValue(),
    "升级前的草稿",
  );
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      passed: true,
      evidenceRoot: root,
      checks: [
        "显式采用修订并保留取值",
        "缺失成员阻止采用",
        "采用修订后仍执行后端校验",
        "草稿写入失败提示与重试恢复",
        "取消退出后插件仍可执行",
        "历史目录失效仍可查看记录与修复设置",
        "活动任务仍阻止切换设置",
      ],
    }),
  );
} finally {
  if (page && !page.isClosed())
    await page
      .evaluate(() => {
        if (window.originalTransaction)
          IDBDatabase.prototype.transaction = window.originalTransaction;
        if (window.cancelUnload)
          window.removeEventListener("beforeunload", window.cancelUnload);
      })
      .catch(() => {});
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBoxSync = () => 1;
  });
  await app.close();
}
