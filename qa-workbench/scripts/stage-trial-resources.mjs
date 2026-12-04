import { cp, mkdir, readFile, writeFile, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");

export async function stageTrialResources(resources) {
  const app = join(resources, "app");
  await mkdir(join(app, "node_modules"), { recursive: true });
  for (const dir of ["dist", "dist-electron"])
    await cp(join(root, dir), join(app, dir), {
      recursive: true,
      filter: (path) => !path.endsWith(".test.js"),
    });
  await cp(join(root, "node_modules/zod"), join(app, "node_modules/zod"), {
    recursive: true,
  });
  const { name, version, type, main } = JSON.parse(
    await readFile(join(root, "package.json"), "utf8"),
  );
  await writeFile(
    join(app, "package.json"),
    JSON.stringify({ name, version, type, main }, null, 2),
  );

  const contract = await realpath(
    join(root, "node_modules/@qa/automation-contracts"),
  );
  const destination = join(app, "node_modules/@qa/automation-contracts");
  await mkdir(destination, { recursive: true });
  await cp(join(contract, "package.json"), join(destination, "package.json"));
  await cp(join(contract, "dist"), join(destination, "dist"), {
    recursive: true,
  });
  // Executor packages are installed separately. Workbench packaging never builds or copies one.
  await mkdir(join(resources, "plugins"), { recursive: true });
}
