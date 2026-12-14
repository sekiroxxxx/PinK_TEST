import assert from "node:assert/strict";
import { test } from "node:test";
import { taskSchema } from "@qa/automation-contracts";
import {
  automaticBuildTarget,
  automaticPreviewMatches,
  automaticRetryVersion,
  automaticVersions,
  clearAgcApprovals,
  creatorSettingsSchema,
  effectiveAgcMaterial,
  setAgcMaterial,
  updateAutomaticMaterials,
  type AutomaticBuildVersion,
  type CreatorSettings,
} from "./automaticBuild.js";

const common = "/fixture/common.json";
const custom = "/fixture/custom.json";
const settings: CreatorSettings = {
  defaultTemplate: "hello-world",
  projectRoot: "/fixture/projects",
  agcServiceConfigPath: common,
  replaceAgcServiceConfig: true,
};
const a: AutomaticBuildVersion = {
  launchMode: "dashboard",
  dashboardPath: "/fixture/Dashboard.app",
  version: "3.8.7",
  creatorPath: "/fixture/Creator.app",
  versionItemId: "A",
};
const b: AutomaticBuildVersion = {
  ...a,
  versionItemId: "B",
  projectPath: "/fixture/B",
};
const round = { creatorSettings: settings, target: { versionItems: [a, b] } };

test("automatic requests keep file inheritance, an explicit refusal, and independent override permissions", () => {
  const draft = setAgcMaterial(round, "B", { agcServiceConfigPath: custom });
  const target = automaticBuildTarget(
    draft.creatorSettings,
    draft.target.versionItems,
  );
  assert.deepEqual(effectiveAgcMaterial(target, target.versionItems[0]), {
    source: "default",
    path: common,
    replace: true,
  });
  assert.deepEqual(effectiveAgcMaterial(target, target.versionItems[1]), {
    source: "override",
    path: custom,
    replace: false,
  });
  assert.equal("agcServiceConfigPath" in target.versionItems[0], false);
  assert.equal("replaceAgcServiceConfig" in target.versionItems[1], false);
  const refused = setAgcMaterial(draft, "A", {
    replaceAgcServiceConfig: false,
  });
  const restored = JSON.parse(JSON.stringify(refused));
  const rows = automaticVersions(restored.target.versionItems)!;
  const stored = creatorSettingsSchema.parse(restored.creatorSettings);
  assert.equal(
    automaticBuildTarget(stored, rows).versionItems[0].replaceAgcServiceConfig,
    false,
  );
  assert.equal(automaticPreviewMatches(target, refused), false);
  const reset = setAgcMaterial(draft, "B", {});
  assert.deepEqual(reset.target.versionItems[1], b);
  assert.equal(
    effectiveAgcMaterial(settings, reset.target.versionItems[1]).replace,
    true,
  );
  assert.equal(automaticPreviewMatches(target, reset), false);
  assert.equal(automaticPreviewMatches(target, draft), true);
  assert.equal(
    automaticPreviewMatches(
      target,
      setAgcMaterial(draft, undefined, {
        agcServiceConfigPath: "/changed.json",
      }),
    ),
    false,
  );
});

