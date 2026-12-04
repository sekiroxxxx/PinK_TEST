import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { launchRequestSchema, type LaunchResult } from "../../shared/launch.js";
// Manual launch only. Product identity and automation readiness belong to a plugin.
export async function launchTarget(input: unknown): Promise<LaunchResult> {
  const request = launchRequestSchema.parse(input);
  if (!isAbsolute(request.executable)) throw new Error("请选择程序的完整路径");
  await stat(request.executable);
  const args: string[] = [];
  if (request.mode === "project-argument") {
    if (
      !isAbsolute(request.projectPath) ||
      !(await stat(request.projectPath)).isDirectory()
    )
      throw new Error("请选择有效工程目录");
    args.push(request.projectPath);
  }
  if (process.platform === "darwin")
    await promisify(execFile)("/usr/bin/open", [
      "-a",
      request.executable,
      "--args",
      ...args,
    ]);
  else {
    const child = spawn(request.executable, args, {
      shell: false,
      detached: true,
      stdio: "ignore",
    });
    await new Promise<void>((r, j) => {
      child.once("spawn", r);
      child.once("error", j);
    });
    child.unref();
  }
  return {
    simulated: false,
    message: "已发出启动请求，请在程序中核对工程；自动化接入由执行器负责。",
  };
}
