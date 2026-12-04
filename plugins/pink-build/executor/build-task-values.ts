import { isDeepStrictEqual } from "node:util";
import type { Task } from "./common.js";
import type { CaseValues } from "./finalized-cases.js";
import { fieldFingerprint } from "./existing-platforms.js";
import type { SceneCandidate } from "./case-inputs.js";
import type { CapturedTaskParameter } from "./build-task-comparison.js";
import { catalogTaskParameters } from "./catalog-task-parameters.js";
function same(a: unknown, b: unknown): boolean {
  return Array.isArray(a) && Array.isArray(b)
    ? isDeepStrictEqual([...a].sort(), [...b].sort())
    : isDeepStrictEqual(a, b);
}
export interface TaskParameterEvidence {
  values: CaseValues;
  preserved: string[];
  sceneCandidates?: SceneCandidate[];
}

export function assertBuildTaskValues(
  task: Task,
  evidence: TaskParameterEvidence,
  phase: "submission" | "terminal" = "submission",
) {
  assertCapturedTaskParameters(
    task,
    evidence,
    catalogTaskParameters(
      task.platform,
      Object.keys(evidence.values),
      evidence.preserved,
      !!evidence.sceneCandidates,
    ),
    phase,
    task.platform !== "openpaas",
  );
}

export function assertCapturedTaskParameters(
  task: Task,
  evidence: TaskParameterEvidence,
  parameters: Record<string, CapturedTaskParameter>,
  phase: "submission" | "terminal",
  noNextStages = false,
  onCheck?: (field: string, passed: boolean) => void,
) {
  if (Object.keys(parameters).length && !task.caseOptions)
    throw new Error("任务没有四组参数观察快照");
  const options = task.caseOptions ?? {};
  const sceneId = (field: string, value: unknown) => {
    const candidates = evidence.sceneCandidates?.filter(
      (scene) => value === scene.uuid || value === scene.path,
    );
    if (candidates?.length !== 1) {
      onCheck?.(field, false);
      throw new Error(`四组任务参数不一致：${field}（场景身份未能独立对应）`);
    }
    return candidates[0].uuid;
  };
  for (const [key, rule] of Object.entries(parameters)) {
    if (!Object.hasOwn(evidence.values, key)) {
      if (rule.retained) continue;
      onCheck?.(key, false);
      throw new Error(`构建快照缺少任务参数基线：${key}`);
    }
    const ui = evidence.values[key];
    let expected: unknown = ui;
    let actual = Object.hasOwn(options, key) ? options[key] : undefined;
    switch (rule.comparison) {
      case "scene-identity":
        expected = sceneId(key, ui);
        actual = sceneId(key, actual);
        break;
      case "scene-selection":
        if (evidence.sceneCandidates && Array.isArray(ui))
          expected = ui.map((scene) => sceneId(key, scene));
        if (Array.isArray(actual)) actual = actual.map((scene: { uuid?: string }) => scene?.uuid);
        break;
      case "bundle-selection": {
        const bundles = rule.bundles!;
        const selected = bundles.map((bundle) => bundle.root || bundle.name);
        const matching =
          Array.isArray(actual) &&
          actual.length === bundles.length &&
          bundles.every(
            (bundle) =>
              Array.isArray(actual) &&
              actual.filter(
                (record) =>
                  record &&
                  record.name === bundle.name &&
                  record.root === bundle.root &&
                  record.output === true &&
                  (bundle.uuid === undefined || record.uuid === bundle.uuid),
              ).length === 1,
          );
        expected = true;
        actual = same(ui, selected) && matching;
        break;
      }
      case "selected-locales":
        expected = selectedLocales(ui);
        actual = selectedLocales(actual);
        break;
      case "source-maps":
        if (ui !== "inline") expected = ui === "true";
        break;
      case "wasm-compression":
        expected = ui === true ? "brotli" : actual === false ? false : undefined;
        break;
    }
    const signing = rule.sdkDebugSigning;
    const checksEffectiveSigning =
      signing &&
      phase === "terminal" &&
      task.state === "success" &&
      evidence.values[signing.enabledBy] === true &&
      options[signing.enabledBy] === true;
    if (checksEffectiveSigning) {
      switch (signing.compare) {
        case "path":
          expected = true;
          actual =
            typeof actual === "string" &&
            /[\\/]tools[\\/]keystore[\\/]debug\.keystore$/.test(actual);
          break;
        case "alias":
          expected = "debug_keystore";
          break;
        case "password":
          expected = fieldFingerprint("123456");
          break;
      }
    }
    const omittedEmpty =
      !checksEffectiveSigning &&
      actual === undefined &&
      rule.omitRetainedEmpty &&
      evidence.preserved.includes(key) &&
      (ui === "" || ui === fieldFingerprint(""));
    const omittedDefault =
      actual === undefined && rule.missingDefault !== undefined && same(ui, rule.missingDefault);
    const passed = same(actual, expected) || omittedEmpty || omittedDefault;
    onCheck?.(key, passed);
    if (!passed) throw new Error(`四组任务参数不一致：${key}（值已省略）`);
  }
  if (noNextStages && Array.isArray(task.options?.nextStages) && task.options.nextStages.length)
    throw new Error("普通平台提交包含后续阶段，超出仅构建范围");
}

function selectedLocales(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("L10N 任务目标语言映射格式不正确");
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => {
      if (
        !entry ||
        typeof entry !== "object" ||
        typeof entry.locale !== "string" ||
        typeof entry.value !== "boolean"
      )
        throw new Error("L10N 任务目标语言条目格式不正确");
      return entry.value;
    }),
  );
}
