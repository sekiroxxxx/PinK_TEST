import type {
  AutomationTask,
  TaskDetail,
  TargetQueue,
} from "@qa/automation-contracts";
import { displayValue } from "../structured/contract";

type Row = Record<string, unknown>;
function object(value: unknown): Row | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Row)
    : undefined;
}

const creatorStates: Record<string, string> = {
  pending: "排队中",
  preparing: "准备接入",
  creating: "正在创建工程",
  starting: "正在启动 Creator",
  connecting: "正在连接",
  connected: "已连接",
  disconnected: "已断开连接",
  closing: "正在关闭",
  closed: "已关闭",
  "handed-off": "已交给 QA",
  "handoff-requested": "已请求交接",
  blocked: "受阻",
  skipped: "未执行",
  uncertain: "现场待确认",
  unknown: "现场待确认",
  unconfirmed: "待确认",
};
const creatorActions: Record<string, string> = {
  handoff: "交给 QA",
  close: "关闭当前 Creator",
  continue: "继续队列",
  reconnect: "重连",
  disconnect: "断开连接",
};

function CreatorQueueTimeline({ item }: { item: Row }) {
  const history = targetQueueRows(item, "history");
  if (!history.length) return null;
  return (
    <details>
      <summary>逐项时间线 · {history.length} 条</summary>
      <ol>
        {history.map((event, index) => {
          const state = String(event.state ?? "");
          const action = String(event.actionId ?? "");
          const title =
            event.label ||
            (action
              ? "QA 请求 · " + (creatorActions[action] ?? action)
              : (creatorStates[state] ?? state));
          return (
            <li key={index}>
              {typeof event.at === "string" && (
                <time dateTime={event.at}>
                  {new Date(event.at).toLocaleString()} ·{" "}
                </time>
              )}
              {displayValue(title || event.event)}
              {typeof event.phase === "string" && <> · {event.phase}</>}
              {typeof event.reason === "string" && <> · {event.reason}</>}
            </li>
          );
        })}
      </ol>
    </details>
  );
}

export function targetQueueRows(target: Row | undefined, key: string): Row[] {
  const data = target?.[key];
  return Array.isArray(data)
    ? data.filter((row): row is Row => object(row) !== undefined)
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
  const creatorQueue =
    task.pluginId === "creator-build" && task.chainId === "connect";
  const checkpoint = creatorQueue
    ? object(task.actualTarget?.queueCheckpoint)
    : undefined;
  const lastPhase = object(checkpoint?.phase);
  const historical = creatorQueue && task.lifecycle === "unknown";
  const wanted = targetQueueRows(task.requestedTarget, queue.itemsKey);
  const actual = new Map(
    targetQueueRows(task.actualTarget, queue.itemsKey).map((row) => [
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
      {historical && (
        <p role="status">以下为最后一次记录，当前窗口和队列现场待核实。</p>
      )}
      {creatorQueue && (typeof checkpoint?.at === "string" || historical) && (
        <p>
          最后记录
          {typeof checkpoint?.at === "string" && (
            <>
              {" "}
              ·{" "}
              <time dateTime={checkpoint.at}>
                {new Date(checkpoint.at).toLocaleString()}
              </time>
            </>
          )}
          {typeof lastPhase?.label === "string" && <> · {lastPhase.label}</>}
        </p>
      )}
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
            <h3>
              第 {index + 1} 项
              {creatorQueue &&
                typeof source.version === "string" &&
                " · Creator " + source.version}
            </h3>
            {item ? (
              <dl className="parameter-read-object">
                {fields
                  .filter((f) => item[f.key] !== undefined)
                  .map((f) => (
                    <div key={f.key}>
                      <dt>{f.title}</dt>
                      <dd>
                        {f.labels?.[String(item[f.key])] ??
                          (creatorQueue &&
                          ["state", "processState", "cleanupState"].includes(
                            f.key,
                          )
                            ? creatorStates[String(item[f.key])]
                            : undefined) ??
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
            {creatorQueue && item && <CreatorQueueTimeline item={item} />}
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
