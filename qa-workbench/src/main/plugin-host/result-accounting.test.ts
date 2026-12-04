import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  AutomationRecord,
  PluginDescriptor,
} from "@qa/automation-contracts";
import { PluginHost } from "./index.js";
import {
  accountResults,
  confirmedScope,
  validateGroupPlan,
} from "./result-accounting.js";

function sample(): AutomationRecord {
  const common = {
    pluginId: "fixture",
    chainId: "chain",
    requestId: "request",
  };
  const groups = ["B", "A"].map((groupId) => ({
    groupId,
    title: "组" + groupId,
    members: [
      {
        caseId: "shared",
        instanceId: "member-" + groupId,
        parameters: { enabled: groupId === "B" },
      },
    ],
  }));
  const items = groups.map((g) => ({
    id: "result-" + g.groupId,
    groupId: g.groupId,
    instanceId: g.members[0].instanceId,
    title: "检查" + g.groupId,
  }));
  return {
    kind: "qa-automation-record",
    schemaVersion: 1,
    plugin: { id: "fixture", name: "fixture", version: "1" },
    request: {
      ...common,
      title: "run",
      target: {},
      collection: {
        ...common,
        id: "set",
        title: "set",
        revision: "1",
        cases: [],
        groups,
      },
    },
    preview: {
      ...common,
      id: "preview",
      title: "preview",
      canStart: true,
      reason: "",
      selectedCount: 2,
      resolvedCount: 2,
      plannedSubmissions: 0,
      expectedItems: items,
      groups: groups.map((g) => ({
        ...g,
        status: "ready",
        plannedSubmissions: 0,
      })),
      items: items.map((i) => ({ ...i, status: "ready" })),
    },
    task: {
      ...common,
      id: "run",
      pluginVersion: "1",
      collectionId: "set",
      title: "run",
      startedAt: "2026-12-03",
      finishedAt: "2026-12-03",
      lifecycle: "finished",
      outcome: "passed",
      phase: { id: "done", label: "done" },
      counts: { total: 2, completed: 2 },
      requestedTarget: {},
      errors: [],
      groups: groups.map((g) => ({
        groupId: g.groupId,
        title: g.title,
        status: "passed",
      })),
      items: items.map((i) => ({
        ...i,
        caseId: "shared",
        target: "same",
        status: "passed",
        checks: [],
        nativeTasks: [],
        evidence: [],
      })),
    },
    cases: [
      {
        id: "shared",
        title: "shared",
        summary: "",
        revision: "1",
        parameters: {},
        defaults: {},
        steps: [],
      },
    ],
    logs: "retained-log",
    artifacts: [
      { id: "report", title: "report", kind: "report", path: "report.txt" },
    ],
  };
}

test("a runnable grouped preview accounts for each selected member, independently of submission count", () => {
  const { request, preview } = sample();
  validateGroupPlan(request, preview);
  assert.throws(
    () =>
      validateGroupPlan(request, {
        ...preview,
        items: [{ ...preview.items[0], status: "blocked" }],
      }),
    /尚未就绪/,
  );
  assert.throws(
    () => validateGroupPlan(request, { ...preview, expectedItems: undefined }),
    /清单/,
  );
  assert.throws(
    () =>
      validateGroupPlan(request, {
        ...preview,
        expectedItems: preview.expectedItems!.slice(1),
      }),
    /漏掉/,
  );
  assert.throws(
    () =>
      validateGroupPlan(request, {
        ...preview,
        groups: [...preview.groups!].reverse(),
      }),
    /组合/,
  );
  assert.throws(
    () =>
      validateGroupPlan(request, {
        ...preview,
        expectedItems: preview.expectedItems!.map((i) => ({
          ...i,
          groupId: "A",
        })),
      }),
    /归属/,
  );
});

