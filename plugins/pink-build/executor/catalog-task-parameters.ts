import type { BuildStep, BuildStepsDocument } from "./build-steps-contract.js";
import type { CapturedTaskParameter } from "./build-task-comparison.js";
import { platformBuildFields, stepObservationFields } from "./configuration-step-values.js";
import { existingFields } from "./existing-platforms.js";

const representations: Record<string, CapturedTaskParameter["comparison"]> = {
  startScene: "scene-identity",
  scenes: "scene-selection",
  "packages.localization-editor.targetLanguageMap": "selected-locales",
  sourceMaps: "source-maps",
  wasmCompressionMode: "wasm-compression",
};
const signingFields: Record<
  string,
  NonNullable<CapturedTaskParameter["sdkDebugSigning"]>["compare"]
> = {
  keystorePath: "path",
  keystoreAlias: "alias",
  keystorePassword: "password",
  keystoreAliasPassword: "password",
};

/** Catalog authoring rules. The step executor consumes the emitted comparisons. */
export function catalogTaskParameters(
  platform: string,
  fields: string[],
  retained: string[],
  resolveSceneIdentity = true,
): Record<string, CapturedTaskParameter> {
  const defaults = new Map(
    ["harmonyos-next", "alipay-mini-game"].includes(platform)
      ? existingFields(platform).map(({ key, missingDefault }) => [key, missingDefault] as const)
      : [],
  );
  const prefix = `packages.${platform}.`;
  const enabledBy = prefix + "useDebugKeystore";
  const checkSigning = ["android", "google-play"].includes(platform) && fields.includes(enabledBy);
  return Object.fromEntries(
    fields.map((field) => {
      const rule: CapturedTaskParameter = {};
      if (Object.hasOwn(representations, field) && (resolveSceneIdentity || field !== "startScene"))
        rule.comparison = representations[field];
      const missingDefault = defaults.get(field);
      if (missingDefault !== undefined) rule.missingDefault = missingDefault;
      if (retained.includes(field)) {
        rule.retained = true;
        if (
          /(?:appid|appkey|privatePemPath|certificatePemPath|keystorePath|keystorePassword|keystoreAlias|keystoreAliasPassword)$/i.test(
            field,
          )
        )
          rule.omitRetainedEmpty = true;
      }
      const signing = field.startsWith(prefix) ? field.slice(prefix.length) : "";
      if (checkSigning && Object.hasOwn(signingFields, signing))
        rule.sdkDebugSigning = { enabledBy, compare: signingFields[signing] };
      return [field, rule];
    }),
  );
}

export function catalogRequiredBuildFields(platform: string) {
  return [
    "name",
    "buildPath",
    "outputName",
    "startScene",
    "scenes",
    "debug",
    ...platformBuildFields(platform),
  ];
}

export function catalogParameterFields(fields: Iterable<string>) {
  return [...new Set(fields)].filter(
    (field) => !Object.hasOwn(stepObservationFields, field) || field === "bundleConfigs",
  );
}

/** Translate implicit v2 submissions during file loading, before hashing and execution. */
export function expandLegacyBuildVerification(document: BuildStepsDocument) {
  if (
    !document.cases.some((c) =>
      c.steps.some((step) => step.op === "build.submit" && !step.verification),
    )
  )
    return;

  const explicit = structuredClone(document);
  for (const item of explicit.cases) {
    const submit = item.steps.find((step) => step.op === "build.submit");
    if (submit?.op !== "build.submit" || submit.verification) continue;
    const snapshot = item.steps.find(
      (step): step is Extract<BuildStep, { op: "read" }> =>
        step.op === "read" && step.id === submit.snapshot,
    )!;
    const retained =
      item.steps.find(
        (step): step is Extract<BuildStep, { op: "retain" }> =>
          step.op === "retain" && step.id === snapshot.retained,
      )?.fields ?? [];
    const hidden = item.steps.flatMap((step) =>
      step.op === "assert" && step.check === "hidden" && snapshot.hidden?.includes(step.id)
        ? [step.field]
        : [],
    );
    const platform = item.platform!;
    snapshot.fields = [
      ...new Set([
        ...snapshot.fields,
        ...catalogRequiredBuildFields(platform).filter(
          (field) => !retained.includes(field) && !hidden.includes(field),
        ),
      ]),
    ];
    submit.verification = {
      capturedParameters: catalogTaskParameters(
        platform,
        catalogParameterFields([...snapshot.fields, ...retained, ...hidden]),
        retained,
      ),
      noNextStages: platform !== "openpaas",
    };
    for (const step of item.steps) {
      if (step.op === "assert" && step.check === "build-result" && step.task === submit.id)
        Object.assign(step.expected, { parameters: true, successCard: true });
    }
  }
  return explicit;
}
