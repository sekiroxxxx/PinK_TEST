import { cp, mkdir, readFile, rename, access } from "node:fs/promises";
import { resolve, join } from "node:path";
import { stageTrialResources } from "./stage-trial-resources.mjs";
const root = resolve(import.meta.dirname, "..");
const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
if (!["win32", "darwin"].includes(process.platform))
  throw new Error("当前打包支持 macOS 与 Windows。");
const output = join(
  root,
  "release",
  "QA-Workbench-" + pkg.version + "-" + process.platform + "-" + process.arch,
);
await mkdir(join(root, "release"), { recursive: true });
await mkdir(output, { recursive: false });
if (process.platform === "darwin") {
  const bundle = join(output, "QA Workbench.app");
  await cp(join(root, "node_modules/electron/dist/Electron.app"), bundle, {
    recursive: true,
    verbatimSymlinks: true,
    filter: (path) => !path.endsWith("default_app.asar"),
  });
  await stageTrialResources(join(bundle, "Contents/Resources"));
  await cp(join(root, "TRIAL.md"), join(output, "使用说明.md"));
  console.log(bundle);
} else {
  await cp(join(root, "node_modules/electron/dist"), output, {
    recursive: true,
    filter: (path) => !path.endsWith("default_app.asar"),
  });
  await rename(join(output, "electron.exe"), join(output, "QA-Workbench.exe"));
  try {
    await access(join(output, "electron_wer.dll"));
    await rename(
      join(output, "electron_wer.dll"),
      join(output, "QA-Workbench_wer.dll"),
    );
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  await stageTrialResources(join(output, "resources"));
  await cp(join(root, "TRIAL.md"), join(output, "试用说明.md"));
  console.log(output);
}
