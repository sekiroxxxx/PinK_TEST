import type { BuildCase } from "./build-cases.js";
import type { BuildStep, BuildStepCase } from "./build-steps-contract.js";
import type { CaseValue } from "./finalized-cases.js";

type Sample = readonly [value: CaseValue, input?: string];
const numericSamples: Sample[] = [[1], [0], [-1], [1.5], [0, ""]];
const versionCodes: Sample[] = [["1"], ["0"], ["-1"], ["1.5"], ["abc"], [""]];
const timeouts: Sample[] = [["8000"], ["0"], ["-1"], ["abc"], [""]];

type Validation = {
  fields: Array<{
    field: string;
    samples: Sample[];
    prompt?: (value: CaseValue) => "none" | "present" | undefined;
  }>;
  prepare?: { field: string; value: CaseValue };
  section?: "network-timeout";
};

function validation(scenario: string, platform: string): Validation | undefined {
  const prefix = `packages.${platform}.`;
  switch (scenario) {
    case "conditional.validation.web-numbers":
      return {
        prepare: { field: "binGroupConfig.enable", value: true },
        fields: ["resolution.designWidth", "resolution.designHeight"]
          .map((field) => ({
            field: prefix + field,
            samples: numericSamples,
          }))
          .concat({ field: "binGroupConfig.threshold", samples: numericSamples }),
      };
    case "conditional.validation.quick-version":
      return {
        fields: [
          { field: prefix + "versionCode", samples: versionCodes },
          { field: prefix + "versionName", samples: [["1.0.1"], ["qa-version"], [""]] },
        ],
      };
    case "conditional.validation.open-timeout":
      return {
        section: "network-timeout",
        fields: ["XMLHttpRequest", "Websocket", "uploadFile", "downloadFile"].map((field) => ({
          field: prefix + "networkTimeout." + field,
          samples: timeouts,
        })),
      };
    case "conditional.validation.android-identity":
      return { fields: [{ field: prefix + "packageName", samples: [["bad-name"]] }] };
    case "conditional.validation.windows-identity":
      return { fields: [{ field: prefix + "executableName", samples: [["bad/name"], [""]] }] };
    case "conditional.validation.aspect":
      return {
        ...(platform !== "android"
          ? { prepare: { field: prefix + "resizeableActivity", value: false } }
          : {}),
        fields: [
          {
            field: prefix + "maxAspectRatio",
            samples: [["2.2"], ["0"], ["-1"], ["abc"], [""]],
            prompt: (value) =>
              platform === "huawei-agc" ? "none" : value !== "2.2" ? "present" : undefined,
          },
        ],
      };
  }
}

function signingSteps(item: BuildCase): BuildStepCase | undefined {
  const definition = item.finalized!;
  const [parent, ...children] = definition.scenarioFields ?? [];
  if (!parent || !children.length) return;
  const native = parent.endsWith(".useDebugKeystore");
  const page = "open";
  const steps: BuildStep[] = [
    { id: page, op: "config.open" },
    { id: "original", op: "record", page, fields: [parent, ...children] },
    ...(native
      ? [
          {
            id: "legal-original",
            op: "config.require" as const,
            page,
            expected: { emptyWhen: [{ field: parent, value: true, children }] },
          },
        ]
      : []),
    { id: "custom-signing", op: "set", page, field: parent, value: false },
  ];
  for (const [index, field] of children.entries()) {
    steps.push(
      { id: `clear-${index}`, op: "input.clear-field", page, field },
      { id: `empty-${index}`, op: "assert", check: "empty", page, field },
    );
    const kind = definition.missingFieldPrompt;
    if (kind)
      steps.push({
        id: `prompt-${index}`,
        op: "assert",
        check: "prompt",
        field,
        expected: { kind },
      });
    steps.push({
      id: `recover-${index}`,
      op: "restore.fields",
      page,
      record: "original",
      fields: [field],
    });
  }

  const password = children.find((field) => field.endsWith(".keystorePassword"));
  const reference = definition.binding?.wrongPasswordRef;
  if (native && password && reference) {
    const value = { $material: reference };
    steps.push(
      { id: "wrong-password", op: "set", page, field: password, value },
      { id: "read-wrong-password", op: "read", page, fields: [password] },
      {
        id: "check-wrong-password",
        op: "assert",
        check: "values",
        snapshot: "read-wrong-password",
        values: { [password]: value },
      },
    );
  }
  steps.push({ id: "debug-signing", op: "set", page, field: parent, value: true });
  if (native)
    for (const [index, field] of children.entries()) {
      steps.push(
        { id: `debug-empty-${index}`, op: "assert", check: "empty", page, field },
        {
          id: `debug-disabled-${index}`,
          op: "assert",
          check: "state",
          field,
          expected: { disabled: true },
        },
      );
    }
  return {
    caseId: item.caseId,
    platform: item.platform,
    steps,
    finally: [
      { id: "cleanup", op: "config.open" },
      { id: "restore", op: "restore", page: "cleanup", record: "original" },
      { id: "close", op: "config.close", page: "cleanup" },
    ],
  };
}

