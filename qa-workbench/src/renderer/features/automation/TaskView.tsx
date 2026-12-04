import { useEffect, useRef, useState } from "react";
import { ExecutionResults } from "./ExecutionResults";
import { CollectionSnapshot } from "./CollectionSnapshot";
import { TargetQueueResults } from "./TargetQueueResults";
import type {
  TaskRef,
  TaskDetail,
  AutomationRecord,
  AutomationTask,
} from "@qa/automation-contracts";
import { Dialog } from "../../components/Dialog";
import { download } from "../../browserBridge";
import "./automation.css";

import { statusLabels, message } from "./presentation";
export function OriginalReport({
  html,
  title,
  close,
}: {
  html: string;
  title: string;
  close: () => void;
}) {
  const document = new DOMParser().parseFromString(html, "text/html");
  document
    .querySelectorAll("script,base,form,meta[http-equiv='refresh']")
    .forEach((e) => e.remove());
  document.querySelectorAll("a").forEach((e) => e.removeAttribute("href"));
  return (
    <Dialog title={title} onClose={close} wide>
      <iframe
        title="原始报告"
        className="original-report"
        sandbox=""
        srcDoc={document.documentElement.outerHTML}
      />
    </Dialog>
  );
}
export function TaskView({
  reference,
  back,
  follow,
}: {
  reference: TaskRef;
  back: () => void;
  follow: (
    record: AutomationRecord,
    item: AutomationTask["items"][number],
  ) => void;
}) {
  const [detail, setDetail] = useState<TaskDetail>();
  const [error, setError] = useState("");
  const [report, setReport] = useState<{ title: string; html: string }>();
  const [textArtifact, setTextArtifact] = useState<{
    title: string;
    text: string;
  }>();
  const [busy, setBusy] = useState(false);
  const commandPending = useRef(false);
  const [actionError, setActionError] = useState("");
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const value = await window.qa.taskDetail(reference);
        if (!live) return;
        setDetail(value);
        setError("");
        if (["preparing", "running", "stopping"].includes(value.task.lifecycle))
          timer = setTimeout(read, 800);
      } catch (e) {
        if (live) {
          setError(message(e));
          timer = setTimeout(read, 2000);
        }
      }
    }
    void read();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [reference.pluginId, reference.taskId, refresh]);
  async function perform(action: () => Promise<void>) {
    if (commandPending.current) return;
    commandPending.current = true;
    setBusy(true);
    setActionError("");
    try {
      await action();
    } catch (e) {
      setActionError(message(e));
    } finally {
      commandPending.current = false;
      setBusy(false);
      setRefresh((v) => v + 1);
    }
  }
  function openArtifact(artifact: AutomationRecord["artifacts"][number]) {
    void perform(async () => {
      const content = await window.qa.readArtifact(reference, artifact.id);
      if (artifact.kind === "report")
        setReport({ title: artifact.title, html: content });
      else setTextArtifact({ title: artifact.title, text: content });
    });
  }
  const task = detail?.task;
  return (
    <section className="automation-record" data-page="automation-run">
      <button className="text-button" onClick={back}>
        ← 返回
      </button>
      <div className="page-heading">
        <div>
          <p>
            {detail?.record?.plugin.name || task?.pluginId}{" "}
            {task?.pluginVersion}
          </p>
          <h1>{task?.title || "正在读取任务…"}</h1>
        </div>
        <div className="toolbar">
          {task &&
            ["preparing", "running", "stopping"].includes(task.lifecycle) && (
              <button
                disabled={busy || task.lifecycle === "stopping"}
                onClick={() =>
                  void perform(async () => {
                    await window.qa.stopTask(reference);
                  })
                }
              >
                {task.lifecycle === "stopping"
                  ? "等待收尾…"
                  : task.targetQueue
                    ? "结束本轮"
                    : "停止后续执行"}
              </button>
            )}
          <button
            disabled={busy}
            onClick={() =>
              void perform(() => window.qa.openTaskDirectory(reference))
            }
          >
            打开本轮目录
          </button>
          {detail?.record && (
            <button
              onClick={() => download("automation-record.json", detail.record)}
            >
              导出本轮记录
            </button>
          )}
        </div>
      </div>
      {(actionError || error) && (
        <p role="alert" className="error-text">
          {actionError || error}
        </p>
      )}
      {task && (
        <>
          <p role="status" className={"task-verdict " + task.outcome}>
            {task.phase.label} · {statusLabels[task.outcome]} · 已完成{" "}
            {task.counts.completed} / {task.counts.total ?? "待确认"}
          </p>
          {task.counts.total === null ? (
            <progress aria-label="等待范围确认" />
          ) : (
            <progress
              max={Math.max(1, task.counts.total)}
              value={task.counts.completed}
              aria-label="任务进度"
            />
          )}
          {task.errors.length > 0 && (
            <div role="alert" className="operation-problem">
              <strong>执行诊断</strong>
              {task.errors.map((e, i) => (
                <p key={i}>{e}</p>
              ))}
            </div>
          )}
          {task.targetQueue && (
            <TargetQueueResults
              task={task}
              queue={task.targetQueue}
              actions={detail.actions ?? []}
              busy={busy}
              invoke={(a) =>
                void perform(() =>
                  window.qa.taskAction(reference, {
                    requestId: crypto.randomUUID(),
                    actionId: a.id,
                    targetId: a.targetId,
                  }),
                )
              }
            />
          )}
          <ExecutionResults
            detail={detail}
            follow={follow}
            openArtifact={openArtifact}
            busy={busy}
          />
          <details>
            <summary>原始选择与实际目标</summary>
            <h3>QA 选择</h3>
            <pre>{JSON.stringify(task.requestedTarget, null, 2)}</pre>
            <h3>执行器确认</h3>
            <pre>
              {task.actualTarget
                ? JSON.stringify(task.actualTarget, null, 2)
                : "尚未确认实际目标"}
            </pre>
          </details>
          {detail.record && (
            <details>
              <summary>本轮集合与取值快照</summary>
              <p>{detail.record.request.collection.title}</p>
              <CollectionSnapshot
                collection={detail.record.request.collection}
                definitions={detail.record.cases}
              />
            </details>
          )}
          {detail.record && (
            <section>
              <h2>原始报告与文件</h2>
              {detail.record.artifacts.map((a) => (
                <div key={a.id}>
                  <span>{a.title}</span>
                  {a.error ? (
                    <p className="error-text">{a.error}</p>
                  ) : (
                    <button disabled={busy} onClick={() => openArtifact(a)}>
                      查看
                    </button>
                  )}
                </div>
              ))}
            </section>
          )}
          <details>
            <summary>执行日志</summary>
            <pre className="raw-result">{detail.logs || "尚无日志"}</pre>
          </details>
        </>
      )}
      {report && (
        <OriginalReport {...report} close={() => setReport(undefined)} />
      )}
      {textArtifact && (
        <Dialog
          title={textArtifact.title}
          onClose={() => setTextArtifact(undefined)}
          wide
        >
          <pre className="raw-result">{textArtifact.text}</pre>
        </Dialog>
      )}
    </section>
  );
}
