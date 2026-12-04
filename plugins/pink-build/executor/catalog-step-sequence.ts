import { caseContract } from "./case-contract.js";
import type { BuildCase } from "./build-cases.js";
import type { BuildStep, BuildStepCase } from "./build-steps-contract.js";
import type { CaseValue, CaseValues, FinalCase } from "./finalized-cases.js";
import { preparationFields } from "./configuration-step-values.js";
import {
  catalogParameterFields,
  catalogRequiredBuildFields,
  catalogTaskParameters,
} from "./catalog-task-parameters.js";

export function catalogRetainedFields(c: FinalCase) {
  return c.retained.filter(
    (field) => !(field === "wasmCompressionMode" && c.inputs?.nativeCodeBundleMode === "asmjs"),
  );
}

const languagePrefix = "packages.localization-editor.";
const languageMap = languagePrefix + "targetLanguageMap";
const defaultLanguage = languagePrefix + "defaultLanguage";
const fallbackLanguage = languagePrefix + "fallbackLanguage";
const languageFields = [languageMap, defaultLanguage, fallbackLanguage];
const baselineLanguages = { [defaultLanguage]: "en", [fallbackLanguage]: "zh-Hans" };
const requiredLocales = ["zh-Hans", "en"];
const dualLanguageMap = Object.fromEntries(
  requiredLocales.map((locale) => [locale, { locale, value: true }]),
);

export function localizationCaseMode(scenario?: string) {
  switch (scenario) {
    case "conditional.l10n.languages":
    case "conditional.l10n.source-only":
      return "build";
    case "conditional.l10n.subset":
      return "subset";
    case "conditional.l10n.default-switch":
      return "persist";
    case "conditional.l10n.empty":
    case "conditional.l10n.empty-build":
      return "empty";
  }
}