test("terminal reconciliation retains raw conclusions and identifies missing, duplicate, nonterminal and misbound rows", () => {
  const { request, preview, task } = sample(),
    scope = confirmedScope(request, preview, false);
  assert.equal(
    accountResults({ ...task, items: [...task.items].reverse() }, scope)
      .outcome,
    "passed",
  );
  for (const status of [
    "blocked",
    "skipped",
    "not-applicable",
    "failed",
    "stopped",
    "unknown",
  ] as const) {
    const withReport = {
      ...task,
      items: task.items.map((i) => ({ ...i, status })),
    };
    assert.equal(accountResults(withReport, scope), withReport);
  }
  const [b, a] = task.items;
  for (const groups of [
    [...task.groups!].reverse(),
    task.groups!.map((g) => ({ ...g, title: g.title + " changed" })),
    [...task.groups!, { ...task.groups![0], groupId: "extra" }],
  ])
    assert.equal(
      accountResults({ ...task, groups }, scope).phase.label,
      "结果不完整",
    );
  for (const rows of [
    [a],
    [a, a, b],
    [a, b, { ...b, id: "unexpected-id" }],
    [a, { ...b, status: "running" as const }],
    [a, { ...b, groupId: "A" }],
    [a, { ...b, instanceId: a.instanceId }],
    [a, { ...b, caseId: "another-definition" }],
  ]) {
    const projected = accountResults({ ...task, items: rows }, scope);
    assert.equal(projected.phase.label, "结果不完整");
    assert.equal(projected.outcome, "unknown");
    assert.equal(projected.items, rows);
    assert.ok(projected.errors.length);
  }
  const missingGroup = accountResults(
    { ...task, groups: task.groups!.slice(1), outcome: "failed" },
    scope,
  );
  assert.match(missingGroup.errors[0], /组B/);
  assert.equal(missingGroup.outcome, "failed");
  const live = { ...task, lifecycle: "running" as const, items: [] };
  assert.equal(accountResults(live, scope), live);
  assert.equal(task.errors.length, 0);
  assert.equal(task.outcome, "passed");
});

