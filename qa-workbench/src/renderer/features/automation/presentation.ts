import type { AutomationTask } from "@qa/automation-contracts";
export { statusLabels } from "../../components/statusLabels";
export const taskKey = (task: AutomationTask) => task.pluginId + ":" + task.id;
export const message = (e: unknown) =>
  e instanceof Error ? e.message : String(e);
