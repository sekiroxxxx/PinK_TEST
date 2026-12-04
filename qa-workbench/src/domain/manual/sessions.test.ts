import { test } from "node:test";
import assert from "node:assert/strict";
import { createManualRun, createAutomationFollowUp } from "./sessions.js";
import { recordSchema } from "@qa/automation-contracts";
import { contentSchema } from "../../shared/content.js";
test("manual run freezes chosen routes, nested order and target independently of later edits", () => {
  const content = contentSchema.parse({
    kind: "qa-test-content",
    schemaVersion: 1,
    id: "library",
    name: "library",
    groups: [
      {
        id: "group",
        title: "组",
        units: [
          {
            id: "a",
            title: "链路A",
            steps: [],
            outline: [
              {
                kind: "group",
                id: "nested",
                title: "子组",
                target: "窗口A",
                children: [
                  {
                    kind: "step",
                    id: "step",
                    title: "检查",
                    action: "点击",
                    expected: "显示",
                  },
                ],
              },
            ],
          },
          {
            id: "b",
            title: "链路B",
            steps: [{ id: "other", title: "不选", action: "", expected: "" }],
          },
        ],
      },
    ],
  });
  const project = { id: "project", name: "工程", description: "" };
  const environment = {
    id: "env",
    projectId: "project",
    name: "环境",
    version: "旧",
    softwarePath: "",
    projectPath: "",
    materialsPath: "",
    notes: "",
  };
  const run = createManualRun({
    title: "检查",
    content,
    ids: ["a"],
    project,
    environment,
    version: "新",
  });
  assert.equal(run.items.length, 1);
  assert.equal(run.items[0].action, "点击");
  assert.equal(run.items[0].status, "unchecked");
  assert.equal(run.environment.version, "新");
  assert.equal(run.items[0].details?.at(-1)?.fields[0].value, "窗口A");
  project.name = "改名";
  content.groups[0].units[0].title = "改名";
  environment.notes = "改变";
  assert.equal(run.project.name, "工程");
  assert.equal(run.environment.notes, "");
  assert.match(run.items[0].group || "", /链路A/);
});
function automaticRecord() {
  return recordSchema.parse({
    kind: "qa-automation-record",
    schemaVersion: 1,
    plugin: { id: "backend", name: "backend", version: "1" },
    request: {
      requestId: "request",
      title: "group",
      chainId: "chain",
      target: {},
      collection: {
        id: "set",
        title: "set",
        pluginId: "backend",
        chainId: "chain",
        revision: "1",
        cases: [
          { instanceId: "member", caseId: "field", parameters: { value: 1 } },
        ],
      },
    },
    preview: {
      id: "preview",
      requestId: "request",
      pluginId: "backend",
      chainId: "chain",
      title: "group",
      canStart: true,
      reason: "fixture",
      selectedCount: 1,
      resolvedCount: 2,
      plannedSubmissions: 2,
      items: [],
    },
    task: {
      id: "task",
      pluginId: "backend",
      pluginVersion: "1",
      chainId: "chain",
      collectionId: "set",
      requestId: "request",
      title: "group",
      startedAt: "2026-11-26",
      lifecycle: "finished",
      outcome: "failed",
      phase: { id: "finished", label: "结束" },
      counts: { total: 2, completed: 2 },
      requestedTarget: {},
      items: ["desktop", "mobile"].map((target) => ({
        id: target,
        caseId: "field",
        title: "字段",
        target,
        status: "failed",
        checks: [],
        nativeTasks: [],
        evidence: [],
      })),
      errors: [],
    },
    cases: [
      {
        id: "field",
        title: "字段",
        summary: "fixture",
        revision: "1",
        parameters: { type: "object" },
        defaults: {},
        steps: [],
      },
    ],
    logs: "",
    artifacts: [],
  });
}
test("manual follow-ups distinguish platform instances of the same case and never change the automatic result", () => {
  const record = automaticRecord();
  const before = JSON.stringify(record),
    a = createAutomationFollowUp(record, record.task.items[0]),
    b = createAutomationFollowUp(record, record.task.items[1]);
  assert.notEqual(a.automationSource?.itemId, b.automationSource?.itemId);
  assert.match(a.title, /desktop/);
  assert.match(b.title, /mobile/);
  a.items[0].status = "passed";
  assert.equal(JSON.stringify(record), before);
});
test("a manual follow-up from two groups on the same target keeps only its group's evidence", () => {
  const record = automaticRecord(),
    collection = record.request.collection;
  collection.cases = [];
  collection.groups = ["基线", "对照"].map((title, i) => ({
    groupId: "g" + i,
    title,
    members: [
      { caseId: "field", instanceId: "m" + i, parameters: { value: !!i } },
    ],
  }));
  record.task.groups = collection.groups.map((g) => ({
    groupId: g.groupId,
    title: g.title,
    status: "failed",
    evidence: [{ title: "入口文件", path: g.groupId + "/index.html" }],
  }));
  record.task.items.forEach((item, i) =>
    Object.assign(item, {
      target: "desktop",
      groupId: "g" + i,
      instanceId: "m" + i,
    }),
  );
  const follow = createAutomationFollowUp(record, record.task.items[1]);
  assert.equal(follow.automationSource?.groupId, "g1");
  assert.equal(follow.automationSource?.instanceId, "m1");
  assert.match(follow.title, /对照/);
  const fields = follow.items[0].details?.[0].fields ?? [];
  assert.ok(fields.some((f) => f.value === "g1/index.html"));
  assert.ok(!fields.some((f) => f.value === "g0/index.html"));
});
