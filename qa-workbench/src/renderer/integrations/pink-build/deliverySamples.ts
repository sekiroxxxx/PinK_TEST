// Read-only delivery evidence. This module is loaded explicitly in development;
// it never starts the executor or creates a new successful test record.
import {
  ProgressLines,
  readAutomationResult,
} from "../../../shared/automation";

const files = import.meta.glob<string>(
  [
    "@pink-delivery/*.stdout.log",
    "@pink-delivery/*/*/{result.json,report.html}",
  ],
  { query: "?raw", import: "default" },
);
const byPath = new Map(
  Object.entries(files).map(([path, load]) => [
    path.split("2026-10-26-backend-delivery-1793005004391/")[1],
    load,
  ]),
);

async function read(path: string) {
  const load = byPath.get(path);
  if (!load) throw new Error("本机未提供执行侧交付文件：" + path);
  return load();
}

export async function deliverySamples() {
  return Promise.all(
    [
      {
        title: "跨类别构建",
        log: "cross-category.stdout.log",
        result: "cross-category/2026-10-26T09-00-52.219Z-steps/result.json",
        report: "cross-category/2026-10-26T09-00-52.219Z-steps/report.html",
      },
      {
        title: "构建排队与只读检查",
        log: "queue-regression-fixed.stdout.log",
        result: "queue-regression/2026-10-26T09-08-29.399Z-steps/result.json",
        report: "queue-regression/2026-10-26T09-08-29.399Z-steps/report.html",
      },
      {
        title: "补充平台构建",
        log: "remaining.stdout.log",
        result: "remaining/2026-10-26T09-11-49.052Z-steps/result.json",
        report: "remaining/2026-10-26T09-11-49.052Z-steps/report.html",
      },
      {
        title: "混合组前提受阻",
        log: "blocked.stdout.log",
        result: "blocked/2026-10-26T09-29-57.832Z-steps/result.json",
        report: "blocked/2026-10-26T09-29-57.832Z-steps/report.html",
      },
    ].map(async (sample) => {
      const record = readAutomationResult(
        JSON.parse(await read(sample.result)),
        "执行侧交付 · 2026-10-26",
        sample.title,
      );
      const events = new ProgressLines().push(await read(sample.log), true);
      if (JSON.stringify(events.at(-1)) !== JSON.stringify(record.progress))
        throw new Error("交付日志与最终结果不一致：" + sample.title);
      return { ...record, events, reportHtml: await read(sample.report) };
    }),
  );
}