function invalidJsonSteps(item: BuildCase): BuildStepCase {
  const definition = item.finalized!;
  const [field, packageField] = definition.scenarioFields!;
  const page = "open";
  const samples = definition.binding?.invalidJson;
  const steps: BuildStep[] = [
    { id: page, op: "config.open" },
    { id: "original", op: "record", page, fields: [field, packageField] },
    { id: "original-package", op: "read", page, fields: [packageField] },
    { id: "cancel-file-dialog", op: "input.cancel-file", page, field },
  ];
  if (samples?.length === 2 && samples.every((file) => typeof file === "string" && file.trim())) {
    steps.splice(1, 0, {
      id: "require-json-samples",
      op: "config.require",
      page,
      expected: {
        files: [
          { path: samples[0], format: "truncated-json" },
          { path: samples[1], format: "empty-json-object" },
        ],
      },
    });
    for (const [index, value] of samples.entries()) {
      const snapshot = `read-sample-${index}`;
      steps.push(
        { id: `set-sample-${index}`, op: "set", page, field, value },
        { id: snapshot, op: "read", page, fields: [field] },
        {
          id: `check-sample-${index}`,
          op: "assert",
          check: "values",
          snapshot,
          values: { [field]: value },
        },
        {
          id: `check-package-${index}`,
          op: "assert",
          check: "unchanged",
          page,
          snapshot: "original-package",
          fields: [packageField],
        },
      );
    }
  }
  return {
    caseId: item.caseId,
    platform: item.platform,
    steps,
    finally: [
      { id: "cleanup", op: "config.open" },
      { id: "restore", op: "restore", page: "cleanup", record: "original" },
      { id: "close", op: "config.close", page: "cleanup" },
    ],
  };
}

function appleInputSteps(item: BuildCase): BuildStepCase | undefined {
  const definition = item.finalized!;
  const scenario = definition.scenario;
  const inputs = Object.entries(definition.inputs ?? {});
  const textBoundary =
    scenario === "conditional.apple.invalid-identifier" ||
    scenario === "conditional.apple.invalid-name" ||
    scenario === "conditional.apple.invalid-version";
  const checkboxBoundary =
    scenario === "conditional.apple.metal-off" ||
    scenario === "conditional.ios.orientation-empty" ||
    scenario === "conditional.ios.target-empty";
  if ((!textBoundary && !checkboxBoundary) || !inputs.length) return;

  const page = "open";
  const fields = inputs.map(([field]) => field);
  const steps: BuildStep[] = [
    { id: page, op: "config.open" },
    { id: "ready", op: "config.ready", page },
    { id: "original", op: "record", page, fields },
    { id: "initial-state", op: "read", page, fields, observeState: true },
  ];
  if (scenario === "conditional.ios.orientation-empty")
    steps.push({
      id: "orientation-selected",
      op: "config.require",
      page,
      expected: { anyNonEmpty: fields },
    });
  if (scenario === "conditional.ios.target-empty")
    steps.push({
      id: "simulator-enabled",
      op: "config.require",
      page,
      expected: { matches: { ["packages.ios.osTarget.simulator"]: true } },
    });
  if (scenario === "conditional.apple.metal-off")
    steps.push({
      id: "metal-enabled",
      op: "config.require",
      page,
      expected: { differs: Object.fromEntries(inputs) },
    });
  let index = 0;
  for (const [field, input] of inputs) {
    const samples = textBoundary ? ["", input] : [input];
    if (scenario === "conditional.apple.invalid-version" && item.platform === "ios")
      samples.push("11.0");
    for (const value of samples) {
      const sequence = ++index;
      steps.push(
        { id: `input-${sequence}`, op: "set", page, field, value },
        { id: `read-${sequence}`, op: "read", page, fields, observeState: true },
      );
    }
  }
  return {
    caseId: item.caseId,
    platform: item.platform,
    steps,
    finally: [
      { id: "cleanup", op: "config.open" },
      { id: "restore", op: "restore", page: "cleanup", record: "original" },
      { id: "close", op: "config.close", page: "cleanup" },
    ],
  };
}

function encryptionBoundarySteps(item: BuildCase): BuildStepCase {
  const page = "open";
  const encrypted = "packages.mac.encrypted";
  const key = "packages.mac.xxteaKey";
  const zip = "packages.mac.compressZip";
  const fields = ["debug", encrypted, key, zip];
  const read = (id: string): BuildStep => ({ id, op: "read", page, fields, observeState: true });
  const set = (id: string, field: string, value: boolean): BuildStep => ({
    id,
    op: "set",
    page,
    field,
    value,
  });
  return {
    caseId: item.caseId,
    platform: item.platform,
    steps: [
      { id: page, op: "config.open" },
      { id: "ready", op: "config.ready", page },
      { id: "original", op: "record", page, fields },
      read("initial-state"),
      set("non-debug", "debug", false),
      set("enable-encryption", encrypted, true),
      { id: "clear-key", op: "input.clear-field", page, field: key },
      read("empty-key-state"),
      set("enable-compression", zip, true),
      set("disable-encryption", encrypted, false),
      read("encryption-off-state"),
      set("reenable-encryption", encrypted, true),
      read("compression-after-reenable"),
      set("debug-mode", "debug", true),
      read("debug-state"),
    ],
    finally: [
      { id: "cleanup", op: "config.open" },
      { id: "restore", op: "restore", page: "cleanup", record: "original" },
      { id: "close", op: "config.close", page: "cleanup" },
    ],
  };
}

