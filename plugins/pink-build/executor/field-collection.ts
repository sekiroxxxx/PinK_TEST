import { catalogStepSequence } from "./catalog-step-sequence.js";
import type { BuildStepsDocument } from "./build-steps-contract.js";
import type { CaseValues } from "./finalized-cases.js";
import type { ConfigurationTarget } from "./configuration-targets.js";

/** Field members share one native lifecycle and one submission; no four-group catalog is created. */
export function compileFieldCollection(input: {
  title: string;
  revision: string;
  platform: string;
  mode: "configuration" | "build";
  values: CaseValues;
  targets?: ConfigurationTarget[];
  restoreAfterBuild?: boolean;
}): BuildStepsDocument {
  const item = catalogStepSequence(
    {
      caseId: "collection." + input.platform,
      platform: input.platform,
      title: input.title,
      expected: {},
      specials: [],
      writes: [],
      finalized: {
        revision: input.revision,
        group: "publish",
        endpoint: input.mode === "build" ? "build" : "ui",
        values: input.values,
        inputs: input.values,
        retained: [],
        blockers: [],
      },
    },
    input.restoreAfterBuild,
  );
  return {
    kind: "pink-configuration-steps",
    schemaVersion: 2,
    cases: [{ ...item, title: input.title, group: "collection" }],
    ...(input.targets ? { targets: input.targets } : {}),
  };
}