test("newly added and retargeted versions require explicit consent, while reorder preserves existing scope", () => {
  const changed = updateAutomaticMaterials(round, {
    ...round,
    target: { versionItems: [b, a, { ...a, versionItemId: "C" }] },
  });
  assert.equal(changed.target.versionItems[2].replaceAgcServiceConfig, false);
  assert.equal(
    effectiveAgcMaterial(settings, changed.target.versionItems[2]).path,
    common,
  );
  assert.deepEqual(changed.target.versionItems.slice(0, 2), [b, a]);
  assert.equal(
    automaticPreviewMatches(automaticBuildTarget(settings, [a, b]), changed),
    false,
  );
  for (const edit of [
    { creatorPath: "/other.app" },
    { projectPath: "/fixture/other" },
    { template: "gi" as const },
    { dashboardPath: "/other-dashboard.app" },
  ]) {
    const moved = updateAutomaticMaterials(round, {
      ...round,
      target: { versionItems: [{ ...a, ...edit }, b] },
    });
    assert.equal(moved.target.versionItems[0].replaceAgcServiceConfig, false);
    assert.deepEqual(moved.target.versionItems[1], b);
  }
  const changedRoot = updateAutomaticMaterials(round, {
    ...round,
    creatorSettings: { ...settings, projectRoot: "/other" },
  });
  assert.equal(
    changedRoot.target.versionItems[0].replaceAgcServiceConfig,
    false,
  );
  assert.deepEqual(changedRoot.target.versionItems[1], b);
  const granted = setAgcMaterial(changed, "C", {
    replaceAgcServiceConfig: true,
  });
  assert.equal(granted.target.versionItems[2].replaceAgcServiceConfig, true);
});

test("a one-shot grant follows its file only; consumption keeps paths, explicit false and the frozen request", () => {
  const independent = setAgcMaterial(round, "A", {
    agcServiceConfigPath: custom,
    replaceAgcServiceConfig: true,
  });
  const refused = setAgcMaterial(independent, "B", {
    replaceAgcServiceConfig: false,
  });
  const target = automaticBuildTarget(settings, refused.target.versionItems);
  const next = clearAgcApprovals(refused);
  assert.equal(next.creatorSettings.replaceAgcServiceConfig, undefined);
  assert.equal(next.creatorSettings.agcServiceConfigPath, common);
  assert.equal(next.target.versionItems[0].replaceAgcServiceConfig, undefined);
  assert.equal(next.target.versionItems[0].agcServiceConfigPath, custom);
  assert.equal(next.target.versionItems[1].replaceAgcServiceConfig, false);
  assert.equal(target.replaceAgcServiceConfig, true);
  assert.equal(target.versionItems[0].replaceAgcServiceConfig, true);
  assert.equal(automaticPreviewMatches(target, next), false);
  const granted = setAgcMaterial(round, "A", { replaceAgcServiceConfig: true });
  const replaced = setAgcMaterial(granted, undefined, {
    agcServiceConfigPath: custom,
  });
  assert.equal(
    replaced.target.versionItems[0].replaceAgcServiceConfig,
    undefined,
  );
  const noFile = setAgcMaterial(round, undefined, {});
  assert.deepEqual(effectiveAgcMaterial(noFile.creatorSettings, a), {
    source: "none",
    path: "",
    replace: false,
  });
});

test("a retry keeps the original project, receipt and effective file without reusing permission", async () => {
  const { automaticBuildFixture } = await import(
    new URL(
      "../../../../contracts/automation/tests/fixtures/automatic-build.mjs",
      import.meta.url,
    ).href
  );
  const task = taskSchema.parse(automaticBuildFixture().task);
  task.requestedTarget = automaticBuildTarget(settings, [a, b]);
  task.discoveries = [{ targetItemId: "A", status: "pending", platforms: [] }];
  const row = {
    id: "A",
    target: a,
    actual: {
      status: "blocked",
      projectPath: "/fixture/created",
      creationReceiptId: "original",
    },
  };
  const retry = automaticRetryVersion(task, row)!;
  assert.equal(retry.agcServiceConfigPath, common);
  assert.equal(retry.replaceAgcServiceConfig, undefined);
  assert.equal(retry.projectPath, row.actual.projectPath);
  assert.equal(retry.creationReceiptId, "original");
  assert.equal("projectRoot" in automaticBuildTarget(settings, [retry]), false);
  const override = automaticRetryVersion(task, {
    ...row,
    target: {
      ...a,
      agcServiceConfigPath: custom,
      replaceAgcServiceConfig: false,
    },
  })!;
  assert.equal(override.agcServiceConfigPath, custom);
  assert.equal(override.replaceAgcServiceConfig, false);
  assert.equal(
    automaticRetryVersion({ ...task, outcome: "unknown" }, row),
    undefined,
  );
});