function developerTeamSteps(item: BuildCase): BuildStepCase {
  const page = "open";
  const choice = "iosDeveloperTeamChoice";
  const team = "packages.ios.developerTeam";
  const device = "packages.ios.osTarget.iphoneos";
  const simulator = "packages.ios.osTarget.simulator";
  const value = item.finalized!.inputs![team];
  const fields = [device, simulator, choice, team];
  const steps: BuildStep[] = [
    { id: page, op: "config.open" },
    { id: "ready", op: "config.ready", page },
    { id: "original", op: "record", page, fields },
    // Enable the destination before changing the other option.
    { id: "enable-device", op: "set", page, field: device, value: true },
    { id: "disable-simulator", op: "set", page, field: simulator, value: false },
    {
      id: "select-team",
      op: "config.select",
      page,
      field: choice,
      fallback: { mode: "custom", field: team, value },
    },
    { id: "device-read", op: "read", page, fields },
    {
      id: "device-check",
      op: "assert",
      check: "values",
      snapshot: "device-read",
      values: { [device]: true, [simulator]: false },
    },
    { id: "enable-simulator", op: "set", page, field: simulator, value: true },
    { id: "combined-read", op: "read", page, fields },
    {
      id: "combined-check",
      op: "assert",
      check: "values",
      snapshot: "combined-read",
      values: { [device]: true, [simulator]: true },
    },
    {
      id: "team-retained",
      op: "assert",
      check: "unchanged",
      page,
      snapshot: "device-read",
      fields: [choice],
    },
    {
      id: "custom-text-retained",
      op: "assert",
      check: "unchanged",
      page,
      snapshot: "device-read",
      fields: [team],
      ifVisible: true,
    },
  ];
  return {
    caseId: item.caseId,
    platform: item.platform,
    steps,
    finally: [
      { id: "cleanup", op: "config.open" },
      { id: "restore", op: "restore", page: "cleanup", record: "original" },
      { id: "close", op: "config.close", page: "cleanup" },
    ],
  };
}

/** Expand the legacy samples into editable UI-only steps with one recovery record. */
export function catalogValidationSteps(item: BuildCase): BuildStepCase | undefined {
  const definition = item.finalized!;
  if (!definition.scenario || definition.endpoint !== "ui") return;
  if (definition.scenario === "conditional.validation.signing") return signingSteps(item);
  if (
    definition.scenario === "conditional.validation.agc-json" &&
    definition.scenarioFields?.length === 2
  )
    return invalidJsonSteps(item);
  if (definition.scenario === "conditional.mac.encryption-empty")
    return encryptionBoundarySteps(item);
  if (
    definition.scenario === "conditional.ios.device-team" &&
    definition.inputs?.["packages.ios.developerTeam"] !== undefined
  )
    return developerTeamSteps(item);
  const apple = appleInputSteps(item);
  if (apple) return apple;
  const spec = validation(definition.scenario, item.platform);
  if (!spec) return;

  const page = "open";
  const steps: BuildStep[] = [{ id: page, op: "config.open" }];
  if (spec.section) steps.push({ id: "expand", op: "config.expand", page, section: spec.section });
  steps.push({
    id: "original",
    op: "record",
    page,
    fields: [
      ...(spec.prepare ? [spec.prepare.field] : []),
      ...spec.fields.map(({ field }) => field),
    ],
  });
  // Some controls start hidden or disabled until their parent is prepared.
  if (spec.prepare) steps.push({ id: "prepare", op: "set", page, ...spec.prepare });

  let index = 0;
  for (const { field, samples, prompt } of spec.fields) {
    for (const [value, input] of samples) {
      index++;
      const snapshot = `read-${index}`;
      steps.push(
        {
          id: `set-${index}`,
          op: "set",
          page,
          field,
          value,
          ...(input !== undefined ? { input } : {}),
        },
        { id: snapshot, op: "read", page, fields: [field] },
        {
          id: `verify-${index}`,
          op: "assert",
          check: "values",
          snapshot,
          values: { [field]: value },
        },
      );
      const kind = prompt?.(value);
      if (kind)
        steps.push({
          id: `prompt-${index}`,
          op: "assert",
          check: "prompt",
          field,
          expected: { kind },
        });
    }
  }

  return {
    caseId: item.caseId,
    platform: item.platform,
    steps,
    finally: [
      { id: "cleanup", op: "config.open" },
      { id: "restore", op: "restore", page: "cleanup", record: "original" },
      { id: "close", op: "config.close", page: "cleanup" },
    ],
  };
}
