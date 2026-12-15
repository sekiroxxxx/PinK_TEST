import { cp, mkdir, readFile, writeFile, realpath } from "node:fs/promises";
import { join } from "node:path";

export async function stageTrialApplication(root, app, productName, build) {
  await mkdir(join(app, "node_modules"), { recursive: true });
  for (const dir of ["dist", "dist-electron"])
    await cp(join(root, dir), join(app, dir), {
      recursive: true,
      filter: (path) => !path.endsWith(".test.js"),
    });
  await cp(join(root, "node_modules/zod"), join(app, "node_modules/zod"), {
    recursive: true,
    dereference: true,
  });
  const { name, version, type, main } = JSON.parse(
    await readFile(join(root, "package.json"), "utf8"),
  );
  await writeFile(
    join(app, "package.json"),
    JSON.stringify({ name, productName, version, type, main }, null, 2),
  );
  await writeFile(
    join(app, "build-info.json"),
    JSON.stringify(build, null, 2) + "\n",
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
}
