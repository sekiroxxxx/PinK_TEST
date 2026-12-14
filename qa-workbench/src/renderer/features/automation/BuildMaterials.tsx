import { useState } from "react";
import { Dialog, PathInput } from "../../components/Dialog";
import { SchemaInput } from "../structured/SchemaInput";
import { message } from "./presentation";
import type {
  BuildChain,
  BuildTarget,
  CreatorSettings,
} from "./buildStudioModel";
import {
  effectiveAgcMaterial,
  type AutomaticBuildVersion,
  type AgcMaterial,
} from "./automaticBuildDraft";
import type { SetupActionResult } from "@qa/automation-contracts";

export function agcSummary(material: ReturnType<typeof effectiveAgcMaterial>) {
  if (!material.path) return "未指定补充文件";
  const source = material.source === "override" ? "本版指定" : "整轮默认";
  const policy = material.replace ? "允许替换无效配置" : "不允许替换";
  return [source, material.path, policy].join(" · ");
}

export function AutomaticAgcDialog({
  settings,
  row,
  save,
  close,
}: {
  settings: CreatorSettings;
  row?: AutomaticBuildVersion;
  save: (material: AgcMaterial) => void;
  close: () => void;
}) {
  const initial = row ?? settings;
  const [file, setFile] = useState(initial.agcServiceConfigPath ?? "");
  const [inherit, setInherit] = useState(!!row && !file);
  const [replace, setReplace] = useState(initial.replaceAgcServiceConfig);
  const path = file.trim();
  const material: AgcMaterial = inherit
    ? replace === undefined
      ? {}
      : { replaceAgcServiceConfig: replace }
    : path
      ? {
          agcServiceConfigPath: path,
          replaceAgcServiceConfig: replace === true,
        }
      : {};
  const effective = effectiveAgcMaterial(settings, material);
  function restoreDefault() {
    setInherit(true);
    setFile("");
    setReplace(undefined);
  }
  return (
    <Dialog
      title={row ? "此版本 AGC 材料" : "整轮 AGC 材料"}
      onClose={close}
      footer={
        <>
          <button onClick={close}>取消</button>
          <button
            className="primary"
            disabled={!!row && !inherit && !path}
            onClick={() => save(material)}
          >
            {row ? "用于此版本" : "用于整轮"}
          </button>
        </>
      }
    >
      <p className="hint">
        {row
          ? "Creator " +
            row.version +
            " · " +
            (row.projectPath || "构建时新建工程")
          : "全平台构建时，未单独指定文件的版本使用此默认文件。"}
      </p>
      {row && (
        <label className="field">
          文件来源
          <select
            value={inherit ? "default" : "override"}
            onChange={(event) => {
              if (event.target.value === "default") restoreDefault();
              else {
                setInherit(false);
                setReplace(false);
              }
            }}
          >
            <option value="default">继承整轮文件</option>
            <option value="override">为此版本另选文件</option>
          </select>
        </label>
      )}
      {inherit ? (
        <label className="field">
          替换权限
          <select
            value={replace === undefined ? "inherit" : String(replace)}
            onChange={(event) => {
              const policy = event.target.value;
              setReplace(policy === "inherit" ? undefined : policy === "true");
            }}
          >
            <option value="inherit">跟随整轮设置</option>
            <option value="false">此版本不允许替换</option>
            <option value="true" disabled={!settings.agcServiceConfigPath}>
              本轮允许此版本替换无效配置
            </option>
          </select>
        </label>
      ) : (
        <>
          <PathInput
            label="华为 AGC 服务配置文件"
            kind="file"
            value={file}
            onChange={(value) => {
              setFile(value);
              setReplace(false);
            }}
          />
          <label className="studio-check">
            <input
              type="checkbox"
              checked={!!path && replace === true}
              disabled={!path}
              onChange={(event) => setReplace(event.target.checked)}
            />
            本轮允许替换未通过校验的 AGC 配置
          </label>
        </>
      )}
      {row ? (
        <>
          <p role="status" className="agc-summary">
            生效设置 ·{" "}
            {inherit || path ? agcSummary(effective) : "请为此版本选择文件"}
          </p>
          {(!inherit || replace !== undefined) && (
            <button className="text-button" onClick={restoreDefault}>
              恢复整轮设置
            </button>
          )}
        </>
      ) : (
        file && (
          <button
            className="text-button"
            onClick={() => {
              setFile("");
              setReplace(false);
            }}
          >
            移除默认文件
          </button>
        )
      )}
      <p className="hint">
        优先使用工程中有效的 AGC 配置。补充文件使用本机 JSON
        绝对路径，缺失或不可读时由 Builder 校验。
      </p>
    </Dialog>
  );
}

