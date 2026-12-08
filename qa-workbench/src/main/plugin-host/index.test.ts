import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rm,
  rename,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PluginHost } from "./index.js";
import type { TaskRequest } from "@qa/automation-contracts";

const request = (pluginId: string): TaskRequest => ({
  requestId: "request",
  title: "fixture",
  chainId: "chain",
  target: {},
  collection: {
    id: "set",
    title: "set",
    pluginId,
    chainId: "chain",
    revision: "1",
    cases: [],
  },
});
test("unreadable plugin directory reports an integration error without blocking the personal tool host", async () => {
  const root = await mkdtemp(join(tmpdir(), "qa-invalid-plugin-root-"));
  try {
    const file = join(root, "not-a-directory");
    await writeFile(file, "invalid root");
    const host = new PluginHost({
      pluginsDirectory: file,
      outputDirectory: join(root, "out"),
      dataDirectory: join(root, "data"),
      nodePath: process.execPath,
    });
    const catalog = await host.load();
    assert.equal(catalog.plugins.length, 0);
    assert.match(catalog.errors[0], /插件目录无法读取/);
    await host.shutdown();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
async function fixture(root: string, id: string, wrongIdentity = false) {
  const dir = join(root, id);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "qa-plugin.json"),
    JSON.stringify({ id, entry: "plugin.mjs" }),
  );
  await writeFile(
    join(dir, "plugin.mjs"),
    `
import {mkdir,writeFile,rename} from 'node:fs/promises';import {join} from 'node:path';
export async function createPlugin(context){
const descriptor={kind:"qa-automation-plugin",protocolVersion:1,id:${JSON.stringify(id)},name:"fixture",version:"1",chains:[]};
let task; let input; let preview;
const record=()=>({kind:"qa-automation-record",schemaVersion:1,plugin:{id:descriptor.id,name:descriptor.name,version:descriptor.version},request:input,preview,task,cases:[],logs:"log",artifacts:[{id:"report",title:"报告",kind:"report",error:"写入失败"}]});
const publish=async()=>{const dir=join(context.outputDirectory,task.id);await mkdir(dir,{recursive:true});for(const [name,value] of Object.entries({"task.json":task,"record.json":record()})){await writeFile(join(dir,name+".tmp"),JSON.stringify(value));await rename(join(dir,name+".tmp"),join(dir,name));}};
return {
describe:async()=>descriptor,
preview:async r=>{input=r;return preview={id:"preview",requestId:r.requestId,pluginId:descriptor.id,chainId:r.chainId,title:r.title,canStart:true,reason:"fixture",selectedCount:0,resolvedCount:null,plannedSubmissions:null,items:[]}},
start:async()=>{task={id:"same-id",pluginId:${JSON.stringify(wrongIdentity ? "wrong" : id)},pluginVersion:"1",chainId:"chain",collectionId:input.collection.id,requestId:"request",title:"fixture",startedAt:"2026-11-26",lifecycle:"running",outcome:"pending",phase:{id:"run",label:"执行中"},counts:{total:null,completed:0},requestedTarget:{},items:[],errors:[]};await publish();return task;},
list:async()=>task?[task]:[],
stop:async()=>{task={...task,lifecycle:"finished",outcome:"failed",phase:{id:"done",label:"结束"}};await publish();},
detail:async()=>({task,logs:"PASS in ordinary logs",record:record()}),
shutdown:async()=>{}
}; }
`,
  );
}
test("two independent plugins route identical task IDs correctly; completed records survive plugin removal and report failure", async () => {
  const root = await mkdtemp(join(tmpdir(), "qa-host-"));
  try {
    const pluginsDirectory = join(root, "plugins");
    await fixture(pluginsDirectory, "alpha");
    await fixture(pluginsDirectory, "beta");
    const options = {
      pluginsDirectory,
      outputDirectory: join(root, "records"),
      dataDirectory: join(root, "data"),
      nodePath: process.execPath,
    };
    const host = new PluginHost(options);
    assert.equal((await host.load()).plugins.length, 2);
    for (const id of ["alpha", "beta"]) {
      const p = await host.preview(id, request(id));
      assert.equal(p.resolvedCount, null);
      await host.start(id, p.id);
    }
    await host.stop({ pluginId: "beta", taskId: "same-id" });
    assert.equal(
      (await host.detail({ pluginId: "alpha", taskId: "same-id" })).task
        .lifecycle,
      "running",
    );
    const finished = await host.detail({ pluginId: "beta", taskId: "same-id" });
    assert.equal(finished.task.outcome, "failed");
    assert.equal(finished.record?.artifacts[0].error, "写入失败");
    const index = join(options.outputDirectory, "beta/same-id/task.json");
    await writeFile(
      index,
      JSON.stringify({ ...finished.task, backendOwnedExtension: "preserve" }),
    );
    await host.list();
    assert.equal(
      JSON.parse(await readFile(index, "utf8")).backendOwnedExtension,
      "preserve",
    );
    const portable = {
      ...finished.record!,
      artifacts: [
        ...finished.record!.artifacts,
        {
          id: "portable",
          title: "portable",
          kind: "report" as const,
          path: "report.html",
        },
      ],
    };
    await writeFile(
      join(options.outputDirectory, "beta/same-id/report.html"),
      "<h1>portable report</h1>",
    );
    await writeFile(
      join(options.outputDirectory, "beta/same-id/record.json"),
      JSON.stringify(portable),
    );
    await host.shutdown();
    await rm(index); // A complete canonical record must remain discoverable without its progress index.
    const moved = join(root, "moved-records");
    await rename(options.outputDirectory, moved);
    options.outputDirectory = moved;
    await rm(pluginsDirectory, { recursive: true });
    const reopened = new PluginHost(options);
    assert.equal((await reopened.load()).plugins.length, 0);
    assert.equal((await reopened.list()).tasks.length, 2);
    const archived = await reopened.detail({
      pluginId: "beta",
      taskId: "same-id",
    });
    assert.equal(archived.task.outcome, "failed");
    const originalArchive = await readFile(
      join(moved, "beta/same-id/record.json"),
      "utf8",
    );
    await assert.rejects(
      reopened.importRecord({
        ...portable,
        task: { ...portable.task, outcome: "passed" },
      }),
      /已有同编号任务/,
    );
    assert.equal(
      await readFile(join(moved, "beta/same-id/record.json"), "utf8"),
      originalArchive,
    );
    const imported = {
      ...portable,
      task: { ...portable.task, id: "imported" },
    };
    const imports = await Promise.allSettled([
      reopened.importRecord(imported),
      reopened.importRecord(imported),
    ]);
    assert.equal(imports.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(imports.filter((r) => r.status === "rejected").length, 1);
    assert.equal(
      (await reopened.detail({ pluginId: "beta", taskId: "imported" })).task
        .outcome,
      "failed",
    );
    await mkdir(join(moved, "beta/incomplete"));
    await assert.rejects(
      reopened.importRecord({
        ...portable,
        task: { ...portable.task, id: "incomplete" },
      }),
      /已有同编号任务目录/,
    );
    assert.equal(
      await reopened.artifact(
        { pluginId: "beta", taskId: "same-id" },
        "portable",
      ),
      "<h1>portable report</h1>",
    );
    assert.equal(archived.record?.request.collection.pluginId, "beta");
    assert.equal(
      (await reopened.detail({ pluginId: "alpha", taskId: "same-id" })).task
        .lifecycle,
      "unknown",
    );
    await assert.rejects(
      reopened.artifact({ pluginId: "beta", taskId: "same-id" }, "report"),
      /写入失败/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("archive read failure retains the live backend payload and never repairs backend files", async () => {
  const root = await mkdtemp(join(tmpdir(), "qa-live-archive-error-"));
  try {
    await fixture(join(root, "plugins"), "live");
    const host = new PluginHost({
      pluginsDirectory: join(root, "plugins"),
      outputDirectory: join(root, "out"),
      dataDirectory: join(root, "data"),
      nodePath: process.execPath,
    });
    await host.load();
    const preview = await host.preview("live", request("live"));
    await host.start("live", preview.id);
    const file = join(root, "out/live/same-id/record.json");
    await rm(file);
    await mkdir(file);
    const detail = await host.detail({ pluginId: "live", taskId: "same-id" });
    assert.equal(detail.task.lifecycle, "running");
    assert.ok(detail.record);
    assert.ok(detail.task.errors.some((e) => e.includes("归档读取失败")));
    assert.equal((await stat(file)).isDirectory(), true);
    await host.shutdown();
    await rename(join(root, "plugins", "live"), join(root, "removed"));
    const reopened = new PluginHost({
      pluginsDirectory: join(root, "plugins"),
      outputDirectory: join(root, "out"),
      dataDirectory: join(root, "data"),
      nodePath: process.execPath,
    });
    await reopened.load();
    const lastKnown = await reopened.detail({
      pluginId: "live",
      taskId: "same-id",
    });
    assert.equal(lastKnown.task.lifecycle, "unknown");
    assert.equal(lastKnown.record, undefined);
    assert.ok(lastKnown.task.errors.some((e) => e.includes("归档读取失败")));
    assert.equal((await stat(file)).isDirectory(), true);
    await reopened.shutdown();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("an unfinished snapshot remains read-only after restarting with the same plugin installed", async () => {
  const root = await mkdtemp(join(tmpdir(), "qa-detached-task-"));
  try {
    await fixture(join(root, "plugins"), "local");
    const options = {
      pluginsDirectory: join(root, "plugins"),
      outputDirectory: join(root, "out"),
      dataDirectory: join(root, "data"),
      nodePath: process.execPath,
    };
    const first = new PluginHost(options);
    await first.load();
    const p = await first.preview("local", request("local"));
    const t = await first.start("local", p.id);
    const ref = { pluginId: "local", taskId: t.id };
    await first.shutdown();
    const reopened = new PluginHost(options);
    await reopened.load();
    assert.equal((await reopened.list()).tasks[0].lifecycle, "unknown");
    const details = await reopened.detail(ref);
    assert.equal(details.task.lifecycle, "unknown");
    assert.equal(details.record?.task.lifecycle, "running");
    assert.equal(details.actions?.length ?? 0, 0);
    await assert.rejects(reopened.stop(ref), /未持有/);
    await assert.rejects(
      reopened.taskAction(ref, {
        requestId: "late",
        actionId: "continue",
        targetId: "A",
      }),
      /未持有/,
    );
    await assert.rejects(
      reopened.setupAction("local", {
        actionId: "undeclared",
        chainId: "chain",
        input: {},
      }),
      /未提供/,
    );
    await reopened.assertCanChangeSettings();
    await reopened.shutdown();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("host rejects wrong executor identities and cross-plugin collections before dispatch", async () => {
  const root = await mkdtemp(join(tmpdir(), "qa-host-identity-"));
  try {
    await fixture(join(root, "plugins"), "bad", true);
    const host = new PluginHost({
      pluginsDirectory: join(root, "plugins"),
      outputDirectory: join(root, "out"),
      dataDirectory: join(root, "data"),
      nodePath: process.execPath,
    });
    await host.load();
    await assert.rejects(host.preview("bad", request("other")), /归属/);
    await host.preview("bad", request("bad"));
    await assert.rejects(host.start("bad", "preview"), /不属于/);
    await assert.rejects(
      host.assertCanChangeSettings(),
      /无法确认执行器的任务状态/,
    );
    await assert.rejects(host.start("bad", "preview"), /计划预览/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("unreadable history roots preserve other records and do not control the settings guard", async () => {
  const root = await mkdtemp(join(tmpdir(), "qa-history-directory-error-"));
  try {
    const badHistory = join(root, "not-a-directory");
    await writeFile(badHistory, "history path is now a file");
    await fixture(join(root, "plugins"), "live");
    const options = {
      pluginsDirectory: join(root, "plugins"),
      outputDirectory: join(root, "out"),
      outputDirectories: [badHistory, join(root, "missing")],
      dataDirectory: join(root, "data"),
      nodePath: process.execPath,
    };
    const host = new PluginHost(options);
    await host.load();
    await host.assertCanChangeSettings();
    const preview = await host.preview("live", request("live"));
    await host.start("live", preview.id);
    const active = await host.list();
    assert.equal(active.tasks[0].lifecycle, "running");
    assert.equal(active.errors.length, 1);
    assert.ok(active.errors[0].includes(badHistory));
    assert.match(active.errors[0], /ENOTDIR/);
    await assert.rejects(host.assertCanChangeSettings(), /等待执行任务收尾/);
    await host.stop({ pluginId: "live", taskId: "same-id" });
    await host.assertCanChangeSettings();
    const file = join(options.outputDirectory, "live/same-id/record.json");
    const original = await readFile(file, "utf8");
    await host.shutdown();
    const archived = new PluginHost({
      ...options,
      pluginsDirectory: join(root, "no-plugins"),
      outputDirectory: badHistory,
      outputDirectories: [options.outputDirectory],
    });
    await archived.load();
    const history = await archived.list();
    assert.equal(history.tasks.length, 1);
    assert.equal(history.tasks[0].outcome, "failed");
    assert.equal(history.errors.length, 1);
    await archived.assertCanChangeSettings();
    assert.equal(await readFile(file, "utf8"), original);
    assert.equal(
      await readFile(badHistory, "utf8"),
      "history path is now a file",
    );
    await archived.shutdown();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
