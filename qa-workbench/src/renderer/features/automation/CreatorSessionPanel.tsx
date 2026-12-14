import { DashboardReadStatus } from "./BuildEnvironment";
import { useEffect, useState, useRef } from "react";
import type { ReactNode } from "react";
import type { AutomationTask, TaskDetail } from "@qa/automation-contracts";
import { sameCreatorTarget, type BuildTarget } from "./buildStudioModel";
import { targetQueueRows } from "./TargetQueueResults";
import { buildTaskVersions, BuildVersionFacts } from "./BuildVersionTargets";
import { BuildProgressPanel } from "./BuildProgress";
import { creatorVersionProgress } from "./automaticBuildProgress";

const sessionStates: Record<string, string> = {
  pending: "排队中",
  connecting: "正在接入",
  connected: "已连接",
  disconnected: "已断开连接",
  closing: "正在关闭",
  closed: "已关闭",
  "handed-off": "已交接",
  blocked: "接入受阻",
  skipped: "已跳过",
  unknown: "待确认",
};
const processStates: Record<string, string> = {
  running: "运行中",
  closed: "已关闭",
  unknown: "待确认",
};

function value(input: unknown) {
  return typeof input === "string" ? input : "";
}
function ProjectPath({ label, path }: { label: string; path: string }) {
  return (
    <details className="creator-project-path">
      <summary title={path}>
        {label} · {path.split(/[\\/]/).filter(Boolean).at(-1) || path}
      </summary>
      <code>{path}</code>
    </details>
  );
}
function TargetRow({
  target,
  actual,
  queued = false,
  currentLabel,
  current = false,
  next,
  controls,
}: {
  target: BuildTarget;
  actual?: BuildTarget;
  queued?: boolean;
  currentLabel?: string;
  current?: boolean;
  next?: BuildTarget;
  controls?: ReactNode;
}) {
  const state = value(actual?.state) || (queued && !actual ? "unknown" : "");
  const version = value(actual?.actualVersion) || value(actual?.creatorVersion);
  const project = value(actual?.projectPath);
  const verified = queued ? actual?.verified === true : !!version;
  const process = value(actual?.processState);
  return (
    <li aria-current={current ? "step" : undefined}>
      {currentLabel && (
        <small className="queue-current-label">{currentLabel}</small>
      )}
      <div className="creator-target-line">
        <strong>
          {target.version ? "Creator " + target.version : "版本待选"}
        </strong>
        {state && <span>{sessionStates[state] || state}</span>}
      </div>
      {value(target.projectPath) ? (
        <ProjectPath label="目标工程" path={value(target.projectPath)} />
      ) : (
        <div>目标工程 · 待选择</div>
      )}
      {verified && version ? (
        <>
          <div>实际 Creator · {version}</div>
          {project ? (
            <ProjectPath label="实际工程" path={project} />
          ) : (
            <div>实际工程 · 待执行器回报</div>
          )}
        </>
      ) : (
        <small>
          实际 Creator 和工程
          {["blocked", "skipped", "unknown"].includes(state)
            ? "未核验"
            : "待核验"}
        </small>
      )}
      {process && (
        <small>
          Creator 进程 · {processStates[process] || process}
          {typeof actual?.pid === "number" && ` · PID ${actual.pid}`}
        </small>
      )}
      {!!actual?.reason && <small>{value(actual.reason)}</small>}
      {controls}
      {next && (
        <div className="queue-next-item">
          <small>下一项</small>
          <strong>Creator {value(next.version) || "待选择"}</strong>
          {value(next.projectPath) ? (
            <ProjectPath label="目标工程" path={value(next.projectPath)} />
          ) : (
            <small>工程待选择</small>
          )}
        </div>
      )}
    </li>
  );
}

