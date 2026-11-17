import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const tools = resolve(root, "../tools");

export async function stageTrialResources(resources) {
  const app = join(resources, "app");
  await mkdir(join(app, "node_modules"), { recursive: true });
  for (const dir of ["dist", "dist-electron"])
    await cp(join(root, dir), join(app, dir), { recursive: true });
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

  const bundledTools = join(resources, "automation/tools");
  const executor = join(bundledTools, "build-ui");
  const source = join(tools, "build-ui");
  await mkdir(join(executor, "node_modules"), { recursive: true });
  await cp(join(source, "package.json"), join(executor, "package.json"));
  await cp(join(source, "dist"), join(executor, "dist"), {
    recursive: true,
    filter: (path) => !path.endsWith(".test.js"),
  });
  await cp(
    join(source, "node_modules/playwright-core"),
    join(executor, "node_modules/playwright-core"),
    { recursive: true },
  );
  const catalog = join(bundledTools, "case-catalog");
  await mkdir(catalog, { recursive: true });
  for (const file of [
    "cases.json",
    "form-validation-design.json",
    "public-combinations.json",
  ])
    await cp(join(tools, "case-catalog", file), join(catalog, file));
}