export function BuildMaterials({
  pluginId,
  chain,
  target,
  change,
  close,
  applying,
  applied,
  toolsOnly = false,
}: {
  pluginId: string;
  chain: BuildChain;
  target: BuildTarget;
  change: (next: BuildTarget) => void;
  close: () => void;
  applying: () => void;
  applied: (message: string) => void;
  toolsOnly?: boolean;
}) {
  const props = chain.targetSchema.properties ?? {};
  const agc = toolsOnly ? undefined : props.agcServiceConfigPath,
    manifest = props.materialsPath;
  const key = agc ? "agcServiceConfigPath" : "materialsPath";
  const [file, setFile] = useState(String(target[key] ?? ""));
  const [replace, setReplace] = useState(
    target.replaceAgcServiceConfig === true,
  );
  const [toolValues, setToolValues] = useState<BuildTarget>({});
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [result, setResult] = useState<SetupActionResult>();
  const action = chain.setupActions?.find(
    (a) => a.id === "configureAndroidTools",
  );
  const [tab, setTab] = useState<"files" | "tools">(
    agc || manifest ? "files" : "tools",
  );
  const fileChanged =
    file !== String(target[key] ?? "") ||
    replace !== (target.replaceAgcServiceConfig === true);
  function useFile() {
    if (!fileChanged) {
      close();
      return;
    }
    const next = { ...target };
    delete next[key];
    delete next.replaceAgcServiceConfig;
    if (file.trim()) {
      next[key] = file.trim();
      if (agc && props.replaceAgcServiceConfig && replace)
        next.replaceAgcServiceConfig = true;
    }
    change(next);
    close();
  }
  async function configure() {
    if (!action || busy) return;
    applying();
    setBusy(true);
    setError("");
    setResult(undefined);
    try {
      const fields = Object.fromEntries(
        Object.entries(toolValues).filter(
          ([, v]) => typeof v === "string" && v.trim(),
        ),
      );
      const response = await window.qa.setupAction(pluginId, {
        chainId: chain.id,
        actionId: action.id,
        input: { ...target, ...fields },
      });
      setResult(response);
      applied(response.message);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      title={toolsOnly ? "Android 工具路径" : "材料与工具"}
      onClose={() => {
        if (!busy) close();
      }}
      footer={
        <>
          <button disabled={busy} onClick={close}>
            {tab === "files" || fileChanged ? "取消" : "关闭"}
          </button>
          {(tab === "files" || fileChanged) && (
            <button className="primary" disabled={busy} onClick={useFile}>
              用于本轮
            </button>
          )}
        </>
      }
    >
      <p className="hint">
        {String(target.version ?? "")} ·{" "}
        {String(target.projectPath || "尚未选择工程")}
      </p>
      <fieldset className="plain-fieldset" disabled={busy}>
        {action && (agc || manifest) && (
          <div className="toolbar studio-tabbar">
            {(["files", "tools"] as const).map((t) => (
              <button
                key={t}
                aria-pressed={tab === t}
                onClick={() => setTab(t)}
              >
                {t === "tools" ? "Android 工具路径" : "本轮材料"}
              </button>
            ))}
          </div>
        )}
        {tab === "files" && (agc || manifest) && (
          <section className="studio-form">
            <SchemaInput
              schema={agc ?? manifest}
              label={(agc ?? manifest).title ?? "材料文件"}
              value={file}
              change={(v) => {
                setFile(String(v ?? ""));
                setReplace(false);
              }}
            />
            <p className="hint">
              {agc
                ? "优先沿用工程中有效的 AGC 配置。执行华为 AGC 构建项时，执行器按需导入此文件并回读。"
                : "选择执行器使用的本机材料清单。各项引用的适用性与缺件原因以执行器预览为准。"}
            </p>
            {agc && props.replaceAgcServiceConfig && (
              <label className="studio-check">
                <input
                  type="checkbox"
                  checked={replace && !!file.trim()}
                  disabled={!file.trim()}
                  onChange={(e) => setReplace(e.target.checked)}
                />
                {props.replaceAgcServiceConfig.title}
              </label>
            )}
            {file && (
              <button
                className="text-button"
                onClick={() => {
                  setFile("");
                  setReplace(false);
                }}
              >
                移除本轮文件
              </button>
            )}
          </section>
        )}
        {tab === "tools" && action && (
          <section className="studio-form">
            <h3>{action.title}</h3>
            <p>{action.inputSchema.description}</p>
            {Object.entries(action.inputSchema.properties ?? {})
              .filter(([key]) => !Object.hasOwn(props, key))
              .map(([key, schema]) => (
                <SchemaInput
                  key={key}
                  label={schema.title || key}
                  schema={schema}
                  value={toolValues[key]}
                  change={(v) => {
                    setToolValues({ ...toolValues, [key]: v });
                    setResult(undefined);
                    setError("");
                  }}
                />
              ))}
            <button
              disabled={
                !Object.values(toolValues).some(
                  (v) => typeof v === "string" && v.trim(),
                )
              }
              onClick={() => void configure()}
            >
              {busy ? "正在应用…" : "应用到 Creator 并回读"}
            </button>
            {error && (
              <p role="alert" className="error-text">
                {error}
              </p>
            )}
            {result && (
              <div role="status">
                <strong>{result.message}</strong>
                {result.items?.map((r, i) => (
                  <div
                    key={i}
                    className={r.values.error ? "operation-problem" : ""}
                  >
                    <p>{r.title}</p>
                    {typeof r.values.error === "string" &&
                      !r.title.includes(r.values.error) && (
                        <small>{r.values.error}</small>
                      )}
                    {typeof r.values.path === "string" && !!r.values.error && (
                      <small>实际回读 · {r.values.path || "未取得路径"}</small>
                    )}
                  </div>
                ))}
                <small>重新获取用例可读取更新后的候选值。</small>
              </div>
            )}
          </section>
        )}
      </fieldset>
    </Dialog>
  );
}
