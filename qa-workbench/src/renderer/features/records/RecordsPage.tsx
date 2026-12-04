import type { ReactNode } from "react";
import type { State, Run } from "../../../shared/model";
import type { RecordMode } from "../navigation";
export function RecordsPage({
  state,
  mode,
  title,
  back,
  backLabel,
  filter,
  openManual,
  newRound,
  automation,
}: {
  state: State;
  mode: RecordMode;
  title: string;
  back: () => void;
  backLabel: string;
  filter: (mode: RecordMode) => void;
  openManual: (id: string) => void;
  newRound: (run: Run) => void;
  automation: ReactNode;
}) {
  return (
    <section data-page="records">
      <button className="text-button" onClick={back}>
        ← {backLabel}
      </button>
      <div className="page-heading">
        <div>
          <p className="eyebrow">查看原记录，继续检查与复查</p>
          <h1>{title}</h1>
        </div>
      </div>
      <div className="records-filters">
        {(["all", "manual", "automation"] as const).map((value) => (
          <button
            key={value}
            className={value === mode ? "selected" : "quiet"}
            aria-pressed={value === mode}
            onClick={() => filter(value)}
          >
            {{ all: "全部", manual: "人工测试", automation: "自动化" }[value]}
          </button>
        ))}
      </div>
      {mode !== "automation" && (
        <section className="records-section">
          <h2>人工测试</h2>
          {state.runs.length ? (
            [...state.runs].reverse().map((run) => (
              <div className="record-list-row" key={run.id}>
                <button className="run-row" onClick={() => openManual(run.id)}>
                  <div>
                    <strong>{run.title}</strong>
                    <p>
                      {run.project.name} ·{" "}
                      {run.environment.version || "未填写版本"} ·{" "}
                      {new Date(run.startedAt).toLocaleString()}
                    </p>
                  </div>
                  <span className="badge">
                    {run.finishedAt ? "已整理 · 可复查" : "进行中"}
                  </span>
                  <span>
                    {run.items.filter((i) => i.status !== "unchecked").length}/
                    {run.items.length}
                  </span>
                </button>
                <button className="text-button" onClick={() => newRound(run)}>
                  开始新一轮
                </button>
              </div>
            ))
          ) : (
            <p className="empty">还没有人工记录，可从自己测试开始。</p>
          )}
        </section>
      )}
      {mode !== "manual" && automation}
    </section>
  );
}
