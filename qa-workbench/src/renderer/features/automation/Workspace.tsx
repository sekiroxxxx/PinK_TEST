import { useEffect, useState } from "react";
import {
  recordSchema,
  type PluginDescriptor,
  type TaskRef,
  type AutomationRecord,
  type AutomationTask,
} from "@qa/automation-contracts";
import type { SavedCollection } from "../../../domain/automation/collections";
import type { AutomationLocation } from "../navigation";
import { chooseFile } from "../../browserBridge";
import { readDraft, useDraftRevision } from "../../components/useDraft";
import { draftFailure } from "../../draftStore";
import { statusLabels, taskKey, message } from "./presentation";
import { TaskView } from "./TaskView";
import { CollectionEditor } from "./CollectionEditor";
import { CollectionLibrary } from "./CollectionLibrary";
import { collectionDraftKey } from "./collectionDrafts";
import { TargetQueuePanel } from "./TargetQueuePanel";
import { useTasks } from "./useTasks";
import "./automation.css";

export function AutomationWorkspace({
  back,
  openTask,
  follow,
  reference,
  recordsOnly = false,
  saved,
  save,
  location,
  navigate,
}: {
  back: () => void;
  openTask: (ref: TaskRef) => void;
  follow: (
    record: AutomationRecord,
    item: AutomationTask["items"][number],
  ) => void;
  reference?: TaskRef;
  recordsOnly?: boolean;
  saved: SavedCollection[];
  save: (values: SavedCollection[]) => Promise<boolean>;
  location?: AutomationLocation;
  navigate?: (next: AutomationLocation) => void;
}) {
  const [plugins, setPlugins] = useState<PluginDescriptor[]>([]);
  const [catalogErrors, setCatalogErrors] = useState<string[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const { tasks, errors } = useTasks();
  useDraftRevision();
  useEffect(() => {
    let live = true;
    void window.qa
      .plugins()
      .then(
        (c) => {
          if (live) {
            setPlugins(c.plugins);
            setCatalogErrors(c.errors);
          }
        },
        (e) => {
          if (live) setError(message(e));
        },
      )
      .finally(() => {
        if (live) setLoaded(true);
      });
    return () => {
      live = false;
    };
  }, []);
  if (reference)
    return (
      <TaskView
        key={reference.pluginId + ":" + reference.taskId}
        reference={reference}
        back={back}
        follow={follow}
      />
    );
  const current: AutomationLocation = recordsOnly
    ? { view: "history" }
    : (location ?? { view: "new" });
  const plugin =
    current.view === "new"
      ? undefined
      : plugins.find((p) => p.id === current.pluginId);
  const chain =
    current.view === "new"
      ? undefined
      : plugin?.chains.find((c) => c.id === current.chainId);
  const scope =
    current.view === "new"
      ? {}
      : { pluginId: current.pluginId, chainId: current.chainId };
  const failure =
    current.view === "editor" &&
    draftFailure(
      chain?.targetQueue
        ? "target-queue:" + current.pluginId + ":" + current.chainId
        : collectionDraftKey({
            pluginId: current.pluginId,
            chainId: current.chainId,
            id: current.collectionId,
          }),
    );
  function go(next: AutomationLocation) {
    if (failure) {
      setError("当前草稿保存失败，请在原处重试或丢弃后再切换。");
      return;
    }
    setError("");
    navigate?.(next);
  }
  function openEditor(
    pluginId: string,
    chainId: string,
    collectionId: string = crypto.randomUUID(),
  ) {
    go({ view: "editor", pluginId, chainId, collectionId });
  }
  const connectionChain =
    plugin?.id === "creator-build" && chain?.id === "build"
      ? plugin.chains.find((c) => c.id === "connect" && c.targetQueue)
      : undefined;
  const visibleTasks = tasks.filter(
    (t) =>
      current.view === "history" &&
      (!current.pluginId || t.pluginId === current.pluginId) &&
      (!current.chainId || t.chainId === current.chainId) &&
      (!current.collectionId || t.collectionId === current.collectionId),
  );
  async function importRecord() {
    try {
      const file = await chooseFile();
      if (!file) return;
      const record = recordSchema.parse(JSON.parse(await file.text()));
      await window.qa.importRecord(record);
      openTask({ pluginId: record.task.pluginId, taskId: record.task.id });
    } catch (e) {
      setError(message(e));
    }
  }
  return (
    <section className="automation-workspace" data-page="automation-entry">
      {!recordsOnly && (
        <button
          className="text-button"
          onClick={() => {
            if (!failure) back();
            else setError("请先重试保存或丢弃草稿。");
          }}
        >
          ← 返回工作台
        </button>
      )}
      <div className="page-heading">
        <h1>{recordsOnly ? "自动化记录" : "自动化测试"}</h1>
      </div>
      {!recordsOnly && (
        <nav className="automation-nav" aria-label="自动化导航">
          {(["new", "resume", "history"] as const).map((view) => (
            <button
              key={view}
              aria-current={current.view === view ? "page" : undefined}
              onClick={() => go(view === "new" ? { view } : { view, ...scope })}
            >
              {
                { new: "新建测试", resume: "继续编辑", history: "运行历史" }[
                  view
                ]
              }
            </button>
          ))}
        </nav>
      )}
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
      {[...new Set([...catalogErrors, ...errors])].map((e) => (
        <p role="status" className="notice" key={e}>
          {e}
        </p>
      ))}
      {current.view === "new" && (
        <section className="automation-chains" aria-label="选择业务链路">
          {plugins.flatMap((p) =>
            p.chains.map((c) => (
              <button
                className="automation-chain"
                key={p.id + ":" + c.id}
                data-chain={p.id + ":" + c.id}
                onClick={() => openEditor(p.id, c.id)}
              >
                <small>{p.name}</small>
                <strong>
                  {p.id === "creator-build" && c.id === "connect"
                    ? "仅接入与交接"
                    : c.title}
                </strong>
                <span>{c.description}</span>
              </button>
            )),
          )}
          {loaded && !plugins.length && (
            <p>
              尚未接入执行器。可在设置中选择插件目录，或进入运行历史回看归档。
            </p>
          )}
        </section>
      )}
      {(current.view === "resume" || current.view === "history") &&
        current.pluginId && (
          <div className="toolbar">
            <strong>
              {plugin?.name ?? current.pluginId} ·{" "}
              {chain?.title ?? current.chainId}
            </strong>
            {current.collectionId && <span>当前集合的记录</span>}
            <button
              className="text-button"
              onClick={() => go({ view: current.view })}
            >
              查看全部链路
            </button>
          </div>
        )}
      {current.view === "resume" && (
        <>
          <CollectionLibrary
            saved={saved}
            save={save}
            plugins={plugins}
            scope={scope}
            open={openEditor}
            history={(c) =>
              go({
                view: "history",
                pluginId: c.pluginId,
                chainId: c.chainId,
                collectionId: c.id,
              })
            }
          />
          {plugins
            .filter((p) => !scope.pluginId || p.id === scope.pluginId)
            .flatMap((p) =>
              p.chains
                .filter(
                  (c) =>
                    c.targetQueue && (!scope.chainId || scope.chainId === c.id),
                )
                .map((c) => {
                  const key = "target-queue:" + p.id + ":" + c.id;
                  const draft = readDraft(key) as { title?: string } | null;
                  if (!draft) return null;
                  return (
                    <button
                      className="run-row"
                      key={key}
                      onClick={() => openEditor(p.id, c.id)}
                    >
                      <strong>{draft.title || c.title}</strong>
                      <span>{p.name} · 继续准备队列</span>
                    </button>
                  );
                }),
            )}
        </>
      )}
      {current.view === "editor" &&
        plugin &&
        chain &&
        (chain.targetQueue ? (
          <TargetQueuePanel
            key={plugin.id + ":" + chain.id}
            pluginId={plugin.id}
            chain={chain}
            queue={chain.targetQueue}
            openTask={openTask}
          />
        ) : (
          <CollectionEditor
            key={plugin.id + ":" + chain.id + ":" + current.collectionId}
            plugin={plugin}
            chain={chain}
            onlyConnect={
              connectionChain
                ? () => openEditor(plugin.id, connectionChain.id)
                : undefined
            }
            collectionId={current.collectionId}
            saved={saved}
            save={save}
            openTask={openTask}
            openCollection={(id) => openEditor(plugin.id, chain.id, id)}
            switchCollection={() => go({ view: "resume", ...scope })}
            history={() =>
              go({
                view: "history",
                ...scope,
                collectionId: current.collectionId,
              })
            }
          />
        ))}
      {current.view === "editor" && loaded && !chain && (
        <p role="status">
          当前链路不可用，可在「继续编辑」查看已保存的集合快照。
        </p>
      )}
      {current.view === "history" && (
        <section>
          <div className="section-heading">
            <h2>任务与运行记录</h2>
            <button onClick={() => void importRecord()}>导入本轮记录</button>
          </div>
          {visibleTasks.map((t) => (
            <button
              className="run-row"
              key={taskKey(t)}
              onClick={() => openTask({ pluginId: t.pluginId, taskId: t.id })}
            >
              <strong>{t.title}</strong>
              <span>
                {t.pluginId} · {t.phase.label} · {statusLabels[t.outcome]}
              </span>
              <small>{new Date(t.startedAt).toLocaleString()}</small>
            </button>
          ))}
          {!visibleTasks.length && <p>当前范围还没有自动化任务。</p>}
        </section>
      )}
    </section>
  );
}
