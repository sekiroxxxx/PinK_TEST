import type { State, Environment } from "../../shared/model";
import { editorName } from "../features/targets/testTarget";

export function ManualTarget({
  state,
  selectTarget,
  selectEnvironment,
  launch,
}: {
  state: State;
  selectTarget: () => void;
  selectEnvironment: (environment: Environment) => void;
  launch: (environment: Environment) => void;
}) {
  const project = state.projects.find((p) => p.id === state.selectedProjectId);
  const environment = state.environments.find(
    (e) => e.id === state.selectedEnvironmentId,
  );
  const recent = state.environments
    .filter((e) => e.id !== environment?.id)
    .sort((a, b) => (b.lastUsedAt || "").localeCompare(a.lastUsedAt || ""))
    .slice(0, 3);
  return (
    <section className="manual-target" aria-label="当前测试目标">
      <div className="manual-target-row">
        <div>
          <small>当前测试目标</small>
          <strong title={environment?.projectPath}>
            {[project?.name, environment?.name, environment?.version]
              .filter(Boolean)
              .join(" · ") || "尚未选择"}
          </strong>
        </div>
        <button onClick={selectTarget}>
          {environment ? "更换目标" : "选择目标"}
        </button>
        <button
          onClick={() =>
            environment?.softwarePath ? launch(environment) : selectTarget()
          }
        >
          启动编辑器
        </button>
      </div>
      {!!recent.length && (
        <details>
          <summary>最近使用的目标</summary>
          {recent.map((e) => (
            <div className="recent-target-row" key={e.id}>
              <button
                className="text-button"
                onClick={() => selectEnvironment(e)}
              >
                {state.projects.find((p) => p.id === e.projectId)?.name} ·{" "}
                {e.name} · {e.version || editorName(e.softwarePath)}
              </button>
              <button disabled={!e.softwarePath} onClick={() => launch(e)}>
                启动
              </button>
            </div>
          ))}
        </details>
      )}
    </section>
  );
}
