import { useEffect, useRef, useState, type ReactNode } from "react";
import type { TaskPreview } from "@qa/automation-contracts";
import { Dialog, PathInput } from "../../components/Dialog";
import {
  automaticTemplateLabel,
  effectiveAgcMaterial,
  type AutomaticBuildTemplate,
  type AutomaticBuildVersion,
} from "./automaticBuildDraft";
import type { CreatorSettings } from "./buildStudioModel";
import { versionTitle } from "./BuildVersionTargets";
import { agcSummary } from "./BuildMaterials";
import "./automaticBuild.css";

export function AutomaticBuildSettings({
  settings,
  current,
  hasNewProjects,
  change,
  editProject,
  projectActions,
  editAgc,
  prepareCases,
  preparing,
}: {
  settings: CreatorSettings;
  current: AutomaticBuildVersion;
  hasNewProjects: boolean;
  change: (update: (settings: CreatorSettings) => CreatorSettings) => void;
  editProject: () => void;
  projectActions?: ReactNode;
  editAgc?: (scope: "roundAgc" | "versionAgc") => void;
  prepareCases: () => void;
  preparing: boolean;
}) {
  const agc = editAgc && effectiveAgcMaterial(settings, current);
  return (
    <section className="automatic-build-main" aria-label="本轮工程配置">
      {hasNewProjects && (
        <div className="automatic-build-settings">
          <label className="field">
            默认工程模板
            <select
              value={settings.defaultTemplate}
              onChange={(event) => {
                const defaultTemplate = event.target
                  .value as AutomaticBuildTemplate;
                change((previous) => ({ ...previous, defaultTemplate }));
              }}
            >
              <option value="hello-world">Hello World</option>
              <option value="gi">GI</option>
            </select>
          </label>
          <div className="automatic-root-field">
            <PathInput
              label="新建工程根目录"
              value={settings.projectRoot}
              onChange={(projectRoot) =>
                change((previous) => ({ ...previous, projectRoot }))
              }
            />
            {!settings.projectRoot.trim() && (
              <small>需要新建工程时，先设置根目录。</small>
            )}
          </div>
        </div>
      )}
      {editAgc && (
        <div className="automatic-agc-default">
          <button className="text-button" onClick={() => editAgc("roundAgc")}>
            整轮 AGC 材料
          </button>
          <small className="agc-summary">
            {settings.agcServiceConfigPath
              ? settings.agcServiceConfigPath +
                (settings.replaceAgcServiceConfig
                  ? " · 允许替换无效配置"
                  : " · 不允许替换")
              : "未指定补充文件，由 Builder 检查工程配置"}
          </small>
        </div>
      )}
      <section className="review-group automatic-current-version">
        <div>
          <h3>{versionTitle(current)}</h3>
          <p className="fullpath">
            {current.projectPath
              ? current.projectPath
              : "构建时新建 · " +
                automaticTemplateLabel(
                  current.template ?? settings.defaultTemplate,
                )}
          </p>
          {current.creationReceiptId && <small>已关联建项回执</small>}
          {agc?.path && (
            <small className="agc-summary">
              AGC ·{" "}
              {agc.source === "default"
                ? "继承整轮文件 · " +
                  (agc.replace ? "允许替换无效配置" : "不允许替换")
                : agcSummary(agc)}
            </small>
          )}
        </div>
        <div className="toolbar automatic-project-actions">
          {projectActions}
          <button type="button" data-version-project onClick={editProject}>
            工程设置
          </button>
          {editAgc && (
            <button type="button" onClick={() => editAgc("versionAgc")}>
              此版本 AGC 材料
            </button>
          )}
        </div>
      </section>
      <section className="creator-case-preparation">
        <div>
          <strong>此版本用例</strong>
          <p>需要调整组合时，先读取此工程的 Builder 用例。</p>
        </div>
        <button type="button" onClick={prepareCases} disabled={preparing}>
          {preparing ? "正在获取用例…" : "接入并获取用例"}
        </button>
      </section>
    </section>
  );
}