export function CreatorTaskTargets({
  task,
  controls,
  lastKnown = false,
}: {
  task: AutomationTask;
  controls?: (id: string) => ReactNode;
  lastKnown?: boolean;
}) {
  const queue = task.targetQueue;
  const historical =
    lastKnown || task.lifecycle === "finished" || task.lifecycle === "unknown";
  const requested = queue
    ? targetQueueRows(task.requestedTarget, queue.itemsKey)
    : [];
  const actualRows = queue
    ? targetQueueRows(task.actualTarget, queue.itemsKey)
    : [];
  const checkpoint = task.actualTarget?.queueCheckpoint;
  const reportedId =
    checkpoint &&
    typeof checkpoint === "object" &&
    "versionItemId" in checkpoint
      ? value(checkpoint.versionItemId)
      : "";
  const actualById = new Map(
    actualRows.map((row) => [queue && row[queue.itemIdKey], row]),
  );
  const currentIndex =
    queue && reportedId
      ? requested.findIndex((row) => row[queue.itemIdKey] === reportedId)
      : -1;
  const next =
    queue &&
    !historical &&
    task.lifecycle === "running" &&
    currentIndex >= 0 &&
    actualById.get(reportedId)?.state !== "unknown"
      ? requested
          .slice(currentIndex + 1)
          .find(
            (row) => actualById.get(row[queue.itemIdKey])?.state === "pending",
          )
      : undefined;
  return (
    <div className="creator-task-targets">
      <strong>
        {historical ? "上次执行器回报" : "执行器回报"} · {task.phase.label}
      </strong>
      {queue &&
        !historical &&
        currentIndex < 0 &&
        task.lifecycle !== "stopping" && (
          <small>
            {task.lifecycle === "preparing"
              ? "等待派发版本项"
              : "等待执行器回报当前版本项"}
          </small>
        )}
      <ol>
        {queue ? (
          requested.map((row, index) => {
            const id = value(row[queue.itemIdKey]);
            const isReported = currentIndex === index;
            return (
              <TargetRow
                key={id}
                target={row}
                queued
                controls={id && !historical ? controls?.(id) : undefined}
                current={isReported && !historical}
                currentLabel={
                  isReported
                    ? `${historical ? "上次记录的版本项" : "当前版本项"} · ${index + 1} / ${requested.length}`
                    : undefined
                }
                next={isReported ? next : undefined}
                actual={actualById.get(id)}
              />
            );
          })
        ) : (
          <TargetRow target={task.requestedTarget} actual={task.actualTarget} />
        )}
      </ol>
    </div>
  );
}

function SessionQueue({
  task,
  visible,
}: {
  task: AutomationTask;
  visible: boolean;
}) {
  const [detail, setDetail] = useState<TaskDetail>();
  const [readError, setReadError] = useState("");
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [revision, refresh] = useState(0);
  const pending = useRef(false);
  useEffect(() => {
    if (!visible) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const d = await window.qa.taskDetail({
          pluginId: task.pluginId,
          taskId: task.id,
        });
        if (!live) return;
        setDetail(d);
        setReadError("");
        if (["preparing", "running", "stopping"].includes(d.task.lifecycle))
          timer = setTimeout(read, 1200);
      } catch (e) {
        if (live) {
          setReadError(e instanceof Error ? e.message : String(e));
          timer = setTimeout(read, 2000);
        }
      }
    }
    void read();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [visible, task.pluginId, task.id, task.requestId, revision]);
  async function invoke(action?: NonNullable<TaskDetail["actions"]>[number]) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    const ref = { pluginId: task.pluginId, taskId: task.id };
    try {
      if (action)
        await window.qa.taskAction(ref, {
          requestId: crypto.randomUUID(),
          actionId: action.id,
          targetId: action.targetId,
        });
      else await window.qa.stopTask(ref);
      setDetail((last) => last && { ...last, actions: [] });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      pending.current = false;
      setBusy(false);
      refresh((n) => n + 1);
    }
  }
  const current = detail?.task ?? task;
  const active =
    !readError &&
    (current.lifecycle === "preparing" || current.lifecycle === "running");
  const commands = (id?: string) =>
    active &&
    detail?.actions
      ?.filter((a) => a.targetId === id)
      .map((a) => (
        <button
          type="button"
          key={a.id}
          disabled={busy}
          onClick={() => void invoke(a)}
        >
          {a.title}
        </button>
      ));
  return (
    <>
      <CreatorTaskTargets
        task={current}
        lastKnown={!!readError}
        controls={(id) => (
          <div className="queue-scene-controls">{commands(id)}</div>
        )}
      />
      <div className="queue-scene-controls">
        {commands()}
        {active && detail && (
          <button disabled={busy} onClick={() => void invoke()}>
            结束本轮
          </button>
        )}
      </div>
      {readError && <p role="alert">{readError}</p>}
      {error && <p role="alert">{error}</p>}
    </>
  );
}

