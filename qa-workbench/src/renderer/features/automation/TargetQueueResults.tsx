import type {
  AutomationTask,
  TaskDetail,
  TargetQueue,
} from "@qa/automation-contracts";
import { displayValue } from "../structured/contract";

type Row = Record<string, unknown>;
function rows(target: Row | undefined, key: string): Row[] {
  const data = target?.[key];
  return Array.isArray(data)
    ? data.filter(
        (row): row is Row =>
          !!row && typeof row === "object" && !Array.isArray(row),
      )
    : [];
}
export function TargetQueueResults({
  task,
  queue,
  actions,
  busy,
  invoke,
}: {
  task: AutomationTask;
  queue: TargetQueue;
  actions: NonNullable<TaskDetail["actions"]>;
  busy: boolean;
  invoke: (action: NonNullable<TaskDetail["actions"]>[number]) => void;
}) {
  const wanted = rows(task.requestedTarget, queue.itemsKey);
  const actual = new Map(
    rows(task.actualTarget, queue.itemsKey).map((row) => [
      String(row[queue.itemIdKey]),
      row,
    ]),
  );
  const buttons = (id?: string) =>
    actions
      .filter((a) => a.targetId === id)
      .map((a) => (
        <button key={a.id} disabled={busy} onClick={() => invoke(a)}>
          {a.title}
        </button>
      ));
  return (
    <section>
      <h2>队列状态</h2>
      {wanted.map((source, index) => {
        const id = String(source[queue.itemIdKey]),
          item = actual.get(id);
        const fields =
          queue.resultFields ??
          Object.keys(item ?? {})
            .filter((k) => k !== queue.itemIdKey)
            .map((key) => ({ key, title: key, labels: undefined }));
        return (
          <section
            key={id}
            aria-label={"第 " + (index + 1) + " 项"}
            className="queue-result"
          >
            <h3>第 {index + 1} 项</h3>
            {item ? (
              <dl className="parameter-read-object">
                {fields
                  .filter((f) => item[f.key] !== undefined)
                  .map((f) => (
                    <div key={f.key}>
                      <dt>{f.title}</dt>
                      <dd>
                        {f.labels?.[String(item[f.key])] ??
                          (typeof item[f.key] === "boolean"
                            ? item[f.key]
                              ? "是"
                              : "否"
                            : displayValue(item[f.key]))}
                      </dd>
                    </div>
                  ))}
              </dl>
            ) : (
              <p>等待执行器回报</p>
            )}
            <details>
              <summary>本项原始选择</summary>
              <pre>{JSON.stringify(source, null, 2)}</pre>
            </details>
            <div className="toolbar">{buttons(id)}</div>
          </section>
        );
      })}
      <div className="toolbar">{buttons()}</div>
    </section>
  );
}
