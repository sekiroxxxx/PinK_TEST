import type {
  AutomationRecord,
  AutomationTask,
  PluginDescriptor,
  PrepareCasesRequest,
  PrepareCasesResult,
  TaskDetail,
  TaskPreview,
  TaskRef,
  TaskRequest,
  SetupActionRequest,
  SetupActionResult,
  TaskActionRequest,
} from "@qa/automation-contracts";
import type { Bootstrap, Attachment, Route, Run, State } from "./model.js";
import type { ProjectSelection } from "./projectSelection.js";
import type { LaunchRequest, LaunchResult } from "./launch.js";
import type {
  SettingsInput,
  WorkbenchSettings,
  SettingsDirectory,
} from "./settings.js";
export type PluginCatalog = { plugins: PluginDescriptor[]; errors: string[] };
export interface DesktopBridge {
  bootstrap(): Promise<Bootstrap>;
  saveState(state: State, expectedRevision: number): Promise<State>;
  pickPath(kind: "file" | "directory" | "editor"): Promise<string | null>;
  inspectBuildApp(path: string): Promise<{ exists: boolean; version?: string }>;
  pickProject(): Promise<ProjectSelection | null>;
  launchTarget(request: LaunchRequest): Promise<LaunchResult>;
  plugins(): Promise<PluginCatalog>;
  setupAction(
    pluginId: string,
    request: SetupActionRequest,
  ): Promise<SetupActionResult>;
  taskAction(ref: TaskRef, request: TaskActionRequest): Promise<void>;
  prepareCases(
    pluginId: string,
    request: PrepareCasesRequest,
  ): Promise<PrepareCasesResult>;
  previewTask(pluginId: string, request: TaskRequest): Promise<TaskPreview>;
  startTask(pluginId: string, previewId: string): Promise<AutomationTask>;
  listTasks(
    source?: "archive",
  ): Promise<{ tasks: AutomationTask[]; errors: string[] }>;
  taskDetail(ref: TaskRef): Promise<TaskDetail>;
  stopTask(ref: TaskRef): Promise<void>;
  importRecord(record: AutomationRecord): Promise<void>;
  readArtifact(ref: TaskRef, artifactId: string): Promise<string>;
  openTaskDirectory(ref: TaskRef): Promise<void>;
  getSettings(): Promise<WorkbenchSettings>;
  saveSettings(settings: SettingsInput): Promise<WorkbenchSettings>;
  openSettingsDirectory(kind: SettingsDirectory): Promise<void>;
  exportBackup(): Promise<string | null>;
  restoreBackup(expectedRevision: number): Promise<State | null>;
  exportRoute(route: Route): Promise<string | null>;
  importRoute(): Promise<Route | null>;
  pickEvidence(): Promise<Attachment | null>;
  addAttachment(
    runId: string,
    issueId: string,
    expectedRevision: number,
  ): Promise<State | null>;
  openAttachment(
    runId: string,
    issueId: string,
    attachmentId: string,
  ): Promise<void>;
  exportRun(runId: Run["id"]): Promise<string | null>;
}
export type Reply<T> = { ok: true; value: T } | { ok: false; error: string };
declare global {
  interface Window {
    qa: DesktopBridge;
  }
}