export function DashboardSessionPanel({
  target,
  collectionId,
  targetItemId,
  preparation,
  visible,
  recent,
  tasks,
  openTask,
}: {
  target: BuildTarget;
  collectionId: string;
  targetItemId?: string;
  preparation?: BuildTarget;
  visible: boolean;
  recent?: AutomationTask;
  tasks: AutomationTask[];
  openTask: (task: AutomationTask, versionItemId?: string) => void;
}) {
  const path = value(target.dashboardPath);
  const candidates =
    recent &&
    !tasks.some((t) => t.id === recent.id && t.pluginId === recent.pluginId)
      ? [recent, ...tasks]
      : tasks;
  const versionByTask = new Map(
    candidates.flatMap((task) => {
      if (
        task.pluginId !== "creator-build" ||
        task.chainId !== "build" ||
        task.collectionId !== collectionId ||
        !targetItemId
      )
        return [];
      const version = buildTaskVersions(task).find(
        (row) => row.id === targetItemId,
      );
      return version ? [[task, version] as const] : [];
    }),
  );
  const active = candidates.filter((t) => {
    if (
      (target.launchMode === "dashboard" && !path) ||
      t.pluginId !== "creator-build" ||
      (t.requestId !== recent?.requestId &&
        !["preparing", "running", "stopping"].includes(t.lifecycle))
    )
      return false;
    if (recent && t.id === recent.id && t.requestId === recent.requestId)
      return true;
    if (t.caseTargets) return versionByTask.has(t);
    const targets = t.targetQueue
      ? targetQueueRows(t.requestedTarget, t.targetQueue.itemsKey)
      : [t.requestedTarget];
    return targets.some((row) =>
      target.launchMode === "dashboard"
        ? row.launchMode === "dashboard" && row.dashboardPath === path
        : sameCreatorTarget(row, target),
    );
  });
  const current = active.some(
    (t) =>
      versionByTask.has(t) ||
      (!t.targetQueue &&
        t.collectionId === collectionId &&
        sameCreatorTarget(t.requestedTarget, target)),
  );
  return (
    <section
      id="dashboard-session-panel"
      tabIndex={-1}
      className="creator-session-panel"
      aria-label={
        target.launchMode === "dashboard"
          ? "Dashboard 启动面板"
          : "Creator 启动面板"
      }
    >
      <div className="studio-scene-app">
        <small>当前配置</small>
        <code>
          {String(
            target.launchMode === "dashboard"
              ? target.dashboardPath
              : target.creatorPath,
          )}
        </code>
      </div>
      {target.launchMode === "dashboard" && <DashboardReadStatus path={path} />}
      {!current && preparation && (
        <>
          <h4>获取用例时的回报</h4>
          <ol>
            <TargetRow target={target} actual={preparation} />
          </ol>
        </>
      )}
      {active.map((t) => {
        const version = versionByTask.get(t);
        return (
          <section key={t.id}>
            <button
              className="text-button"
              onClick={() => openTask(t, version?.id)}
            >
              {t.targetQueue ? "接入队列" : "构建任务"} · {t.title} →
            </button>
            {version ? (
              <>
                <BuildVersionFacts
                  planned={version.target}
                  actual={version.actual}
                />
                <BuildProgressPanel
                  progress={creatorVersionProgress({ task: t }, version, "")}
                />
              </>
            ) : t.targetQueue ? (
              <SessionQueue task={t} visible={visible} />
            ) : (
              <CreatorTaskTargets task={t} />
            )}
          </section>
        );
      })}
    </section>
  );
}
