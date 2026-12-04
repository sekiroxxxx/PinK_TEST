import type { CaseValue } from "./finalized-cases.js";

export const taskComparisons = [
  "scene-identity",
  "scene-selection",
  "bundle-selection",
  "selected-locales",
  "source-maps",
  "wasm-compression",
] as const;

export const sdkDebugSigningComparisons = ["path", "alias", "password"] as const;

export interface CapturedTaskParameter {
  comparison?: (typeof taskComparisons)[number];
  missingDefault?: CaseValue;
  bundles?: Array<{ name: string; root: string; uuid?: string }>;
  retained?: boolean;
  omitRetainedEmpty?: boolean;
  sdkDebugSigning?: {
    enabledBy: string;
    compare: (typeof sdkDebugSigningComparisons)[number];
  };
}
