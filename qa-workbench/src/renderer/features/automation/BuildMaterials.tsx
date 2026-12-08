import { useState } from "react";
import { Dialog } from "../../components/Dialog";
import { SchemaInput } from "../structured/SchemaInput";
import { message } from "./presentation";
import type { BuildChain, BuildTarget } from "./buildStudioModel";
import type { SetupActionResult } from "@qa/automation-contracts";

export function BuildMaterials({
  pluginId,
  chain,
  target,
  change,
  close,
  applying,
  applied,
}: {
  pluginId: string;
  chain: BuildChain;
  target: BuildTarget;
  change: (next: BuildTarget) => void;
  close: () => void;
  applying: () => void;
  applied: (message: string) => void;
}) {
  const props = chain.targetSchema.properties ?? {};
  const agc = props.agcServiceConfigPath,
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
      title="材料与工具"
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
