import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { readRunConfiguration } from "./offline-plan.js";
import { describeFieldCapabilities } from "./field-capabilities.js";
import { runConfigurationStepsCli } from "./configuration-steps-cli.js";
import { catalogToSteps } from "./catalog-to-steps.js";

async function main() {
  const { values, tokens } = parseArgs({
    tokens: true,
    options: {
      pink: { type: "string" },
      project: { type: "string" },
      port: { type: "string", default: "9222" },
      timeout: { type: "string", default: "600" },
      "queue-timeout": { type: "string", default: "1800" },
      "configuration-timeout": { type: "string", default: "120" },
      plan: { type: "string" },
      groups: { type: "string" },
      materials: { type: "string" },
      cases: { type: "string" },
      "cases-file": { type: "string" },
      "run-config": { type: "string" },
      "expected-plan": { type: "string" },
      "check-plan": { type: "boolean" },
      "field-capabilities": { type: "boolean" },
      preview: { type: "boolean" },
      "preview-file": { type: "string" },
      "list-cases": { type: "boolean" },
      results: { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(
      "构建入口使用 configuration-steps-cli.js 的 --catalog、--file 或 --run-config。旧四组参数 --plan four-groups 和 --cases-file 转发到同一 v2 执行器。其他 Plan、Profile 和 Suite 已退役。",
    );
    return;
  }
  if (values.plan !== undefined && values.plan !== "four-groups")
    throw new Error("旧 Plan 已退役，请从四组目录选择用例，或使用显式 v2 步骤文件");
  if (values["field-capabilities"]) {
    console.log(JSON.stringify(describeFieldCapabilities(), null, 2));
    return;
  }
  if (values["run-config"]) {
    const config = await readRunConfiguration(values["run-config"]);
    values.plan ??= "four-groups";
    values.pink ??= config.pink;
    values.project ??= config.project;
    values["cases-file"] ??= config.casesFile;
    values.materials ??= config.materials;
    values.groups ??= config.groups;
    values.cases ??= config.caseIds?.join(",");
    values.results ??= config.results;
    values["expected-plan"] ??= config.expectedPlan;
    if (
      !tokens.some((token) => token.kind === "option" && token.name === "port") &&
      config.port !== undefined
    )
      values.port = String(config.port);
  }
  if (values["preview-file"] && !values.preview)
    throw new Error("preview-file 必须与 preview 一起使用");
  if (values.plan !== "four-groups")
    throw new Error(
      "请指定 --plan four-groups 或 --run-config，或使用 configuration-steps-cli 的 --catalog / --file",
    );
  const file =
    values["cases-file"] ??
    fileURLToPath(new URL("../../builtin-cases/public-combinations.json", import.meta.url));
  if (values["list-cases"]) {
    if (values.preview || values["check-plan"] || values["expected-plan"])
      throw new Error("list-cases 不能与启动计划操作混用");
    const catalog = await catalogToSteps(file, {
      cases: values.cases,
      groups: values.groups,
      materials: values.materials,
      project: values.project,
    });
    console.log(
      JSON.stringify(
        {
          plan: values.plan,
          caseSource: catalog.source,
          count: catalog.cases.length,
          maxTasksPerGroup: catalog.execution.maxTasksPerGroup,
          cases: catalog.cases.map(({ document, ...item }) => item),
        },
        null,
        2,
      ),
    );
    return;
  }
  const args = ["--catalog", file];
  for (const [name, value] of Object.entries({
    pink: values.pink,
    project: values.project,
    port: values.port,
    timeout: values.timeout,
    "queue-timeout": values["queue-timeout"],
    "configuration-timeout": values["configuration-timeout"],
    results: values.results ?? fileURLToPath(new URL("../../../results", import.meta.url)),
    materials: values.materials,
    cases: values.cases,
    groups: values.groups,
    "expected-plan": values["expected-plan"],
    output: values["preview-file"],
  })) {
    if (value !== undefined) args.push("--" + name, value);
  }
  if (values.preview && values["check-plan"]) throw new Error("preview 和 check-plan 不能混用");
  if (values["check-plan"]) args.push("--check-plan");
  else if (!values.preview) {
    if (!values["expected-plan"])
      throw new Error("four-groups 执行必须提供 expected-plan，请先预览");
    args.push("--run");
  } else if (values.pink) args.push("--preview");
  await runConfigurationStepsCli(args);
}
main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "步骤文件加载失败");
  process.exitCode = 2;
});
