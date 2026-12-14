import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  access,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { stageTrialApplication } from "./stage-trial-resources.mjs";

const root = resolve(import.meta.dirname, "..");
const contractRoot = resolve(root, "../contracts/automation");
const { platform, arch } = process;
const productName = "QA Workbench";
const executableName = "QA-Workbench";
const bundleId = "com.pinktest.qa-workbench";
const args = process.argv.slice(2);
const notarize = args.length === 1 && args[0] === "--notarize";
if (args.length && !notarize) throw new Error("可用参数为 --notarize。");
if (platform !== "win32" && platform !== "darwin")
  throw new Error("请在 macOS 或 Windows 上构建对应平台的体验包。");
if (notarize && platform !== "darwin")
  throw new Error("--notarize 适用于 macOS。");

const readJson = async (file) => JSON.parse(await readFile(file, "utf8"));
const signIdentity = process.env.QA_WORKBENCH_MAC_SIGN_IDENTITY?.trim();
const notaryProfile = process.env.QA_WORKBENCH_MAC_NOTARY_PROFILE?.trim();
if (notarize && (!signIdentity || signIdentity === "-" || !notaryProfile))
  throw new Error("请配置 Developer ID 签名身份和公证钥匙串配置。");

if (
  ["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy"].some(
    (key) => process.env[key],
  )
)
  process.env.ELECTRON_GET_USE_PROXY ??= "1";
const { packager } = await import("@electron/packager");

function npm(directory, ...command) {
  const npmCli = process.env.npm_execpath;
  if (!npmCli) throw new Error("请用 npm run package:trial 出包。");
  execFileSync(process.execPath, [npmCli, "--prefix", directory, ...command], {
    cwd: directory,
    stdio: "inherit",
  });
}

async function copyInputs(from, to, entries) {
  await mkdir(to, { recursive: true });
  for (const file of entries)
    await cp(join(from, file), join(to, file), { recursive: true });
}

async function sourceDigest(directory) {
  const entries = await readdir(directory, {
    recursive: true,
    withFileTypes: true,
  });
  const files = entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(directory, join(entry.parentPath, entry.name)))
    .sort();
  const hash = createHash("sha256");
  for (const file of files) {
    const digest = createHash("sha256")
      .update(await readFile(join(directory, file)))
      .digest("hex");
    hash.update(JSON.stringify([file.split(sep).join("/"), digest]));
  }
  return hash.digest("hex");
}

function baseCommit() {
  try {
    return execFileSync("git", ["rev-parse", "--verify", "HEAD"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch (error) {
    if (
      error.code === "ENOENT" ||
      /not a git repository/.test(error.stderr ?? "")
    )
      return null;
    throw error;
  }
}

const releaseRoot = join(root, "release");
await mkdir(releaseRoot, { recursive: true });
const scratch = await mkdtemp(join(releaseRoot, ".trial-"));
try {
  const source = join(scratch, "source");
  const workbench = join(source, "qa-workbench");
  const contract = join(source, "contracts", "automation");
  const commit = baseCommit();
  await copyInputs(contractRoot, contract, [
    "package.json",
    "package-lock.json",
    "src",
    "tsconfig.json",
  ]);
  await copyInputs(root, workbench, [
    "package.json",
    "package-lock.json",
    "src",
    "scripts",
    "index.html",
    "tsconfig.json",
    "tsconfig.node.json",
    "vite.config.ts",
    "TRIAL.md",
  ]);

  const pkg = await readJson(join(workbench, "package.json"));
  const contractPkg = await readJson(join(contract, "package.json"));
  const createdAt = new Date().toISOString();
  const buildId =
    createdAt.replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z") +
    "-" +
    randomUUID().slice(0, 8);
  const build = {
    buildId,
    createdAt,
    version: pkg.version,
    contractVersion: contractPkg.version,
    electronVersion: pkg.devDependencies.electron,
    platform,
    arch,
    source: { baseCommit: commit, inputsSha256: await sourceDigest(source) },
    executable:
      platform === "darwin"
        ? `${productName}.app/Contents/MacOS/${executableName}`
        : `${executableName}.exe`,
    signing:
      platform === "darwin"
        ? notarize
          ? "developer-id-notarized"
          : "ad-hoc"
        : "unsigned",
  };

  for (const directory of [contract, workbench]) {
    // The release assembler provides the pinned Electron binary.
    npm(
      directory,
      "ci",
      "--ignore-scripts",
      "--prefer-offline",
      "--no-audit",
      "--no-fund",
    );
    npm(directory, "run", "build");
  }

  const app = join(scratch, "app");
  const plugins = join(scratch, "plugins");
  await stageTrialApplication(workbench, app, productName, build);
  await mkdir(plugins);
  const appVersion = pkg.version.split(/[-+]/)[0];
  const [assembled] = await packager({
    dir: app,
    out: join(scratch, "bundles"),
    tempdir: scratch,
    name: productName,
    executableName,
    appVersion,
    electronVersion: build.electronVersion,
    platform,
    arch,
    asar: false,
    prune: false,
    extraResource: plugins,
    ...(platform === "win32" && {
      win32metadata: { CompanyName: "PinK Test" },
    }),
    ...(platform === "darwin" && {
      appBundleId: bundleId,
      extendInfo: { QAWorkbenchBuildId: buildId },
      osxSign: notarize
        ? {
            identity: signIdentity,
            continueOnError: false,
          }
        : {
            identity: "-",
            identityValidation: false,
            preAutoEntitlements: false,
            continueOnError: false,
            optionsForFile: () => ({
              hardenedRuntime: false,
              timestamp: "none",
            }),
          },
      ...(notarize && { osxNotarize: { keychainProfile: notaryProfile } }),
    }),
  });

  const name = [executableName, pkg.version, platform, arch, buildId].join("-");
  const delivery = join(scratch, name);
  await rename(assembled, delivery);
  if (platform === "win32") {
    await rename(
      join(delivery, "electron_wer.dll"),
      join(delivery, `${executableName}_wer.dll`),
    ).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
  }
  await access(join(delivery, build.executable));
  if (platform === "darwin") {
    execFileSync(
      "/usr/bin/codesign",
      ["--verify", "--deep", "--strict", join(delivery, `${productName}.app`)],
      {
        stdio: "inherit",
      },
    );
  }
  await cp(join(workbench, "TRIAL.md"), join(delivery, "使用说明.md"));
  await writeFile(
    join(delivery, "build-info.json"),
    JSON.stringify(build, null, 2) + "\n",
  );
  const zip = join(scratch, `${name}.zip`);
  if (platform === "darwin") {
    execFileSync("/usr/bin/ditto", ["-c", "-k", "--keepParent", delivery, zip]);
  } else {
    execFileSync("tar.exe", [
      "-a",
      "-cf",
      zip,
      "-C",
      dirname(delivery),
      basename(delivery),
    ]);
  }
  const output = join(releaseRoot, `${name}.zip`);
  await rename(zip, output);
  console.log(output);
} finally {
  await rm(scratch, { recursive: true, force: true });
}
