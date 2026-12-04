import type { TaskRef } from "@qa/automation-contracts";
import { useTasks } from "./useTasks";
export function TaskContinuation({ open }: { open: (ref: TaskRef) => void }) {
  const { tasks, errors } = useTasks();
  const active = tasks.filter((t) => t.lifecycle !== "finished");
  if (!active.length && !errors.length) return null;
  return (
    <section className="continue-tests">
      <h2>自动化任务</h2>
      {errors.map((e, i) => (
        <p className="error-text" role="alert" key={i}>
          {e}
        </p>
      ))}
      {active.map((t) => (
        <button
          className="run-row"
          key={t.pluginId + ":" + t.id}
          onClick={() => open({ pluginId: t.pluginId, taskId: t.id })}
        >
          <strong>{t.title}</strong>
          <span>
            {t.pluginId} ·{" "}
            {t.lifecycle === "unknown" ? "当前状态待确认" : t.phase.label}
          </span>
          <span>查看任务 →</span>
        </button>
      ))}
    </section>
  );
}
