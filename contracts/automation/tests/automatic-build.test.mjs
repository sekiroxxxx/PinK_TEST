import assert from "node:assert/strict";
import { test } from "node:test";
import { automaticBuildFixture } from "./fixtures/automatic-build.mjs";
import {
  recordSchema,
  pluginSchema,
  previewSchema,
  requestSchema,
  discoveryCheckpointSchema,
} from "../dist/index.js";

test("automatic preview and archives retain deferred counts, project identity and per-platform scope", () => {
  const f = automaticBuildFixture();
  for (const [schema, value] of [
    [pluginSchema, f.descriptor],
    [requestSchema, f.request],
    [previewSchema, f.preview],
    [recordSchema, f.record],
    [recordSchema, f.interrupted],
  ])
    assert.deepEqual(schema.parse(value), value);
  for (const row of f.task.discoveries) {
    const checkpoint = {
      taskId: f.task.id,
      requestId: f.task.requestId,
      ...row,
    };
    assert.deepEqual(discoveryCheckpointSchema.parse(checkpoint), checkpoint);
  }
  assert.equal(f.retry.creationCount, 1);
  assert.deepEqual(
    f.retry.attempts.map((a) => a.creationReceiptId),
    ["create-B", "create-B"],
  );
  assert.equal(f.preview.plannedSubmissions, null);
});
test("automatic requests exclude manual groups and definition catalogs", () => {
  const { request } = automaticBuildFixture();
  for (const mixed of [
    { ...request, definitions: [] },
    { ...request, targetDefinitions: [] },
    { ...request, collection: { ...request.collection, groups: [] } },
  ])
    assert.equal(requestSchema.safeParse(mixed).success, false);
});
