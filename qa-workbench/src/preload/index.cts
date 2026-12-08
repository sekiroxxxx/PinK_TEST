import { contextBridge, ipcRenderer } from "electron";
import type { DesktopBridge, Reply } from "../shared/bridge.js";

async function call<T>(name: string, ...args: unknown[]): Promise<T> {
  const reply = (await ipcRenderer.invoke("qa:" + name, ...args)) as Reply<T>;
  if (!reply.ok) throw new Error(reply.error);
  return reply.value;
}
const bridge: DesktopBridge = {
  bootstrap: () => call("bootstrap"),
  saveState: (state, expected) => call("saveState", state, expected),
  pickPath: (kind) => call("pickPath", kind),
  inspectBuildApp: (path) => call("inspectBuildApp", path),
  pickProject: () => call("pickProject"),
  launchTarget: (request) => call("launchTarget", request),
  plugins: () => call("plugins"),
  setupAction: (plugin, request) => call("setupAction", plugin, request),
  taskAction: (ref, request) => call("taskAction", ref, request),
  prepareCases: (plugin, request) => call("prepareCases", plugin, request),
  previewTask: (plugin, request) => call("previewTask", plugin, request),
  startTask: (plugin, preview) => call("startTask", plugin, preview),
  listTasks: (source) => call("listTasks", source),
  taskDetail: (ref) => call("taskDetail", ref),
  stopTask: (ref) => call("stopTask", ref),
  readArtifact: (ref, id) => call("readArtifact", ref, id),
  openTaskDirectory: (ref) => call("openTaskDirectory", ref),
  importRecord: (record) => call("importRecord", record),
  getSettings: () => call("getSettings"),
  saveSettings: (value) => call("saveSettings", value),
  openSettingsDirectory: (kind) => call("openSettingsDirectory", kind),
  exportBackup: () => call("exportBackup"),
  restoreBackup: (rev) => call("restoreBackup", rev),
  exportRoute: (route) => call("exportRoute", route),
  importRoute: () => call("importRoute"),
  pickEvidence: () => call("pickEvidence"),
  addAttachment: (run, issue, rev) => call("addAttachment", run, issue, rev),
  openAttachment: (run, issue, attachment) =>
    call("openAttachment", run, issue, attachment),
  exportRun: (run) => call("exportRun", run),
};
contextBridge.exposeInMainWorld("qa", bridge);
