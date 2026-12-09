import assert from "node:assert/strict";
import { test } from "node:test";
import {
  pluginSchema,
  prepareCasesRequestSchema,
  prepareCasesResultSchema,
  requestSchema,
  previewSchema,
  taskSchema,
  recordSchema,
} from "../dist/index.js";
import { caseTargetFixture } from "./fixtures/case-targets.mjs";
test("independent target contracts round trip without losing ownership, including raw incomplete rows", () => {
  const f = caseTargetFixture();
  for (const [schema, value] of [
    [pluginSchema, f.descriptor],
    [requestSchema, f.request],
    [previewSchema, f.preview],
    [taskSchema, f.task],
    ...f.prepare.flatMap((p) => [
      [prepareCasesRequestSchema, p.request],
      [prepareCasesResultSchema, p.result],
    ]),
    [prepareCasesResultSchema, f.held],
    [recordSchema, f.record],
    [recordSchema, f.missing],
    [recordSchema, f.misbound],
  ]) {
    assert.deepEqual(schema.parse(value), value);
  }
});
test("incomplete prepare identity and cross-target snapshots are rejected", () => {
  const f = caseTargetFixture();
  assert.equal(
    prepareCasesRequestSchema.safeParse({
      ...f.prepare[0].request,
      requestId: undefined,
    }).success,
    false,
  );
  assert.equal(
    prepareCasesResultSchema.safeParse({ ...f.held, targetItemId: undefined })
      .success,
    false,
  );
  assert.equal(
    requestSchema.safeParse({ ...f.request, definitions: [] }).success,
    false,
  );
  f.request.collection.groups[0].targetItemId = "B";
  assert.equal(requestSchema.safeParse(f.request).success, false);
});