export function AutomaticProjectEditor({
  row,
  defaultTemplate,
  close,
  save,
}: {
  row: AutomaticBuildVersion;
  defaultTemplate: AutomaticBuildTemplate;
  close: () => void;
  save: (row: AutomaticBuildVersion) => void;
}) {
  type Choice = "default" | "existing" | AutomaticBuildTemplate;
  const [source, setSource] = useState<Choice>(
    row.projectPath ? "existing" : (row.template ?? "default"),
  );
  const [path, setPath] = useState(row.projectPath ?? "");
  return (
    <Dialog
      title={versionTitle(row) + " 工程设置"}
      onClose={close}
      footer={
        <>
          <button onClick={close}>取消</button>
          <button
            className="primary"
            disabled={source === "existing" && !path.trim()}
            onClick={() => {
              const { template, projectPath, creationReceiptId, ...identity } =
                row;
              save({
                ...identity,
                ...(source === "existing"
                  ? {
                      projectPath: path.trim(),
                      ...(path.trim() === projectPath &&
                        creationReceiptId && { creationReceiptId }),
                    }
                  : source === "default"
                    ? {}
                    : { template: source }),
              });
            }}
          >
            {source === "existing" ? "使用此工程" : "保存新建计划"}
          </button>
        </>
      }
    >
      <label className="field">
        工程来源
        <select
          value={source}
          onChange={(e) => setSource(e.target.value as Choice)}
        >
          <option value="default">
            沿用默认模板 · {automaticTemplateLabel(defaultTemplate)}
          </option>
          <option value="hello-world">构建时新建 · Hello World</option>
          <option value="gi">构建时新建 · GI</option>
          <option value="existing">使用已有工程</option>
        </select>
      </label>
      {source === "existing" ? (
        <PathInput label="已有工程目录" value={path} onChange={setPath} />
      ) : (
        <p className="hint">开始构建后，Dashboard 会按此模板创建工程。</p>
      )}
    </Dialog>
  );
}

export function AutomaticBuildPreview({
  preview,
  versionItems,
  settings,
  selected,
  canStart,
  adjust,
}: {
  preview: TaskPreview;
  versionItems: AutomaticBuildVersion[];
  settings: CreatorSettings;
  selected?: string;
  canStart: boolean;
  adjust: (targetItemId: string) => void;
}) {
  const region = useRef<HTMLElement>(null);
  useEffect(() => {
    region.current?.focus({ preventScroll: true });
    region.current?.scrollIntoView({ block: "start" });
  }, [preview]);
  const planned = new Map(
    preview.automaticPlan?.targets.map((row) => [
      row.targetItemId,
      row.project,
    ]),
  );
  const byId = new Map(versionItems.map((row) => [row.versionItemId, row]));
  const ordered = preview.automaticPlan
    ? preview.automaticPlan.targets.flatMap(
        ({ targetItemId }) => byId.get(targetItemId) ?? [],
      )
    : versionItems;
  const messages = preview.items.filter(
    (item) => item.status !== "ready" || item.reason,
  );
  return (
    <section ref={region} tabIndex={-1} aria-label="执行器确认的自动构建计划">
      <p className="build-plan-overview">
        {preview.selectedCount} 个版本 · 每版全部平台 · 平台清单和提交数待发现
      </p>
      {canStart && (
        <p>
          开始后按顺序准备工程并启动各版本。明确的失败会记录后继续，现场待核对时会暂停后续派发。
        </p>
      )}
      {preview.reason && (
        <p
          className={canStart ? "hint" : "operation-problem"}
          role={canStart ? undefined : "alert"}
        >
          {preview.reason}
        </p>
      )}
      {!preview.reason && !canStart && (
        <p className="operation-problem" role="alert">
          执行器未确认整轮计划。
        </p>
      )}
      <ol className="automatic-plan-list">
        {ordered.map((row) => {
          const project = planned.get(row.versionItemId);
          const existing =
            project?.source === "existing"
              ? project.projectPath
              : row.projectPath;
          const material = effectiveAgcMaterial(settings, row);
          const rowMessages = messages.filter(
            (item) => item.targetItemId === row.versionItemId,
          );
          const showMaterial =
            material.path &&
            !rowMessages.some(
              (item) =>
                item.status === "ready" && item.reason?.includes(material.path),
            );
          return (
            <li
              className="review-group"
              data-preview-target={row.versionItemId}
              key={row.versionItemId}
              data-current={row.versionItemId === selected}
            >
              <h3>{versionTitle(row)}</h3>
              <p>
                {existing
                  ? "使用已有工程"
                  : "构建时新建 · " +
                    automaticTemplateLabel(
                      project?.source === "template"
                        ? project.template
                        : (row.template ?? settings.defaultTemplate),
                    )}
              </p>
              <p className="fullpath">
                {project?.source === "template"
                  ? project.expectedProjectPath
                  : (existing ?? "工程路径待确认")}
              </p>
              {showMaterial && (
                <p className="agc-summary">
                  AGC 补充文件 · {agcSummary(material)}
                </p>
              )}
              {rowMessages.map((item) => (
                <p
                  key={item.id}
                  className={
                    item.status === "ready"
                      ? "hint agc-summary"
                      : "operation-problem"
                  }
                >
                  {item.reason || item.title}
                </p>
              ))}
              {rowMessages.some((item) => item.status === "blocked") && (
                <button onClick={() => adjust(row.versionItemId)}>
                  调整此版本
                </button>
              )}
            </li>
          );
        })}
      </ol>
      {messages
        .filter((item) => !item.targetItemId)
        .map((item) => (
          <p
            key={item.id}
            className={item.status === "ready" ? "hint" : "operation-problem"}
          >
            {item.reason || item.title}
          </p>
        ))}
    </section>
  );
}
