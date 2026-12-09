import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  prepareCasesResultSchema,
  recordSchema,
} from "@qa/automation-contracts";
import { PluginHost } from "./index.js";
import {
  accountResults,
  confirmedScope,
  validateGroupPlan,
} from "./result-accounting.js";
import { savedCollectionSchema } from "../../domain/automation/collections.js";
import {
  adoptTargetPreparation,
  beginTargetPreparation,
  receiveTargetPreparation,
  updateCaseTargets,
  targetDefinitionsForPreview,
} from "../../domain/automation/targetDrafts.js";
const { caseTargetFixture } = await import(
  new URL(
    "../../../../contracts/automation/tests/fixtures/case-targets.mjs",
    import.meta.url,
  ).href
);

test("version item prepares retain independent selections across late replies, target edits, failure and offline restore", () => {
  const f = caseTargetFixture(),
    descriptor = f.task.caseTargets;
  let draft = savedCollectionSchema.parse({
    target: f.request.target,
    collection: f.request.collection,
    pluginName: "sample",
    definitions: [],
    caseTargets: descriptor,
  });
  for (const p of f.prepare)
    draft = beginTargetPreparation(
      draft,
      descriptor,
      p.request.targetItemId,
      p.request.requestId,
    );
  for (const p of [...f.prepare].reverse())
    draft = receiveTargetPreparation(draft, descriptor, p.result);
  assert.deepEqual(
    targetDefinitionsForPreview(draft, descriptor),
    f.request.targetDefinitions,
  );
  assert.equal(receiveTargetPreparation(draft, descriptor, f.lateA), draft);
  const restored = savedCollectionSchema.parse(
    JSON.parse(JSON.stringify(draft)),
  );
  assert.deepEqual(
    targetDefinitionsForPreview(restored, descriptor),
    f.request.targetDefinitions,
  );
  draft = beginTargetPreparation(restored, descriptor, "B", "retry-B");
  const hold = prepareCasesResultSchema.parse({
    ...f.held,
    requestId: "retry-B",
  });
  draft = receiveTargetPreparation(draft, descriptor, hold);
  assert.deepEqual(
    draft.targetDrafts?.find((d) => d.targetItemId === "B")?.attempt
      ?.dispatchHold,
    hold.dispatchHold,
  );
  assert.equal(
    draft.collection.groups?.[0].members[0].parameters.compress,
    false,
  );
  assert.throws(() => targetDefinitionsForPreview(draft, descriptor), /B/);
  draft = beginTargetPreparation(draft, descriptor, "A", "stale");
  const rows = structuredClone(f.request.target.versionItems);
  rows[0].projectPath = "/another";
  draft = updateCaseTargets(draft, descriptor, rows);
  draft = updateCaseTargets(draft, descriptor, f.request.target.versionItems);
  assert.equal(
    receiveTargetPreparation(draft, descriptor, {
      ...f.lateA,
      requestId: "stale",
    }),
    draft,
  );
  assert.equal(
    draft.targetDrafts?.find((d) => d.targetItemId === "A")
      ?.preparedFingerprint,
    undefined,
  );
});

test("the selected target order freezes groups, result order is independent, native IDs are local to a target", () => {
  const f = caseTargetFixture(),
    { request, preview, task } = recordSchema.parse(f.record),
    descriptor = task.caseTargets!;
  request.collection.groups!.reverse(); // QA added B's group first.
  validateGroupPlan(request, preview, descriptor);
  const scope = confirmedScope(request, preview, false, descriptor);
  assert.equal(accountResults(task, scope), task);
  assert.equal(accountResults(f.missing.task, scope).outcome, "unknown");
  assert.equal(accountResults(f.misbound.task, scope).outcome, "unknown");
  const switched = structuredClone(preview);
  switched.expectedItems![0].targetItemId = "B";
  assert.throws(() => validateGroupPlan(request, switched, descriptor), /归属/);
  const noGroup = structuredClone(request);
  noGroup.collection.groups!.pop();
  assert.throws(() => validateGroupPlan(noGroup, preview, descriptor), /遗漏/);
  task.groups!.push({ ...task.groups![0], groupId: "extra" });
  assert.match(accountResults(task, scope).errors.join(" "), /原生任务重复/);
});

