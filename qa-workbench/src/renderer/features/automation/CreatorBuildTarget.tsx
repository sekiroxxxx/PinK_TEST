import { useState } from "react";
import type {
  PluginDescriptor,
  SetupActionResult,
} from "@qa/automation-contracts";
import { SchemaInput } from "../structured/SchemaInput";
import { message } from "./presentation";

type Target = Record<string, unknown>;
type Chain = PluginDescriptor["chains"][number];

function CreatorSetupAction({
  pluginId,
  chain,
  action,
  target,
}: {
  pluginId: string;
  chain: Chain;
  action: NonNullable<Chain["setupActions"]>[number];
  target: Target;
}) {
  const [values, setValues] = useState<Target>({});
  const [result, setResult] = useState<SetupActionResult>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const targetFields = chain.targetSchema.properties ?? {};
  const fields = Object.entries(action.inputSchema.properties ?? {}).filter(
    ([key]) => !Object.hasOwn(targetFields, key),
  );
  const input = Object.fromEntries(
    Object.entries(values).filter(([, value]) =>
      typeof value === "string" ? value.trim() : value !== undefined,
    ),
  );
  async function apply() {
    setBusy(true);
    setError("");
    setResult(undefined);
    try {
      setResult(
        await window.qa.setupAction(pluginId, {
          chainId: chain.id,
          actionId: action.id,
          input: { ...target, ...input },
        }),
      );
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <details>
      <summary>{action.title}</summary>
      <fieldset className="plain-fieldset" disabled={busy}>
        {action.inputSchema.description && (
          <p>{action.inputSchema.description}</p>
        )}
        {fields.map(([key, schema]) => (
          <SchemaInput
            key={key}
            label={schema.title || key}
            schema={schema}
            value={values[key]}
            change={(value) => {
              setValues({ ...values, [key]: value });
              setResult(undefined);
              setError("");
            }}
          />
        ))}
        <button
          type="button"
          disabled={busy || !Object.keys(input).length}
          onClick={() => void apply()}
        >
          {busy ? "正在应用…" : action.title}
        </button>
        {error && <p role="alert">{error}</p>}
        {result && (
          <div role="status">
            <p>{result.message}</p>
            {result.items?.map((item, index) => (
              <p key={index}>{item.title}</p>
            ))}
          </div>
        )}
      </fieldset>
    </details>
  );
}

function DashboardInstallations({
  pluginId,
  chainId,
  path,
  choose,
}: {
  pluginId: string;
  chainId: string;
  path: string;
  choose: (values: Target) => void;
}) {
  const [result, setResult] = useState<SetupActionResult>();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function list() {
    setBusy(true);
    setError("");
    setResult(undefined);
    try {
      setResult(
        await window.qa.setupAction(pluginId, {
          chainId,
          actionId: "listCreators",
          input: { dashboardPath: path },
        }),
      );
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="creator-installations">
      <button disabled={busy || !path} onClick={() => void list()}>
        {busy ? "正在开启 Dashboard 并读取版本…" : "开启 Dashboard 并读取版本"}
      </button>
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
      {result && (
        <>
          <p role="status">{result.message}</p>
          {result.items?.map((item, i) => (
            <button
              key={i}
              onClick={() =>
                choose({
                  creatorPath: item.values.creatorPath,
                  version: item.values.version,
                })
              }
            >
              选用 {item.title}
            </button>
          ))}
        </>
      )}
    </div>
  );
}

export function CreatorBuildTarget({
  plugin,
  chain,
  target,
  change,
}: {
  plugin: PluginDescriptor;
  chain: Chain;
  target: Target;
  change: (v: Target) => void;
}) {
  const properties = chain.targetSchema.properties ?? {},
    mode = target.launchMode;
  const lookup = plugin.chains.find((c) =>
    c.setupActions?.some((a) => a.id === "listCreators"),
  );
  function field(key: string) {
    const schema = properties[key];
    if (!schema) return null;
    const format =
      key === "projectPath"
        ? "directory"
        : ["creatorPath", "dashboardPath"].includes(key)
          ? "file"
          : schema.format;
    return (
      <SchemaInput
        key={key}
        label={schema.title || key}
        schema={{ ...schema, format }}
        value={target[key]}
        change={(v) => change({ ...target, [key]: v })}
      />
    );
  }
  return (
    <div className="creator-build-target">
      <h3>从哪里启动 Creator？</h3>
      <div className="creator-launch-options">
        {["direct", "dashboard"].map((m) => (
          <button
            key={m}
            aria-pressed={mode === m}
            onClick={() => change({ ...target, launchMode: m })}
          >
            <strong>
              {m === "direct" ? "直接启动 Creator" : "通过 Dashboard"}
            </strong>
            <small>
              {m === "direct"
                ? "指定已安装的 Creator 和对应工程"
                : "选用 Dashboard 中的版本，打开本轮工程"}
            </small>
          </button>
        ))}
      </div>
      {typeof mode === "string" && mode && (
        <>
          {mode === "dashboard" && (
            <>
              {field("dashboardPath")}
              {lookup && (
                <DashboardInstallations
                  key={String(target.dashboardPath)}
                  path={String(target.dashboardPath ?? "")}
                  pluginId={plugin.id}
                  chainId={lookup.id}
                  choose={(values) => change({ ...target, ...values })}
                />
              )}
            </>
          )}
          <div className="creator-target-fields">
            {Object.keys(properties)
              .filter(
                (k) =>
                  !["launchMode", "dashboardPath", "platformIds"].includes(k),
              )
              .map(field)}
          </div>
          {chain.setupActions?.map((action) => (
            <CreatorSetupAction
              key={action.id + JSON.stringify(target)}
              pluginId={plugin.id}
              chain={chain}
              action={action}
              target={target}
            />
          ))}
        </>
      )}
    </div>
  );
}
