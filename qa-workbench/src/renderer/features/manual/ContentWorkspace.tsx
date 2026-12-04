import { useState } from "react";
import {
  contentSchema,
  orderedContentGroups,
  type TestContent,
  type Detail,
  type Mount,
} from "../../../shared/content";
import { routeFileSchema, type Route, type Step } from "../../../shared/model";
import { Dialog } from "../../components/Dialog";
import { chooseFile, download } from "../../browserBridge";
import { sequenceOf } from "./routes/RouteSequence";
export function ContentDetails({ details }: { details: Detail }) {
  return (
    <div className="domain-details">
      {details.map((section, i) => (
        <section key={i}>
          <h3>{section.title}</h3>
          {section.fields.map((f, n) => (
            <div className="domain-field" key={n}>
              <span>{f.label}</span>
              <span>{f.value}</span>
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}
export function contentSteps(content: TestContent, ids: Set<string>): Step[] {
  return orderedContentGroups(content).flatMap((g) =>
    g.units
      .filter((u) => ids.has(u.id))
      .flatMap((u) =>
        sequenceOf(u).map((s) => ({
          ...s,
          id: crypto.randomUUID(),
          sourceId: content.id + ":" + u.id + ":" + s.id,
          group: [g.title, u.title, s.group].filter(Boolean).join(" / "),
          details: s.target
            ? [
                ...u.details,
                {
                  title: "测试对象",
                  fields: [{ label: "本步骤对象", value: s.target }],
                },
              ]
            : u.details,
        })),
      ),
  );
}
export function fromRoute(route: Route): TestContent {
  return contentSchema.parse({
    kind: "qa-test-content",
    schemaVersion: 1,
    id: route.id,
    name: route.name,
    groups: [
      {
        id: "route",
        title: route.name,
        units: [
          {
            id: route.id,
            title: route.name,
            steps: route.items,
            details: route.items.flatMap((i) => i.details || []),
          },
        ],
      },
    ],
  });
}
function example(kind: "build" | "scene"): TestContent {
  const build = kind === "build";
  return contentSchema.parse({
    kind: "qa-test-content",
    schemaVersion: 1,
    id: "example-" + kind,
    name: build ? "构建验证 · 示例" : "场景交互 · 示例",
    groups: (build ? ["Web 手机", "Web 桌面"] : ["主菜单", "背包"]).map(
      (group, gi) => ({
        id: "g" + gi,
        title: group,
        units: (build
          ? ["发布组合", "调试组合"]
          : ["进入并返回", "状态恢复"]
        ).map((title, ui) => ({
          id: `u${gi}${ui}`,
          title,
          summary: build
            ? `调试 ${ui ? "开" : "关"} · MD5 ${ui ? "关" : "开"}`
            : "进入 → 操作 → 返回",
          stages: build
            ? ["应用配置", "构建", "检查输出"]
            : ["准备场景", "交互", "核对状态"],
          details: build
            ? [
                {
                  title: "公共配置",
                  fields: [
                    { label: "调试模式", value: ui ? "开" : "关" },
                    { label: "MD5 缓存", value: ui ? "关" : "开" },
                  ],
                },
                {
                  title: "专属配置",
                  fields: [
                    { label: "平台", value: group },
                    { label: "方向", value: gi ? "自适应" : "竖屏" },
                  ],
                },
              ]
            : [
                {
                  title: "交互流程",
                  fields: [
                    { label: "场景", value: group },
                    { label: "路径", value: "进入 → 操作 → 返回" },
                  ],
                },
                {
                  title: "检查条件",
                  fields: [{ label: "返回状态", value: "入口可再次操作" }],
                },
              ],
          steps: [
            {
              id: "prepare",
              title: build ? "核对配置" : "确认初始状态",
              action: build
                ? "按配置概览设置并重新打开。"
                : "进入目标场景，确认入口可用。",
              expected: build
                ? "公共与专属配置正确保留。"
                : "控件可见，初始状态正确。",
            },
            {
              id: "check",
              title: build ? "检查输出与运行" : "完成交互并返回",
              action: build
                ? "检查本次输出，打开产物。"
                : "按交互路径操作，返回后再次尝试。",
              expected: build
                ? "输出完整，基本场景可用。"
                : "返回后入口恢复可用。",
            },
          ],
        })),
      }),
    ),
  });
}
export function MountDialog({
  save,
  close,
}: {
  save: (content: TestContent, source: string) => Promise<boolean>;
  close: () => void;
}) {
  const [error, setError] = useState(""),
    [pending, setPending] = useState(false);
  async function mount(content: TestContent, source: string) {
    setPending(true);
    try {
      if (await save(content, source)) close();
    } catch (e) {
      setError(String(e));
    } finally {
      setPending(false);
    }
  }
  async function importContent() {
    setError("");
    try {
      const file = await chooseFile();
      if (!file) return;
      const raw = JSON.parse(await file.text());
      const content =
        raw.kind === "qa-personal-route"
          ? fromRoute({
              ...routeFileSchema.parse(raw),
              id: crypto.randomUUID(),
            })
          : contentSchema.parse(raw);
      await mount(content, file.name);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  return (
    <Dialog title="导入人工测试链路" onClose={close}>
      <p className="hint">
        导入操作描述和预期结果，由 QA 逐项检查。自动化用例请从自动化入口载入。
      </p>
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
      <fieldset disabled={pending} className="plain-fieldset">
        <button
          className="primary wide-button"
          onClick={() => void importContent()}
        >
          选择测试内容 / 个人链路 JSON
        </button>
        <details>
          <summary>体验人工检查示例</summary>
          <p className="hint">
            示例只演示操作描述和预期结果，不代表自动化能力。
          </p>
          <div className="toolbar">
            <button
              onClick={() => void mount(example("scene"), "用户选择的模拟示例")}
            >
              挂载场景示例
            </button>
            <button
              onClick={() =>
                download("test-content.example.json", example("scene"))
              }
            >
              下载格式示例
            </button>
          </div>
        </details>
      </fieldset>
    </Dialog>
  );
}
export { ContentEditor } from "./ContentEditor";