test("public host rejects swapped prepare replies, persists the confirmed scope and reopens evidence with the plugin removed", async (t) => {
  const f = caseTargetFixture();
  const root = await mkdtemp(join(tmpdir(), "qa-case-targets-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const options = {
    dataDirectory: join(root, "data"),
    outputDirectory: join(root, "out"),
    pluginsDirectory: join(root, "plugins"),
    nodePath: process.execPath,
  };
  const dir = join(options.pluginsDirectory, "sample");
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "qa-plugin.json"),
    JSON.stringify({ id: "sample", entry: "plugin.mjs" }),
  );
  await writeFile(join(dir, "sample.json"), JSON.stringify(f));
  await writeFile(
    join(dir, "plugin.mjs"),
    `import {readFile} from 'node:fs/promises';
    export async function createPlugin(){
      const f=JSON.parse(await readFile(new URL('sample.json',import.meta.url)));
      return {describe:async()=>f.descriptor,prepareCases:async()=>f.prepare[0].result,
        preview:async()=>f.preview,start:async()=>f.task,list:async()=>[],detail:async()=>({task:f.task,logs:""}),
        stop:async()=>{},shutdown:async()=>{}};
    }`,
  );
  const ref = { pluginId: "sample", taskId: f.task.id };
  const writer = new PluginHost(options);
  assert.deepEqual((await writer.load()).errors, []);
  assert.deepEqual(
    await writer.prepareCases("sample", f.prepare[0].request),
    f.prepare[0].result,
  );
  await assert.rejects(
    writer.prepareCases("sample", f.prepare[1].request),
    /编号不一致/,
  );
  await assert.rejects(
    writer.prepareCases("sample", {
      ...f.prepare[0].request,
      requestId: "new",
    }),
    /编号不一致/,
  );
  const plan = await writer.preview("sample", f.request);
  const task = await writer.start("sample", plan.id);
  assert.equal(task.outcome, "passed");
  await writer.shutdown();

  const archive = join(options.outputDirectory, "sample", f.task.id);
  for (const a of f.record.artifacts) {
    await mkdir(join(archive, a.path, ".."), { recursive: true });
    await writeFile(join(archive, a.path), a.id);
  }
  await writeFile(join(archive, "record.json"), JSON.stringify(f.missing));
  const reader = new PluginHost({
    ...options,
    pluginsDirectory: join(root, "empty"),
  });
  await reader.load();
  let detail = await reader.detail(ref);
  assert.equal(detail.record?.task.outcome, "passed");
  assert.equal(detail.task.outcome, "unknown");
  assert.equal(detail.actions, undefined);
  for (const a of f.record.artifacts)
    assert.equal(await reader.artifact(ref, a.id), a.id);
  const altered = structuredClone(f.record);
  altered.request.collection.groups[0].members[0].parameters.compress = true;
  await writeFile(join(archive, "record.json"), JSON.stringify(altered));
  detail = await reader.detail(ref);
  assert.match(detail.task.errors.join(" "), /确认的计划不一致/);
  await reader.shutdown();
});

test("an in-flight B receipt may precede A; misbound in-flight rows are reported without declaring missing terminal rows", () => {
  const f = caseTargetFixture(),
    scope = confirmedScope(f.request, f.preview, false, f.task.caseTargets);
  const partial = {
    ...f.task,
    lifecycle: "running",
    items: [f.task.items[0]],
    groups: [f.task.groups[0]],
  };
  assert.equal(accountResults(partial, scope), partial);
  const wrong = {
    ...partial,
    items: [{ ...partial.items[0], targetItemId: "A" }],
  };
  assert.match(accountResults(wrong, scope).errors.join(" "), /进度执行项归属/);
});

test("confirmed closure of A during B preparation updates only A's matching window observation", () => {
  const f = caseTargetFixture(),
    descriptor = f.task.caseTargets;
  f.request.collection.pluginId = "creator-build";
  let draft = savedCollectionSchema.parse({
    target: f.request.target,
    collection: f.request.collection,
    pluginName: "Creator",
    definitions: [],
    caseTargets: descriptor,
  });
  for (const p of f.prepare)
    draft = beginTargetPreparation(
      draft,
      descriptor,
      p.request.targetItemId,
      p.request.requestId,
    );
  draft = receiveTargetPreparation(draft, descriptor, f.prepare[0].result);
  const releasedTarget = {
    targetItemId: "A",
    requestId: "prepare-A",
    state: "closed",
    processState: "closed",
    pid: 1234,
  };
  const b = {
    ...f.prepare[1].result,
    actualTarget: { ...f.prepare[1].result.actualTarget, releasedTarget },
  };
  draft = receiveTargetPreparation(draft, descriptor, b);
  const a = draft.targetDrafts?.find((d) => d.targetItemId === "A");
  assert.equal(a?.attempt?.status, "ready");
  assert.equal(a?.attempt?.actualTarget?.state, "closed");
  assert.deepEqual(
    targetDefinitionsForPreview(draft, descriptor),
    f.request.targetDefinitions,
  );
  draft = beginTargetPreparation(draft, descriptor, "A", "prepare-A-again");
  assert.equal(receiveTargetPreparation(draft, descriptor, b), draft);
});

test("adopting a changed catalog affects only its target and retains another target's explicit false", () => {
  const f = caseTargetFixture(),
    descriptor = f.task.caseTargets;
  let draft = savedCollectionSchema.parse({
    target: f.request.target,
    collection: f.request.collection,
    pluginName: "sample",
    definitions: [],
    caseTargets: descriptor,
  });
  for (const p of f.prepare) {
    draft = beginTargetPreparation(
      draft,
      descriptor,
      p.request.targetItemId,
      p.request.requestId,
    );
    draft = receiveTargetPreparation(draft, descriptor, p.result);
  }
  draft = beginTargetPreparation(draft, descriptor, "B", "new-catalog");
  const fresh = structuredClone(f.prepare[1].result);
  fresh.requestId = "new-catalog";
  fresh.definitions[0].revision = "changed";
  draft = receiveTargetPreparation(draft, descriptor, fresh);
  assert.deepEqual(
    draft.targetDrafts?.find((b) => b.targetItemId === "B")?.definitions,
    f.prepare[1].result.definitions,
  );
  assert.throws(() => targetDefinitionsForPreview(draft, descriptor), /B/);
  draft = adoptTargetPreparation(draft, descriptor, "B");
  assert.equal(
    draft.collection.groups![0].members[0].parameters.compress,
    false,
  );
  assert.equal(draft.collection.groups![1].members.length, 0);
  assert.deepEqual(targetDefinitionsForPreview(draft, descriptor)[1], {
    targetItemId: "B",
    definitions: [],
  });
});
