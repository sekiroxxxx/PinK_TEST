import { useEffect, useRef, useState } from "react";
import { isBuildStudio } from "./buildStudioModel";
import { ExecutionResults } from "./ExecutionResults";
import { AutomaticBuildResults } from "./AutomaticBuildResults";
import {
  creatorVersionProgress,
  automaticVersionStatus,
} from "./automaticBuildProgress";
import {
  automaticRetryVersion,
  type AutomaticBuildRetry,
} from "./automaticBuildDraft";
import { CollectionSnapshot } from "./CollectionSnapshot";
import { TargetQueueResults } from "./TargetQueueResults";
import { CreatorTaskTargets } from "./CreatorSessionPanel";
import {
  BuildTaskVersions,
  BuildVersionFacts,
  buildTaskVersions,
  versionTaskStatus,
  versionTitle,
  versionValue,
} from "./BuildVersionTargets";
import {
  BuildProgressHeader,
  BuildProgressPanel,
  buildTaskProgress,
} from "./BuildProgress";
import type {
  TaskRef,
  TaskDetail,
  AutomationRecord,
  AutomationTask,
} from "@qa/automation-contracts";
import { Dialog } from "../../components/Dialog";
import { download } from "../../browserBridge";
import "./automation.css";
import "./creatorWorkspace.css";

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
  initialVersionId = "",
  back,
  follow,
  studioNavigate,
  retryAutomatic,
  visible = true,
}: {
  reference: TaskRef;
  initialVersionId?: string;
  visible?: boolean;
  studioNavigate?: (
    page: "work" | "library" | "history",
    chainId: string,
  ) => void;
  retryAutomatic?: (row: AutomaticBuildRetry) => void;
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
  const [selectedResult, setSelectedResult] = useState("");
  const [selectedVersionId, setSelectedVersionId] = useState(initialVersionId);
  const lastRead = useRef<number>(undefined);
  useEffect(() => {
    if (!visible) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    let archiveChecks = 0;
    async function read() {
      try {
        const value = await window.qa.taskDetail(reference);
        if (!live) return;
        lastRead.current = Date.now();
        setDetail(value);
        setError("");
        const task = value.task;
        if (["preparing", "running", "stopping"].includes(task.lifecycle)) {
          timer = setTimeout(read, 800);
        } else if (
          !value.record &&
          task.pluginId === "creator-build" &&
          task.chainId === "build" &&
          (task.requestedTarget.buildMode === "automatic"
            ? task.lifecycle === "finished" || task.lifecycle === "unknown"
            : task.lifecycle === "finished" && !task.finishedAt) &&
          archiveChecks < 6
        ) {
          archiveChecks++;
          timer = setTimeout(read, 800);
        }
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
  }, [reference.pluginId, reference.taskId, refresh, visible]);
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
  function invoke(action: NonNullable<TaskDetail["actions"]>[number]) {
    void perform(() =>
      window.qa.taskAction(reference, {
        requestId: crypto.randomUUID(),
        actionId: action.id,
        targetId: action.targetId,
      }),
    );
  }
  const task = detail?.task;
  const creatorBuild =
    task?.pluginId === "creator-build" && task.chainId === "build";
  const automatic = task?.requestedTarget.buildMode === "automatic";
  const creatorQueue =
    task?.pluginId === "creator-build" &&
    task.chainId === "connect" &&
    task.targetQueue;
  const build =
    task && (task.caseTargets || isBuildStudio(task.pluginId, task.chainId));
  const versions = task ? buildTaskVersions(task) : [];
  const attentionVersion = creatorBuild
    ? versions.find((row) =>
        ["opening", "connecting", "preparing", "running", "unknown"].includes(
          versionValue(row.actual?.status ?? row.actual?.state),
        ),
      )
    : undefined;
  const version =
    versions.find((row) => row.id === selectedVersionId) ??
    attentionVersion ??
    versions[0];
  const retry =
    automatic && task && version && retryAutomatic
      ? automaticRetryVersion(task, version)
      : undefined;
  const progress =
    creatorBuild && detail && version
      ? creatorVersionProgress(detail, version, error)
      : detail && creatorBuild && !task.caseTargets
        ? buildTaskProgress(detail, error, lastRead.current)
        : undefined;
  const groupList = (task?.groups ?? []).filter(
    (group) => !version || group.targetItemId === version.id,
  );
  const plannedGroups = detail?.record?.request.collection.groups ?? [];
  const frozen = plannedGroups.filter(
    (group) => !version || group.targetItemId === version.id,
  );
  const items = (task?.items ?? []).filter((item) => {
    if (!version) return true;
    const original = plannedGroups.find(
      (group) => group.groupId === item.groupId,
    );
    return (
      item.targetItemId === version.id &&
      (!original || original.targetItemId === version.id)
    );
  });
  const collected = detail?.record?.request.collection;
  const paths = new Set(
    [...groupList, ...items]
      .flatMap(
        (entry) => entry.evidence?.map((evidence) => evidence.path) ?? [],
      )
      .filter(Boolean),
  );
  const artifacts = detail?.record?.artifacts.filter(
    (artifact) => !version || paths.has(artifact.path),
  );
  const hold = task?.actualTarget?.dispatchHold;
  const holdReason =
    hold &&
    typeof hold === "object" &&
    "reason" in hold &&
    typeof hold.reason === "string"
      ? hold.reason
      : automatic && task?.lifecycle === "unknown"
        ? versionValue(
            versions.find((row) => row.actual?.status === "unknown")?.actual
              ?.reason,
          ) ||
          task.errors.at(-1) ||
          task.phase.label
        : "";
  const automaticDiagnostics = automatic
    ? (task?.errors ?? []).filter((reason) => reason !== holdReason)
    : [];
  const grouped = !!(groupList.length || frozen.length);
  const rows =
    task && build && !automatic
      ? [
          ...[
            ...frozen,
            ...groupList.filter(
              (g) => !frozen.some((f) => f.groupId === g.groupId),
            ),
          ].map((g) => {
            const result = groupList.find((t) => t.groupId === g.groupId);
            return {
              key: "group:" + g.groupId,
              title: g.title || g.groupId,
              status: result?.status ?? ("unknown" as const),
            };
          }),
          ...items
            .filter(
              (i) =>
                !grouped ||
                !i.groupId ||
                ![...groupList, ...frozen].some((g) => g.groupId === i.groupId),
            )
            .map((i) => ({
              key: "item:" + i.id,
              title: i.title,
              status: i.status,
            })),
        ]
      : [];
  const selected =
    rows.find((r) => r.key === selectedResult) ??
    rows.find((r) => ["failed", "blocked", "unknown"].includes(r.status)) ??
    rows.find((r) => r.status === "running") ??
    rows[0];
  const stopControl = task &&
    ["preparing", "running", "stopping"].includes(task.lifecycle) && (
      <button
        disabled={
          busy || task.lifecycle === "stopping" || (!!progress && !!error)
        }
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
    );
  const versionQueue = detail && version && (
    <BuildTaskVersions
      detail={detail}
      rows={versions}
      selected={version.id}
      choose={(id) => {
        setSelectedVersionId(id);
        setSelectedResult("");
      }}
      busy={busy || !!error}
      invoke={invoke}
      summarize={
        automatic
          ? (row) => ({
              project: versionValue(
                row.actual?.projectPath ?? row.target.projectPath,
              ),
              status: automaticVersionStatus(row, task),
            })
          : undefined
      }
      showReportedActions={automatic}
    />
  );
  return (
    <section
      className={
        "automation-record" +
        (build ? " studio-task" : "") +
        (creatorBuild ? " creator-task" : "")
      }
      data-page="automation-run"
      data-stage-progress={!!progress}
      data-version-monitor={creatorBuild && automatic ? "left" : undefined}
    >
      {build && (
        <aside className="studio-task-navigation">
          <small>自动化构建</small>
          <strong>{detail?.record?.plugin.name || task.pluginId}</strong>
          {!creatorBuild && (
            <nav className="studio-navigation">
              {studioNavigate &&
                (["work", "library", "history"] as const).map((v, i) => (
                  <button
                    key={v}
                    aria-current={v === "history" ? "page" : undefined}
                    onClick={() => studioNavigate(v, task.chainId)}
                  >
                    {["本轮构建", "用例与草稿", "运行记录"][i]}
                  </button>
                ))}
            </nav>
          )}
          <button onClick={back}>← 返回</button>
          {creatorBuild && versionQueue}
          {creatorBuild && automatic && stopControl}
        </aside>
      )}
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
          {versions.length > 0 ? (
            <small>本轮 {versions.length} 个版本</small>
          ) : (
            build &&
            task && (
              <small>
                本轮目标 ·{" "}
                {[
                  task.requestedTarget.launchMode === "dashboard"
                    ? "Dashboard"
                    : task.requestedTarget.launchMode === "direct"
                      ? "Creator 直启"
                      : undefined,
                  task.requestedTarget.version,
                  task.requestedTarget.projectPath,
                ]
                  .filter((v) => typeof v === "string" && v)
                  .join(" · ")}
              </small>
            )
          )}
        </div>
        <div className="toolbar">
          {!build && stopControl}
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
          {creatorQueue && task && !detail?.record && (
            <button
              onClick={() =>
                download("creator-queue-status.json", {
                  kind: "qa-queue-status-report",
                  schemaVersion: 1,
                  exportedAt: new Date().toISOString(),
                  task,
                })
              }
            >
              导出队列状态报告
            </button>
          )}
        </div>
      </div>
      {progress && <BuildProgressHeader progress={progress} />}
      {(actionError || error) && (
        <p role="alert" className="error-text">
          {actionError || error}
        </p>
      )}
      {task && (
        <div className={build ? "studio-result-layout" : undefined}>
          <div>
            {automatic && holdReason && (
              <p role="status" className="operation-problem">
                后续派发已暂停 · {holdReason}
              </p>
            )}
            {automatic && !holdReason && (
              <p className={"task-verdict " + task.outcome} role="status">
                本轮 · {task.phase.label}
                {task.lifecycle === "finished" &&
                  " · " + statusLabels[task.outcome]}
              </p>
            )}
            {creatorBuild && version && !automatic && (
              <p className={"task-verdict " + task.outcome} role="status">
                本轮 · {task.phase.label} · 已完成 {task.counts.completed} /{" "}
                {task.counts.total ?? "待确认"}
              </p>
            )}
            {progress ? (
              <BuildProgressPanel progress={progress} />
            ) : (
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
              </>
            )}
            {!automatic && !!holdReason && (
              <p role="status" className="operation-problem">
                后续派发已暂停 · {holdReason}
              </p>
            )}
            {version && !automatic && (
              <section
                className="review-group build-version-review"
                aria-label="当前查看的版本"
              >
                <h2>{versionTitle(version.target)}</h2>
                <p role="status">
                  {versionTaskStatus(version, task.lifecycle)}
                </p>
                <BuildVersionFacts
                  planned={version.target}
                  actual={version.actual}
                />
              </section>
            )}
            {!automatic && task.errors.length > 0 && (
              <div role="alert" className="operation-problem">
                <strong>执行诊断</strong>
                {task.errors.map((e, i) => (
                  <p key={i}>{e}</p>
                ))}
              </div>
            )}
            {task.pluginId === "creator-build" &&
              task.chainId === "build" &&
              !task.caseTargets &&
              task.requestedTarget.launchMode === "dashboard" && (
                <section
                  className="creator-session-panel"
                  aria-label="Dashboard 启动面板"
                >
                  <h3>Dashboard 启动面板</h3>
                  <CreatorTaskTargets task={task} />
                </section>
              )}
            {task.targetQueue && (
              <TargetQueueResults
                task={task}
                queue={task.targetQueue}
                actions={detail.actions ?? []}
                busy={busy}
                invoke={invoke}
              />
            )}
            {automatic && version ? (
              <AutomaticBuildResults
                detail={detail}
                version={version}
                openArtifact={openArtifact}
                busy={busy}
                holdReason={holdReason}
                retry={
                  retry && retryAutomatic
                    ? () => void perform(async () => retryAutomatic(retry))
                    : undefined
                }
                retryDisabled={busy || !!error}
              />
            ) : (
              <ExecutionResults
                focusKey={selected?.key}
                targetItemId={version?.id}
                detail={detail}
                follow={follow}
                openArtifact={openArtifact}
                busy={busy}
              />
            )}
            {automatic &&
              detail.actions?.some((action) => action.targetId == null) && (
                <div className="toolbar automatic-result-actions">
                  {detail.actions
                    .filter((action) => action.targetId == null)
                    .map((action) => (
                      <button
                        disabled={busy || !!error}
                        key={action.id}
                        onClick={() => invoke(action)}
                      >
                        {action.title}
                      </button>
                    ))}
                </div>
              )}
            {automaticDiagnostics.length > 0 && (
              <details>
                <summary>本轮诊断（{automaticDiagnostics.length} 项）</summary>
                {automaticDiagnostics.map((reason, index) => (
                  <p key={index}>{reason}</p>
                ))}
              </details>
            )}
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
            {!automatic && detail.record && collected && (
              <details>
                <summary>
                  {version ? "此版本的组合与取值快照" : "本轮集合与取值快照"}
                </summary>
                <p>{collected.title}</p>
                <CollectionSnapshot
                  collection={
                    version ? { ...collected, groups: frozen } : collected
                  }
                  definitions={
                    version
                      ? (detail.record.request.targetDefinitions?.find(
                          (bucket) => bucket.targetItemId === version.id,
                        )?.definitions ?? [])
                      : detail.record.cases
                  }
                />
              </details>
            )}
            {!automatic && !!artifacts?.length && (
              <section>
                <h2>原始报告与文件</h2>
                {artifacts.map((a) => (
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
          </div>
          {build && !(creatorBuild && automatic) && (
            <aside className="studio-run-monitor">
              {!creatorBuild && versionQueue}
              {!automatic && (
                <>
                  <h2>{version ? "此版本执行项" : "本轮执行项"}</h2>
                  <div>
                    {rows.map((r, i) => (
                      <button
                        key={r.key}
                        aria-pressed={selected?.key === r.key}
                        onClick={() => setSelectedResult(r.key)}
                      >
                        <strong>
                          {i + 1}. {r.title}
                        </strong>
                        <small>{statusLabels[r.status]}</small>
                      </button>
                    ))}
                  </div>
                </>
              )}
              {stopControl}
            </aside>
          )}
        </div>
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
