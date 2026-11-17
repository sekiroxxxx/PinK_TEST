import { execFile, spawn } from "node:child_process";
import { isAbsolute, extname, dirname, join, resolve } from "node:path";
import { readFile, stat } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { launchRequestSchema, type LaunchResult } from "../shared/launch.js";

const run = promisify(execFile);

async function isPinkBundle(app: string): Promise<boolean> {
  try {
    const product = JSON.parse(
      await readFile(
        join(app, "Contents", "Resources", "app", "product.json"),
        "utf8",
      ),
    );
    return (
      product?.applicationName === "PinK" &&
      typeof product.pinkVersion === "string"
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export async function launchTarget(
  value: unknown,
  moduleRoot: string,
): Promise<LaunchResult> {
  const request = launchRequestSchema.parse(value);
  const mac = process.platform === "darwin";
  const extension = extname(request.executable).toLowerCase();
  if (!isAbsolute(request.executable) || extension !== (mac ? ".app" : ".exe"))
    throw new Error(
      mac ? "请选择绝对路径下的 .app 应用。" : "请选择绝对路径下的 EXE 程序。",
    );
  const editor = await stat(request.executable).catch(() => null);
  if (mac ? !editor?.isDirectory() : !editor?.isFile())
    throw new Error("编辑器程序不存在，请重新选择位置。");
  if (mac && (await isPinkBundle(request.executable))) {
    const session = await import(
      pathToFileURL(join(moduleRoot, "tools/build-ui/dist/session.js")).href
    );
    if (typeof session.launchPinkForAutomation !== "function")
      throw new Error(
        "当前自动化工具不支持启动并接入 PinK，请重新编译 tools/build-ui。",
      );
    const { pid, mode } = await session.launchPinkForAutomation(
      request.executable,
      request.projectPath,
    );
    return {
      simulated: false,
      pid,
      message:
        mode === "started"
          ? "已启动 PinK 并接入指定测试工程。"
          : "已接入运行中的 PinK 和指定测试工程。",
    };
  }
  const args: string[] = [];
  if (request.mode === "project-argument") {
    if (
      !isAbsolute(request.projectPath) ||
      !(await stat(request.projectPath).catch(() => null))?.isDirectory()
    )
      throw new Error("测试工程目录不存在，请重新选择。");
    args.push(resolve(request.projectPath));
  }
  const message =
    request.mode === "project-argument"
      ? "已发出启动请求，并传入工程目录。请在编辑器中核对打开结果。"
      : "已发出编辑器启动请求。请在编辑器中打开测试工程。";
  if (mac) {
    await run("/usr/bin/open", ["-a", request.executable, ...args], {
      timeout: 15_000,
    });
    return { simulated: false, message };
  }
  // Execute the selected file directly. Paths are separate arguments, never shell code.
  const child = spawn(request.executable, args, {
    cwd: dirname(request.executable),
    shell: false,
    detached: true,
    stdio: "ignore",
    windowsHide: false,
  });
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", reject);
  });
  const pid = child.pid;
  child.unref();
  return {
    simulated: false,
    pid,
    message,
  };
}
