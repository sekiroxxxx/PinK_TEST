import { useState, type ReactNode } from "react";
import type {
  ParameterSchema,
  PluginDescriptor,
  TaskPreview,
} from "@qa/automation-contracts";
import { Dialog } from "../../components/Dialog";
import { download } from "../../browserBridge";
import { SchemaInput } from "../structured/SchemaInput";
import {
  BuildEnvironment,
  DashboardVersionPicker,
  creatorEnvironmentLabel,
  environmentValues,
  rememberedEnvironment,
  withEnvironment,
} from "./BuildEnvironment";
import { ChainPicker } from "./ChainPicker";
import { type BuildTarget } from "./buildStudioModel";
import { statusLabels } from "./presentation";
import { StudioIcon } from "./StudioIcon";

type Props = {
  plugin: PluginDescriptor;
  plugins: PluginDescriptor[];
  switchChain: (p: string, c: string) => void;
  exit: () => void;
  history: () => void;
  sceneTarget?: BuildTarget;
  rows: BuildTarget[];
  setRows: (v: BuildTarget[]) => void;
  createRow: (v?: BuildTarget) => BuildTarget;
  idKey: string;
  rowSchema: ParameterSchema;
  title: string;
  rename: (v: string) => void;
  plan?: TaskPreview;
  review: () => void;
  start: () => void;
  adjust: () => void;
  busy: boolean;
  error: string;
  actions: ReactNode;
  draftNotice: ReactNode;
};
export function CreatorQueueStudio(p: Props) {
  const [modal, setModal] = useState<
      | "environment"
      | "row"
      | "row-env"
      | "queue-default-picker"
      | "queue-picker"
      | "row-picker"
      | "install"
      | null
    >(null),
    [edit, setEdit] = useState<BuildTarget>({});
  const [tab, setTab] = useState("edit");
  const [env, setEnv] = useState(() =>
    environmentValues(rememberedEnvironment()),
  );
  const hidden = [
    "creatorPath",
    "dashboardPath",
    "version",
    "launchMode",
    ...(edit.launchMode === "direct" ? ["template"] : []),
  ];
  const rowFields = Object.entries(p.rowSchema.properties ?? {}).filter(
    ([k]) => !hidden.includes(k),
  );
  const cleanupLabels = p.rowSchema.properties?.cleanup?.enumLabels;
  function openRow(r?: BuildTarget) {
    const source = p.sceneTarget;
    const launch = source
      ? { launchMode: "dashboard", dashboardPath: source.dashboardPath }
      : env;
    setEdit(structuredClone(r ?? p.createRow(launch)));
    setModal("row");
  }
  const dashboardPath = String(
    p.sceneTarget?.dashboardPath ?? env.dashboardPath ?? "",
  );
  const editId = edit[p.idKey];
  function appendVersions(installs: BuildTarget[]) {
    p.setRows([...p.rows, ...installs.map(p.createRow)]);
  }
  function shift(i: number, step: number) {
    const rows = [...p.rows];
    const next = i + step;
    if (next < 0 || next >= rows.length) return;
    [rows[next], rows[i]] = [rows[i], rows[next]];
    p.setRows(rows);
  }
  const picker = (
    <ChainPicker
      plugins={p.plugins}
      pluginId={p.plugin.id}
      chainId="connect"
      choose={p.switchChain}
    />
  );
  const editor = (
    <>
      <div className="studio-queue-title">
        <h3>{p.plan ? "接入队列预览" : "版本接入队列"}</h3>
        <small>零构建</small>
      </div>
      {p.draftNotice}
      {p.plan ? (
        <>
          <p>{p.plan.reason}</p>
          <ol className="queue-reviewed-rows">
            {p.plan.items.map((i) => {
              const row = p.rows.find((r) => r[p.idKey] === i.id);
              const cleanup = cleanupLabels?.[String(row?.cleanup)];
              return (
                <li key={i.id}>
                  <strong>
                    {i.title} ·{" "}
                    {i.status === "ready" ? "就绪" : statusLabels[i.status]}
                  </strong>
                  {row && (
                    <div title={String(row.projectPath ?? "")}>
                      工程 · {String(row.projectPath || "待选择")}
                    </div>
                  )}
                  {cleanup && <small>{cleanup}</small>}
                  {i.reason && <small>{i.reason}</small>}
                </li>
              );
            })}
          </ol>
          <p>计划构建提交 {p.plan.plannedSubmissions ?? "待确认"} 次</p>
          {!p.plan.canStart && (
            <button
              className="text-button"
              onClick={() =>
                download("creator-queue-preflight.json", {
                  kind: "qa-queue-preflight-report",
                  schemaVersion: 1,
                  exportedAt: new Date().toISOString(),
                  preview: p.plan,
                  plannedItems: p.rows,
                })
              }
            >
              导出队列预检报告
            </button>
          )}
        </>
      ) : (
        <>
          {p.sceneTarget && dashboardPath && (
            <DashboardVersionPicker
              key={dashboardPath}
              plugin={p.plugin}
              path={dashboardPath}
              mode="queue"
              inline
              apply={appendVersions}
            />
          )}
          <label className="field">
            任务名称
            <input value={p.title} onChange={(e) => p.rename(e.target.value)} />
          </label>
          {!p.rows.length && <p>添加 Creator 版本后，为每项选择工程。</p>}
          {p.rows.map((row, i) => {
            const cleanup = cleanupLabels?.[String(row.cleanup)];
            return (
              <section key={String(row[p.idKey])} className="studio-queue-item">
                <div>
                  <strong>
                    {i + 1}. {creatorEnvironmentLabel(row)}
                  </strong>
                  <p title={String(row.projectPath || "")}>
                    {String(row.projectPath || "待选工程")}
                  </p>
                  {cleanup && <small>{cleanup}</small>}
                  {row.launchMode === "dashboard" &&
                    p.sceneTarget &&
                    row.dashboardPath !== p.sceneTarget.dashboardPath && (
                      <small>
                        Dashboard · {String(row.dashboardPath ?? "待选择")}
                      </small>
                    )}
                </div>
                <div className="toolbar">
                  <button onClick={() => openRow(row)}>编辑</button>
                  <button disabled={!i} onClick={() => shift(i, -1)}>
                    前移
                  </button>
                  <button
                    disabled={i === p.rows.length - 1}
                    onClick={() => shift(i, 1)}
                  >
                    后移
                  </button>
                  <button
                    onClick={() => p.setRows(p.rows.filter((r) => r !== row))}
                  >
                    移出
                  </button>
                </div>
              </section>
            );
          })}
          <div className="toolbar">
            {dashboardPath &&
              !p.sceneTarget &&
              env.launchMode === "dashboard" && (
                <button onClick={() => setModal("queue-picker")}>
                  添加版本
                </button>
              )}
            <button onClick={() => openRow()}>添加待补项</button>
            {p.actions && (
              <button
                className="text-button"
                onClick={() => setModal("install")}
              >
                管理安装
              </button>
            )}
          </div>
        </>
      )}
      {p.error && (
        <p className="error-text" role="alert">
          {p.error}
        </p>
      )}
    </>
  );
  const controls = (
    <>
      {p.plan ? (
        <>
          <button onClick={p.adjust}>返回调整</button>
          <button
            className="primary"
            disabled={!p.plan.canStart}
            onClick={p.start}
          >
            开始接入
          </button>
        </>
      ) : (
        <button
          className="primary"
          disabled={!p.title.trim()}
          onClick={p.review}
        >
          预览接入队列
        </button>
      )}
    </>
  );
  return (
    <section
      className={
        p.sceneTarget ? "studio-scene-queue" : "build-studio tab-" + tab
      }
      data-page={p.sceneTarget ? "scene-queue" : "creator-queue-studio"}
    >
      {p.sceneTarget ? (
        <fieldset
          className="plain-fieldset"
          disabled={p.busy}
          aria-busy={p.busy}
        >
          {editor}
          <div className="queue-scene-controls">{controls}</div>
        </fieldset>
      ) : (
        <>
          <div className="studio-narrow-tabs">
            {picker}
            {["directory", "edit", "scope"].map((k, i) => (
              <button key={k} onClick={() => setTab(k)}>
                {["目录", "队列", "本轮"][i]}
              </button>
            ))}
          </div>
          <fieldset className="plain-fieldset studio-layout" disabled={p.busy}>
            <aside className="studio-directory">
              {picker}
              <nav className="studio-navigation">
                <button aria-current="page" onClick={() => setTab("edit")}>
                  <StudioIcon name="work" />
                  接入队列
                </button>
                <button onClick={p.history}>
                  <StudioIcon name="history" />
                  运行记录
                </button>
              </nav>
              <div className="studio-dir-foot">
                <button onClick={p.exit}>集合与草稿</button>
              </div>
            </aside>
            <section className="studio-editor">{editor}</section>
            <aside className="studio-inspector">
              <h3>接入顺序 · {p.rows.length} 项</h3>
              <div className="studio-inspector-scroll">
                {" "}
                <section className="studio-target-summary">
                  <div className="studio-env-title">
                    <StudioIcon name="environment" />
                    <small>当前启动环境</small>
                    <strong>{creatorEnvironmentLabel(env)}</strong>
                    <code>
                      {String(env.dashboardPath ?? env.creatorPath ?? "")}
                    </code>
                  </div>
                  <div className="studio-env-actions">
                    <button
                      disabled={p.busy || !!p.plan}
                      onClick={() => setModal("environment")}
                    >
                      更改环境
                    </button>
                    {env.launchMode === "dashboard" && dashboardPath && (
                      <button
                        disabled={p.busy || !!p.plan}
                        onClick={() => setModal("queue-default-picker")}
                      >
                        选择默认接入版本
                      </button>
                    )}
                  </div>
                  <div>
                    <small>测试工程</small>
                    <strong>逐版本选择</strong>
                  </div>
                </section>
                {p.rows.map((r, i) => (
                  <p key={String(r[p.idKey])}>
                    {i + 1}. {creatorEnvironmentLabel(r)}
                    <br />
                    <small>{String(r.projectPath ?? "")}</small>
                  </p>
                ))}
              </div>
              <div className="studio-foot">{controls}</div>
            </aside>
          </fieldset>
        </>
      )}
      {(modal === "environment" || modal === "row-env") && (
        <BuildEnvironment
          target={modal === "row-env" ? edit : env}
          remember={false}
          confirmLabel={
            modal === "environment" ? "用于接入队列" : "用于此版本项"
          }
          close={() => setModal(modal === "row-env" ? "row" : null)}
          apply={(v) => {
            if (modal === "row-env") {
              const next = withEnvironment(edit, v);
              if (v.launchMode === "direct") delete next.template;
              setEdit(next);
            } else setEnv(v);
          }}
        />
      )}
      {modal === "row" && (
        <Dialog
          title="版本项"
          onClose={() => setModal(null)}
          footer={
            <>
              <button onClick={() => setModal(null)}>取消</button>
              <button
                className="primary"
                onClick={() => {
                  p.setRows(
                    p.rows.some((r) => r[p.idKey] === editId)
                      ? p.rows.map((r) => (r[p.idKey] === editId ? edit : r))
                      : [...p.rows, edit],
                  );
                  setModal(null);
                }}
              >
                用于此版本项
              </button>
            </>
          }
        >
          <div className="studio-form">
            <div className="section-heading">
              <strong>{creatorEnvironmentLabel(edit)}</strong>
              <button onClick={() => setModal("row-env")}>选择启动环境</button>
            </div>
            {edit.launchMode === "dashboard" && !!edit.dashboardPath && (
              <button onClick={() => setModal("row-picker")}>
                选择 Creator 版本
              </button>
            )}
            {rowFields.map(([key, schema]) => (
              <SchemaInput
                key={key}
                label={schema.title || key}
                schema={
                  key === "projectPath"
                    ? { ...schema, format: "directory" }
                    : schema
                }
                value={edit[key]}
                change={(v) =>
                  setEdit((old) => ({
                    ...old,
                    [key]: v === "" ? undefined : v,
                  }))
                }
              />
            ))}
          </div>
        </Dialog>
      )}
      {modal === "queue-picker" && (
        <DashboardVersionPicker
          plugin={p.plugin}
          path={dashboardPath}
          mode="queue"
          close={() => setModal(null)}
          apply={appendVersions}
        />
      )}
      {(modal === "row-picker" || modal === "queue-default-picker") && (
        <DashboardVersionPicker
          plugin={p.plugin}
          path={
            modal === "row-picker"
              ? String(edit.dashboardPath ?? "")
              : dashboardPath
          }
          mode="row"
          target={modal === "row-picker" ? edit : env}
          close={() => setModal(modal === "row-picker" ? "row" : null)}
          apply={(values) => {
            if (modal === "row-picker")
              setEdit((current) => withEnvironment(current, values));
            else setEnv(values);
          }}
        />
      )}
      {modal === "install" && (
        <Dialog title="管理 Dashboard 安装" onClose={() => setModal(null)}>
          {p.actions}
        </Dialog>
      )}
    </section>
  );
}