test("a confirmed grouped scope survives backend truncation, restart and plugin removal; list, start and detail agree", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "qa-confirmed-scope-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const options = {
    dataDirectory: join(root, "data"),
    outputDirectory: join(root, "out"),
    pluginsDirectory: join(root, "plugins"),
    nodePath: process.execPath,
  };
  const canonical = sample(),
    truncated = structuredClone(canonical),
    ref = { pluginId: "fixture", taskId: "run" };
  truncated.task.targetQueue = { itemsKey: "versions", itemIdKey: "versionId" };
  truncated.task.items.shift();
  truncated.task.groups!.shift();
  truncated.request.collection.groups!.shift();
  truncated.preview.groups!.shift();
  truncated.preview.expectedItems!.shift();
  truncated.preview.items.shift();
  const dir = join(options.pluginsDirectory, ref.pluginId);
  await mkdir(dir, { recursive: true });
  const descriptor: PluginDescriptor = {
    id: "fixture",
    version: "1",
    name: "fixture",
    kind: "qa-automation-plugin",
    protocolVersion: 1,
    chains: [
      {
        id: "chain",
        revision: "1",
        title: "",
        description: "",
        selectionMode: "cases",
        supportsExecutionGroups: true,
        targetSchema: {},
        targetDefaults: {},
        cases: canonical.cases,
        presets: [],
      },
    ],
  };
  await writeFile(
    join(dir, "qa-plugin.json"),
    JSON.stringify({ id: ref.pluginId, entry: "p.mjs" }),
  );
  await writeFile(
    join(dir, "p.mjs"),
    `const task=${JSON.stringify(truncated.task)}, preview=${JSON.stringify(canonical.preview)};export async function createPlugin(){return {describe:async()=>(${JSON.stringify(descriptor)}),preview:async()=>structuredClone(preview),start:async()=>structuredClone(task),list:async()=>[${JSON.stringify(canonical.task)}],detail:async()=>({task:${JSON.stringify(canonical.task)},record:${JSON.stringify({ ...canonical, task: truncated.task })},logs:"live"}),stop:async()=>{},shutdown:async()=>{}}}`,
  );
  const host = new PluginHost(options);
  assert.deepEqual((await host.load()).errors, []);
  const preview = await host.preview(ref.pluginId, canonical.request);
  preview.expectedItems!.splice(0); // Mutating the consumer's copy cannot shrink the receipt.
  const start = await host.start(ref.pluginId, preview.id);
  assert.equal(start.phase.label, "结果不完整");
  const liveDetail = await host.detail(ref);
  assert.equal(liveDetail.task.outcome, "unknown");
  assert.equal(liveDetail.task.items.length, 2);
  assert.equal(liveDetail.task.items[0].status, "passed");
  assert.equal(liveDetail.record?.task.items.length, 1);
  assert.equal(liveDetail.record?.task.outcome, "passed");
  assert.match(liveDetail.task.errors.join("；"), /随附归档结果不完整.*组B/);
  const listed = (await host.list()).tasks[0];
  assert.equal(listed.outcome, "unknown");
  assert.equal(listed.items.length, 2);
  assert.match(listed.errors.join("；"), /随附归档结果不完整.*组B/);
  const path = join(options.outputDirectory, ref.pluginId, ref.taskId);
  await mkdir(path, { recursive: true });
  const raw = JSON.stringify(truncated);
  await writeFile(join(path, "record.json"), raw);
  await writeFile(join(path, "task.json"), JSON.stringify(truncated.task));
  await writeFile(join(path, "report.txt"), "evidence");
  await host.shutdown();
  for (const pluginsDirectory of [
    options.pluginsDirectory,
    join(root, "empty"),
  ]) {
    const reader = new PluginHost({ ...options, pluginsDirectory });
    await reader.load();
    assert.equal((await reader.list()).tasks[0].phase.label, "结果不完整");
    const detail = await reader.detail(ref);
    assert.equal(detail.task.outcome, "unknown");
    assert.ok(detail.task.errors.some((e) => e.includes("组B")));
    assert.equal(detail.task.items[0].status, "passed");
    assert.equal(detail.record?.task.outcome, "passed");
    assert.equal(detail.logs, "retained-log");
    assert.equal(await reader.artifact(ref, "report"), "evidence");
    assert.equal(await readFile(join(path, "record.json"), "utf8"), raw);
    await reader.shutdown();
  }
  const onlyManifestChanged = structuredClone(canonical);
  onlyManifestChanged.preview.expectedItems!.shift();
  await writeFile(
    join(path, "record.json"),
    JSON.stringify(onlyManifestChanged),
  );
  const check = new PluginHost({
    ...options,
    pluginsDirectory: join(root, "empty"),
  });
  await check.load();
  const changed = await check.detail(ref);
  assert.equal(changed.record?.task.items.length, 2);
  assert.equal(changed.task.phase.label, "结果不完整");
  assert.match(changed.task.errors.join("；"), /归档/);
  const tampered = structuredClone(canonical);
  tampered.task.items[0].caseId = "wrong-case-id";
  await writeFile(join(path, "record.json"), JSON.stringify(tampered));
  const wrong = await check.detail(ref);
  assert.equal(wrong.record?.task.items[0].caseId, "wrong-case-id");
  assert.match(wrong.task.errors.join("；"), /结果归属不一致/);
  await check.shutdown();
});

test("legacy ready member IDs can be reconciled without treating target queues or deferred ranges as case plans", () => {
  const { request, preview, task } = sample();
  const allMembers = request.collection.groups!.flatMap((g) => g.members);
  delete request.collection.groups;
  request.collection.cases = allMembers;
  delete preview.expectedItems;
  delete preview.groups;
  preview.items = allMembers.map((m) => ({
    id: m.instanceId,
    title: m.instanceId,
    status: "ready",
  }));
  const partial = { ...task, items: task.items.slice(0, 1) };
  assert.equal(
    accountResults(partial, confirmedScope(request, preview, false)).phase
      .label,
    "结果不完整",
  );
  assert.equal(
    accountResults(partial, confirmedScope(request, preview, true)),
    partial,
  );
  assert.equal(
    accountResults(
      partial,
      confirmedScope(request, { ...preview, resolvedCount: null }, false),
    ),
    partial,
  );
  const unrelatedLegacy = {
    ...partial,
    items: [{ ...partial.items[0], instanceId: undefined }],
  };
  assert.equal(
    accountResults(unrelatedLegacy, confirmedScope(request, preview, false)),
    unrelatedLegacy,
  );
});