/** Expand existing ordered targets into visible, individually composable operations. */
export function catalogStepSequence(item: BuildCase, restoreAfterBuild = false): BuildStepCase {
  const c = item.finalized!,
    inputs = c.inputs ?? {},
    platform = item.platform;
  const localization = localizationCaseMode(c.scenario);
  const packaging = c.scenario === "conditional.engine.packaging";
  const presets = c.scenario === "conditional.engine.presets" ? c.binding?.presetIds : undefined;
  const bundles =
    c.scenario === "conditional.resources.bundles" &&
    !c.blockers.some((blocker) => blocker.reason.startsWith("Bundle 专项"))
      ? c.binding?.bundles
      : undefined;
  const presetField = "engineModulesConfigKey";
  const presetOverrides = [
    "overwriteProjectSettings.includeModules.physics",
    "overwriteProjectSettings.includeModules.physics-2d",
    "overwriteProjectSettings.macroConfig.cleanupImageCache",
  ];
  const candidateInitial =
    c.scenario === "conditional.native.candidates" && c.binding?.values
      ? c.binding.initialValues
      : undefined;
  const physics = "overwriteProjectSettings.includeModules.physics-2d";
  const currentInputs = new Set(c.currentInputs ?? []);
  const values = Object.fromEntries(
    Object.entries(inputs).filter(([key]) => !currentInputs.has(key)),
  );
  const restoreConfiguration =
    restoreAfterBuild || c.group === "conditional" || c.endpoint === "ui";
  const parametersOnly = c.executionOperation === "check-build-parameters";
  const retained = catalogRetainedFields(c);
  const prefix = `packages.${platform}.`,
    encrypted = prefix + "encrypted",
    zip = prefix + "compressZip";
  const globalText = prefix + "globalVariable",
    adapter = prefix + "globalAdapter";
  const hiddenText = values[adapter] === true && globalText in values;
  const hiddenZip = values[encrypted] === false && zip in values;
  const asmjs = values.nativeCodeBundleMode === "asmjs";
  const keys = Object.keys(values);
  const fields = new Set([
    ...keys,
    ...c.retained,
    ...keys.flatMap((key) => preparationFields(key, values[key]) ?? []),
    ...(keys.includes("startScene") || keys.includes("scenes") ? ["startScene", "scenes"] : []),
    ...(hiddenZip ? ["debug"] : []),
    ...(keys.includes("packages.google-play.customIcon")
      ? ["packages.google-play.customIconFile"]
      : []),
  ]);
  if (localization) languageFields.forEach((field) => fields.add(field));
  if (presets) [presetField, ...presetOverrides].forEach((field) => fields.add(field));
  if (bundles) fields.add("bundleConfigs");
  let page = "open";
  const steps: BuildStep[] = [
    { id: "open", op: "config.open" },
    { id: "ready", op: "config.ready", page },
  ];
  if (candidateInitial && Object.keys(candidateInitial).length) {
    steps.push({
      id: "candidate-prerequisites",
      op: "config.require",
      page,
      expected: {
        matches: candidateInitial,
        choices: (c.candidateChoiceFields ?? Object.keys(candidateInitial)).flatMap((field) => {
          const value = c.binding!.values![field];
          const selected = Array.isArray(value) ? value : [value];
          const candidates = selected.filter(
            (item): item is string | number => typeof item === "string" || typeof item === "number",
          );
          return candidates.length === selected.length && candidates.length
            ? [{ field, values: candidates.map(String), enabled: true }]
            : [];
        }),
      },
    });
  }
  if (restoreConfiguration && fields.size)
    steps.push({ id: "original", op: "record", page, fields: [...fields] });
  if (retained.length) steps.push({ id: "retained", op: "retain", page, fields: retained });
  let index = 0;
  const id = (name: string) => `${name}-${++index}`;
  const ready = () => steps.push({ id: id("ready"), op: "config.ready", page });
  const prepare = (field: string, value: CaseValue) =>
    steps.push({ id: id("prepare"), op: "config.prepare", page, field, value });
  const set = (field: string, value: CaseValue) => {
    steps.push({ id: id("set"), op: "set", page, field, value });
    ready();
  };
  const readValues = (expected: CaseValues) => {
    const snapshot = id("observe");
    steps.push(
      { id: snapshot, op: "read", page, fields: Object.keys(expected) },
      { id: id("check"), op: "assert", check: "values", snapshot, values: expected },
    );
    return snapshot;
  };
  const readAssert = (field: string, value: CaseValue) => readValues({ [field]: value });
  if (localization) {
    const baseline = localization !== "build";
    const exactDualLanguage = localization === "subset" || localization === "persist";
    steps.push({
      id: "localization-ready",
      op: "config.require",
      page,
      expected: {
        visible: languageFields,
        choices: [
          { field: languageMap, values: requiredLocales, ...(baseline ? { checked: true } : {}) },
        ],
        ...(baseline
          ? {
              matches: {
                ...baselineLanguages,
                ...(exactDualLanguage ? { [languageMap]: dualLanguageMap } : {}),
              },
            }
          : {}),
      },
    });
    const afterSelection = c.localizationAfterSelection;
    const selectedLanguageValues = afterSelection
      ? {
          [defaultLanguage]: afterSelection.defaultLanguage,
          [fallbackLanguage]: afterSelection.fallbackLanguage,
        }
      : baselineLanguages;
    if (localization === "subset") {
      set(languageMap, values[languageMap]);
      readValues({ [languageMap]: values[languageMap], ...selectedLanguageValues });
    }
    if (localization === "empty") {
      set(languageMap, {});
      readValues({ [languageMap]: {}, ...selectedLanguageValues });
      for (const field of [defaultLanguage, fallbackLanguage])
        steps.push({
          id: id("editable"),
          op: "assert",
          check: "state",
          field,
          expected: { disabled: afterSelection?.disabled ?? false },
        });
    }
  }
  if (presets?.length === 2 && presets.every((value) => typeof value === "string")) {
    const [base, alternate] = presets;
    set(presetField, base);
    steps.push({ id: "preset-baseline", op: "read", page, fields: presetOverrides });
    set(presetField, alternate);
    readAssert(presetField, alternate);
    steps.push({
      id: "preset-preserves-overrides",
      op: "assert",
      check: "unchanged",
      page,
      snapshot: "preset-baseline",
      fields: presetOverrides,
      ifVisible: true,
    });
    const targets = Object.entries(c.binding?.values ?? {}).filter(
      ([field]) => field !== presetField,
    );
    for (const [field, value] of targets) set(field, value);
    if (targets.length)
      steps.push({
        id: "preset-overrides",
        op: "read",
        page,
        fields: targets.map(([field]) => field),
      });
    set(presetField, base);
    readAssert(presetField, base);
    if (targets.length)
      steps.push({
        id: "preset-return-preserves-overrides",
        op: "assert",
        check: "unchanged",
        page,
        snapshot: "preset-overrides",
        fields: targets.map(([field]) => field),
        ifVisible: true,
      });
  }
  const builtinBundles = [
    { name: "main", root: "" },
    { name: "internal", root: "" },
  ];
  if (bundles) {
    for (const choice of [[bundles[0]], bundles, [bundles[1]]]) {
      const selected = [...builtinBundles, ...choice]
        .map((bundle) => bundle.root || bundle.name)
        .sort();
      set("bundleConfigs", selected);
      readAssert("bundleConfigs", selected);
    }
  }
  if (packaging) {
    set(physics, values[physics]);
    for (const mode of ["wasm", "both", "asmjs", "both"]) {
      if (mode === "asmjs") {
        set("wasmCompressionMode", false);
        readAssert("wasmCompressionMode", false);
      }
      set("nativeCodeBundleMode", mode);
      readAssert("nativeCodeBundleMode", mode);
      if (mode === "asmjs")
        steps.push({
          id: id("hidden"),
          op: "assert",
          check: "hidden",
          page,
          field: "wasmCompressionMode",
        });
      else
        for (const compression of [false, true]) {
          set("wasmCompressionMode", compression);
          readAssert("wasmCompressionMode", compression);
        }
    }
  }
  const hidden: string[] = [];
  const hiddenAssertions: Array<{ field: string; observed?: string }> = [];
  if (hiddenText) {
    set(adapter, false);
    set(globalText, values[globalText]);
    hiddenAssertions.push({
      field: globalText,
      observed: readAssert(globalText, values[globalText]),
    });
  }
  if (hiddenZip) {
    prepare(encrypted, true);
    set(encrypted, true);
    set(zip, values[zip]);
    hiddenAssertions.push({ field: zip, observed: readAssert(zip, values[zip]) });
  }
  const visibleValues = { ...values };
  if (presets?.length === 2 && !Object.hasOwn(visibleValues, presetField))
    visibleValues[presetField] = presets[0];
  if (bundles)
    visibleValues.bundleConfigs = [...builtinBundles, bundles[1]]
      .map((bundle) => bundle.root || bundle.name)
      .sort();
  if (localization === "empty")
    Object.assign(visibleValues, baselineLanguages, {
      [languageMap]: dualLanguageMap,
    });
  let iconFile = false,
    expandedNetwork = false;
  const ordered = caseContract.orderedKeys(inputs, c.configurationOrder);
  const writeOrder = localization
    ? [...ordered.filter((key) => !languageFields.includes(key)), ...languageFields]
    : ordered;
  const targets = localization === "empty" ? visibleValues : values;
  for (const key of writeOrder) {
    if (!Object.hasOwn(targets, key) && !currentInputs.has(key)) continue;
    // The persistence case varies the two dropdowns while preserving the selected languages.
    if (localization === "persist" && key === languageMap) continue;
    if (currentInputs.has(key)) {
      if (key === "packages.huawei-agc.apiLevel" && c.endpoint === "build") {
        steps.push({ id: id("prepare"), op: "config.prepare", page, field: key });
        ready();
        continue;
      }
      // Preserve the IDs of subsequent steps when a write is replaced by the final read.
      index += 2;
      continue;
    }
    if (
      (hiddenText && key === globalText) ||
      (hiddenZip && key === zip) ||
      (asmjs && key === "wasmCompressionMode")
    )
      continue;
    if (key === "packages.openpaas.appid") {
      steps.push({
        id: id("game"),
        op: "input.openpaas-game",
        page,
        value: values[key],
        ...(c.scenario === "conditional.openpaas.game-switch" ? { requireChange: true } : {}),
      });
      ready();
      continue;
    }
    if (
      key === "packages.google-play.customIcon" &&
      !["default", "custom"].includes(String(values[key]))
    ) {
      steps.push({ id: id("icon"), op: "input.google-icon", page, file: values[key] });
      visibleValues[key] = "custom";
      iconFile = true;
      ready();
      continue;
    }
    if (key.includes("networkTimeout.") && !expandedNetwork) {
      steps.push({
        id: id("expand"),
        op: "config.expand",
        page,
        section: "network-timeout",
      });
      expandedNetwork = true;
    }
    if (preparationFields(key, values[key])) prepare(key, values[key]);
    set(key, targets[key]);
  }
  if (localization === "persist") {
    readValues(Object.fromEntries(languageFields.map((field) => [field, values[field]])));
    steps.push({ id: "persist-close", op: "config.close", page });
    page = "persist-open";
    steps.push({ id: page, op: "config.open" });
    ready();
  }
  if (asmjs) hiddenAssertions.push({ field: "wasmCompressionMode" });
  for (const entry of hiddenAssertions) {
    const ref = id("hidden");
    hidden.push(ref);
    steps.push({ id: ref, op: "assert", check: "hidden", page, ...entry });
    delete visibleValues[entry.field];
  }
  if (retained.length)
    steps.push({
      id: "check-retained",
      op: "assert",
      check: "retained",
      page,
      retained: "retained",
    });
  if (c.endpoint === "build" && platform === "openpaas")
    steps.push({ id: "game-ready", op: "assert", check: "openpaas-ready", page });
  const readFields = [
    ...new Set([
      ...Object.keys(visibleValues),
      ...(c.endpoint === "build" && !parametersOnly
        ? catalogRequiredBuildFields(platform).filter(
            (field) =>
              !retained.includes(field) && !hiddenAssertions.some((entry) => entry.field === field),
          )
        : []),
      ...(c.currentInputs ?? []),
      ...keys
        .flatMap((key) => preparationFields(key, values[key]) ?? [])
        .filter(
          (key) => !hiddenAssertions.some((item) => item.field === key) && !retained.includes(key),
        ),
      ...(iconFile ? ["packages.google-play.customIconFile"] : []),
      ...(platform === "openpaas"
        ? ["packages.openpaas.appid", "packages.openpaas.versionName"]
        : []),
    ]),
  ];
  if (readFields.length) {
    steps.push({
      id: "final",
      op: "read",
      page,
      fields: readFields,
      ...(c.endpoint === "build"
        ? {
            scope: "build" as const,
            ...(retained.length ? { retained: "retained" } : {}),
            ...(hidden.length ? { hidden } : {}),
          }
        : {}),
    });
    if (Object.keys(visibleValues).length)
      steps.push({
        id: "values",
        op: "assert",
        check: "values",
        snapshot: "final",
        values: visibleValues,
      });
  }
  if (c.endpoint === "build") {
    const candidateFields = Object.keys(candidateInitial ?? {}).filter((field) =>
      readFields.includes(field),
    );
    const captured = catalogParameterFields([
      ...readFields,
      ...retained,
      ...hiddenAssertions.map(({ field }) => field),
    ]).filter((field) => !candidateFields.includes(field));
    const capturedParameters = catalogTaskParameters(platform, captured, retained);
    if (bundles)
      capturedParameters.bundleConfigs = {
        comparison: "bundle-selection",
        bundles: [...builtinBundles, bundles[1]],
      };
    steps.push(
      {
        id: "submit",
        op: "build.submit",
        page,
        snapshot: "final",
        verification: {
          ...(candidateFields.length
            ? { parameters: Object.fromEntries(candidateFields.map((field) => [field, field])) }
            : {}),
          capturedParameters,
          noNextStages: platform !== "openpaas",
        },
      },
      { id: "wait", op: "build.wait", task: "submit" },
    );
    if (!parametersOnly)
      steps.push({
        id: "success",
        op: "assert",
        check: "build-result",
        task: "submit",
        result: "wait",
        expected: { state: "success", parameters: true, successCard: true },
      });
  }
  return {
    caseId: item.caseId,
    platform,
    steps,
    finally: [
      { id: "cleanup", op: "config.open" },
      ...(restoreConfiguration && fields.size
        ? [{ id: "restore", op: "restore" as const, page: "cleanup", record: "original" }]
        : []),
      { id: "close", op: "config.close", page: "cleanup" },
    ],
  };
}
