import type { AutomationTask, TaskRef } from "@qa/automation-contracts";
export function TaskContinuation({
  tasks,
  open,
}: {
  tasks: AutomationTask[];
  open: (ref: TaskRef) => void;
}) {
  const active = tasks.filter((t) => t.lifecycle !== "finished");
  if (!active.length) return null;
  return (
    <section className="continue-tests">
      <h2>自动化任务</h2>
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
