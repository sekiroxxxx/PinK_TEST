import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  access,
  lstat,
  mkdtemp,
  readFile,
  readdir,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const [archive] = process.argv.slice(2);
if (!archive) throw new Error("用法：npm run test:packaged -- <体验包.zip>");
const { platform, arch } = process;
if (platform !== "win32" && platform !== "darwin")
  throw new Error("请在对应平台验证体验包。");

async function findSymlinks(directory) {
  const symlinks = [];
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const full = join(directory, entry.name);
    const info = await lstat(full);
    if (info.isSymbolicLink()) {
      symlinks.push(full);
    } else if (info.isDirectory()) {
      symlinks.push(...(await findSymlinks(full)));
    }
  }
  return symlinks;
}

const root = await mkdtemp(join(tmpdir(), "qa-workbench-release-"));
try {
  const zip = resolve(archive);
  const shaFile = `${zip}.sha256`;
  const hasSha = await access(shaFile)
    .then(() => true)
    .catch(() => false);
  if (hasSha) {
    const recorded = (await readFile(shaFile, "utf8")).trim().split(/\s+/)[0];
    const actual = createHash("sha256")
      .update(await readFile(zip))
      .digest("hex");
    assert.equal(actual, recorded, "体验包 SHA-256 与校验文件一致");
  }

  if (platform === "darwin") {
    execFileSync("/usr/bin/ditto", ["-x", "-k", zip, root]);
  } else {
    execFileSync("tar.exe", ["-xf", zip, "-C", root]);
  }
  const entries = await readdir(root, { withFileTypes: true });
  assert.equal(entries.length, 1, "体验包应包含一个交付目录");
  assert.ok(entries[0].isDirectory());
  const directory = join(root, entries[0].name);
  const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));
  const build = await readJson(join(directory, "build-info.json"));
  assert.equal(build.platform, platform);
  assert.equal(build.arch, arch);
  const bundle = join(directory, "QA Workbench.app");
  const resources =
    platform === "darwin"
      ? join(bundle, "Contents", "Resources")
      : join(directory, "resources");
  const executable =
    platform === "darwin"
      ? "QA Workbench.app/Contents/MacOS/QA-Workbench"
      : "QA-Workbench.exe";
  assert.equal(build.executable, executable);
  assert.deepEqual(
    await readJson(join(resources, "app", "build-info.json")),
    build,
  );
  await access(join(directory, "使用说明.md"));

  const symlinks = await findSymlinks(resources);
  assert.deepEqual(symlinks, [], "交付包 resources 下不应包含任何符号链接");

  const installedPlugins = (await readdir(join(resources, "plugins"))).sort();
  const expectedPlugins = (build.bundledPlugins ?? [])
    .map((plugin) => plugin.id)
    .sort();
  assert.deepEqual(
    installedPlugins,
    expectedPlugins,
    expectedPlugins.length
      ? "交付包内置插件目录应与 build-info.json 一致"
      : "交付包的插件目录应为空",
  );
  for (const plugin of build.bundledPlugins ?? []) {
    const manifest = await readJson(
      join(resources, "plugins", plugin.id, "qa-plugin.json"),
    );
    assert.equal(manifest.id, plugin.id);
    const pluginPkg = await readJson(
      join(resources, "plugins", plugin.id, "package.json"),
    );
    assert.equal(pluginPkg.version, plugin.version);
  }

  if (build.bundledNode) {
    const nodeBinary = join(
      resources,
      "runtime",
      platform === "win32" ? "node.exe" : "node",
    );
    await access(nodeBinary);
    const actualVersion = execFileSync(nodeBinary, ["-v"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    assert.equal(
      actualVersion,
      build.bundledNode.version,
      "内置 Node 运行时版本应与 build-info.json 一致",
    );
  }

  assert.equal(
    (
      await readJson(
        join(
          resources,
          "app",
          "node_modules",
          "@qa",
          "automation-contracts",
          "package.json",
        ),
      )
    ).version,
    build.contractVersion,
  );
  if (platform === "darwin") {
    execFileSync("/usr/bin/codesign", [
      "--verify",
      "--deep",
      "--strict",
      bundle,
    ]);
    const info = join(bundle, "Contents", "Info.plist");
    const plist = (key) =>
      execFileSync(
        "/usr/bin/plutil",
        ["-extract", key, "raw", "-o", "-", info],
        { encoding: "utf8" },
      ).trim();
    assert.equal(plist("CFBundleIdentifier"), "com.pinktest.qa-workbench");
    assert.equal(plist("CFBundleExecutable"), "QA-Workbench");
    assert.equal(
      plist("CFBundleShortVersionString"),
      build.version.split(/[-+]/)[0],
    );
    assert.equal(plist("QAWorkbenchBuildId"), build.buildId);
  }

  const smoke = spawnSync(
    process.execPath,
    [join(import.meta.dirname, "smoke.mjs")],
    {
      stdio: "inherit",
      env: {
        ...process.env,
        QA_SMOKE_EXECUTABLE: join(directory, executable),
        ...(expectedPlugins.length > 0 && {
          QA_SMOKE_EXPECTED_PLUGINS: expectedPlugins.join(","),
        }),
        ...(build.bundledNode && { QA_SMOKE_EXPECT_BUNDLED_NODE: "1" }),
      },
    },
  );
  if (smoke.error) throw smoke.error;
  assert.equal(smoke.status, 0, "从最终体验包启动的工作台冒烟应通过");
  console.log(
    JSON.stringify({
      buildId: build.buildId,
      platform,
      arch,
      signing: build.signing,
      bundledPlugins: expectedPlugins,
      bundledNode: build.bundledNode?.version ?? null,
      passed: true,
    }),
  );
} finally {
  await rm(root, { recursive: true, force: true });
}
