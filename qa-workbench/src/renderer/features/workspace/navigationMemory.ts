import { z } from "zod";
import type { AutomationLocation, Page } from "../navigation";

const scope = {
  pluginId: z.string(),
  chainId: z.string(),
  collectionId: z.string(),
};
const work = z.object({
  ...scope,
  view: z.enum(["round", "editor"]),
  studioPage: z.enum(["work", "library", "history"]).optional(),
  historyId: z.string().optional(),
});
const automation = z.union([
  work,
  z.object({ view: z.literal("new") }),
  z.object({
    view: z.enum(["resume", "history"]),
    pluginId: z.string().optional(),
    chainId: z.string().optional(),
    collectionId: z.string().optional(),
  }),
]);
const autoEntry = z.object({
  kind: z.literal("automation-entry"),
  automation: automation.optional(),
});
const manualEntry = z.object({ kind: z.literal("manual-entry") });
const manualEditor = z.object({
  kind: z.enum(["case-view", "case-edit"]),
  location: z.object({
    mode: z.literal("manual"),
    mountId: z.string(),
    nodeId: z.string().optional(),
    resumeDraft: z.boolean().optional(),
  }),
});
const autoPage = z.union([
  autoEntry,
  z.object({
    kind: z.literal("automation-run"),
    pluginId: z.string(),
    id: z.string(),
    back: autoEntry,
    versionItemId: z.string().optional(),
  }),
]);
const manualPage = z.union([
  manualEntry,
  manualEditor,
  z.object({
    kind: z.literal("manual-run"),
    id: z.string(),
    reviewing: z.boolean().optional(),
    itemId: z.string().optional(),
    back: z.union([manualEntry, manualEditor]),
  }),
]);
const durable = z.object({
  active: z.enum(["automatic", "manual"]),
  automatic: autoPage,
  manual: manualPage,
});
export type WorkModule = "automatic" | "manual";
export type WorkPositions = {
  active: WorkModule;
  automatic: Page;
  manual: Page;
};

function read(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}
function remember(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* Navigation also works in memory. */
  }
}
const key = "qa.workbench.locations.v1";
export function lastPositions(): WorkPositions {
  return (
    durable.safeParse(read(key)).data ?? {
      active: "automatic",
      automatic: { kind: "automation-entry" },
      manual: { kind: "manual-entry" },
    }
  );
}
export function storePositions(positions: WorkPositions) {
  const { automatic, manual } = positions;
  remember(key, {
    ...positions,
    automatic:
      automatic.kind === "automation-run"
        ? {
            ...automatic,
            back:
              automatic.back.kind === "automation-entry"
                ? automatic.back
                : { kind: "automation-entry" },
          }
        : automatic,
    manual:
      manual.kind === "manual-run"
        ? {
            ...manual,
            back: manualEditor.safeParse(manual.back).data ?? {
              kind: "manual-entry",
            },
          }
        : manual,
  });
}
export function moduleOf(page: Page): WorkModule | undefined {
  if (page.kind === "records" || page.kind === "automation-report") return;
  return page.kind === "automation-entry" || page.kind === "automation-run"
    ? "automatic"
    : "manual";
}
const chainKey = (p: string, c: string) =>
  "qa.workbench.chain-location.v1:" + JSON.stringify([p, c]);
export function rememberChain(location: AutomationLocation) {
  if (location.view === "editor" || location.view === "round")
    remember(chainKey(location.pluginId, location.chainId), location);
}
export function lastChain(p: string, c: string) {
  const location = work.safeParse(read(chainKey(p, c))).data;
  return location?.pluginId === p && location.chainId === c
    ? location
    : undefined;
}
