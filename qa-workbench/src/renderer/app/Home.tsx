import type { ReactNode } from "react";
import type { State, Environment } from "../../shared/model";
import { targetLabel, editorName } from "../features/targets/testTarget";
export function Home({
  state,
  manual,
  automation,
  selectTarget,
  selectEnvironment,
  launch,
  continuation,
}: {
  state: State;
  manual: () => void;
  automation: () => void;
  selectTarget: () => void;
  selectEnvironment: (environment: Environment) => void;
  launch: (environment: Environment) => void;
  continuation: ReactNode;
}) {
  const project = state.projects.find((p) => p.id === state.selectedProjectId),
    environment = state.environments.find(
      (e) => e.id === state.selectedEnvironmentId,
    );
  return (
    <section>
      <div className="page-heading">
        <h1>今天，从哪里开始？</h1>
      </div>
      <div className="testing-entries">
        <button onClick={manual}>
          <h2>自己测试</h2>
          <p>使用已有链路，或边测边记录。</p>
          <span>进入 →</span>
        </button>
        <button onClick={automation}>
          <h2>自动化测试</h2>
          <p>选择接入的工具和链路，查看用例与进度。</p>
          <span>进入 →</span>
        </button>
      </div>
      {continuation}
      <section className="home-target">
        <div className="section-heading">
          <h2>测试目标</h2>
          <button className="text-button" onClick={selectTarget}>
            {environment ? "更换目标" : "选择目标"}
          </button>
        </div>
        <div className="home-current-target">
          <div>
            <strong>{targetLabel(project, environment)}</strong>
            {environment?.softwarePath && (
              <p className="target-path">{environment.softwarePath}</p>
            )}
          </div>
          <button
            onClick={() =>
              environment?.softwarePath ? launch(environment) : selectTarget()
            }
          >
            启动编辑器
          </button>
        </div>
        {state.environments
          .filter((e) => e.id !== environment?.id)
          .sort((a, b) =>
            (b.lastUsedAt || "").localeCompare(a.lastUsedAt || ""),
          )
          .slice(0, 3)
          .map((e) => (
            <div className="recent-target-row" key={e.id}>
              <button
                className="text-button"
                onClick={() => selectEnvironment(e)}
              >
                <span>
                  {editorName(e.softwarePath)} {e.version}
                </span>
                <small>
                  → {state.projects.find((p) => p.id === e.projectId)?.name}
                </small>
              </button>
              <button className="quiet" onClick={() => launch(e)}>
                启动
              </button>
            </div>
          ))}
      </section>
    </section>
  );
}
