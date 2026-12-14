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
import {
  readDraft,
  replaceStoredDraft,
  useDraftRevision,
} from "../../components/useDraft";
import { Dialog } from "../../components/Dialog";
import { lastChain } from "../workspace/navigationMemory";
import { ChainPicker } from "./ChainPicker";
import { BuildStudio } from "./BuildStudio";
import {
  creatorRoundBeforeRetry,
  dashboardBuildDraft,
  readBuildRound,
} from "./automaticBuildDraft";
import {
  buildDraftSchema,
  buildRoundStorageKey,
  creatorRetryPrefix,
  freshMaterialTarget,
  isBuildStudio,
  isCreatorBuild,
  loadBuildSelection,
  newTestChains,
  roundKey,
} from "./buildStudioModel";
import { draftFailure } from "../../draftStore";
import { statusLabels, taskKey, message } from "./presentation";
import { TaskContinuation } from "./TaskContinuation";
import { TaskView } from "./TaskView";
import { CollectionEditor } from "./CollectionEditor";
import { CollectionLibrary } from "./CollectionLibrary";
import { SavedRunPreparation } from "./SavedRunPreparation";
import { collectionDraftKey } from "./collectionDrafts";
import { TargetQueuePanel } from "./TargetQueuePanel";
import { useTasks } from "./useTasks";
import "./automation.css";

export function AutomationWorkspace({
  back,
  openTask,
  follow,
  reference,
  initialVersionId,
  recordsOnly = false,
  visible = true,
  saved,
  save,
  location,
  navigate,
}: {
  back: () => void;
  openTask: (ref: TaskRef, versionItemId?: string) => void;
  follow: (
    record: AutomationRecord,
    item: AutomationTask["items"][number],
  ) => void;
  reference?: TaskRef;
  initialVersionId?: string;
  recordsOnly?: boolean;
  visible?: boolean;
  saved: SavedCollection[];
  save: (values: SavedCollection[]) => Promise<boolean>;
  location?: AutomationLocation;
  navigate?: (next: AutomationLocation) => void;
}) {
  const [plugins, setPlugins] = useState<PluginDescriptor[]>([]);
  const [catalogErrors, setCatalogErrors] = useState<string[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [preparing, setPreparing] = useState<SavedCollection>();
  const [loadChoice, setLoadChoice] = useState<SavedCollection>();

  const { tasks, errors, loading: tasksLoading } = useTasks(visible);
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
  useEffect(() => {
    if (
      !visible ||
      !loaded ||
      recordsOnly ||
      reference ||
      (location && location.view !== "new")
    )
      return;
    const available = plugins.flatMap((p) =>
      newTestChains(p).map((c) => ({ p, c })),
    );
    const first =
      available.find(
        ({ p, c }) => p.id === "creator-build" && c.id === "build",
      ) ?? available[0];
    if (first && (!isCreatorBuild(first.p.id, first.c.id) || !tasksLoading))
      enterChain(first.p.id, first.c.id);
  }, [
    visible,
    loaded,
    plugins,
    recordsOnly,
    reference,
    location,
    tasksLoading,
  ]);
  const retryChain = plugins
    .find(
      (plugin) =>
        plugin.id === reference?.pluginId && plugin.id === "creator-build",
    )
    ?.chains.find(
      (chain) =>
        chain.id === "build" &&
        chain.supportsAutomaticBuild &&
        chain.caseTargets,
    );
  if (reference)
    return (
      <TaskView
        key={reference.pluginId + ":" + reference.taskId}
        reference={reference}
        initialVersionId={initialVersionId}
        visible={visible}
        studioNavigate={
          plugins.some((p) => p.id === reference.pluginId)
            ? (studioPage, chainId) =>
                navigate?.(
                  studioPage === "history"
                    ? { view: "history", pluginId: reference.pluginId, chainId }
                    : {
                        view: "round",
                        pluginId: reference.pluginId,
                        chainId,
                        collectionId: crypto.randomUUID(),
                        studioPage,
                      },
                )
            : undefined
        }
        retryAutomatic={
          navigate && retryChain
            ? (row) => {
                const previous = readBuildRound(reference.pluginId, retryChain);
                const retry = dashboardBuildDraft(
                  retryChain,
                  [row],
                  {
                    projectRoot: previous?.creatorSettings?.projectRoot ?? "",
                    defaultTemplate:
                      previous?.creatorSettings?.defaultTemplate ??
                      "hello-world",
                    retry: true,
                  },
                  creatorRetryPrefix + crypto.randomUUID(),
                );
                const error = replaceStoredDraft(
                  buildRoundStorageKey(
                    reference.pluginId,
                    "build",
                    retry.collection.id,
                  ),
                  retry,
                );
                if (error) throw new Error(error);
                navigate({
                  view: "round",
                  pluginId: reference.pluginId,
                  chainId: "build",
                  collectionId: retry.collection.id,
                  studioPage: "work",
                });
              }
            : undefined
        }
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
  const preparePlugin = plugins.find(
    (p) => p.id === preparing?.collection.pluginId,
  );
  const prepareChain = preparePlugin?.chains.find(
    (c) => c.id === preparing?.collection.chainId && !c.targetQueue,
  );
  function prepare(value: SavedCollection) {
    if (isBuildStudio(value.collection.pluginId, value.collection.chainId)) {
      const def = plugins
        .find((p) => p.id === value.collection.pluginId)
        ?.chains.find((ch) => ch.id === value.collection.chainId);
      const queued = def && readBuildRound(value.collection.pluginId, def);
      if (
        queued &&
        (queued.collection.groups?.length || queued.collection.cases.length)
      ) {
        setLoadChoice(value);
        return;
      }
      loadRound(value, false);
      return;
    }
    setPreparing(structuredClone(value));
  }
  function loadRound(value: SavedCollection, append: boolean) {
    try {
      const c = value.collection,
        def = plugins
          .find((p) => p.id === c.pluginId)
          ?.chains.find((ch) => ch.id === c.chainId);
      if (!def || def.revision !== c.revision)
        throw new Error("请先在集合编辑中核对当前修订");
      const key = roundKey(c.pluginId, c.chainId),
        raw = readDraft(key);
      const currentRound = raw
        ? buildDraftSchema.parse(raw)
        : (readBuildRound(c.pluginId, def) ?? {
            target: freshMaterialTarget(value.target),
            collection: { ...c, cases: [], groups: undefined },
          });
      const next = loadBuildSelection(
        currentRound,
        value,
        append,
        !!def.supportsPrepareCases,
        currentRound.definitions ?? def.cases,
      );
      const issue = replaceStoredDraft(key, next);
      if (issue) throw new Error(issue);
      setLoadChoice(undefined);
      go({
        view: "round",
        pluginId: c.pluginId,
        chainId: c.chainId,
        collectionId: next.collection.id,
      });
    } catch (e) {
      setError(message(e));
    }
  }
  const failure =
    current.view === "round"
      ? draftFailure(
          buildRoundStorageKey(
            current.pluginId,
            current.chainId,
            current.collectionId,
          ),
        )
      : current.view === "editor" &&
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
  function enterChain(pluginId: string, chainId: string) {
    if (isCreatorBuild(pluginId, chainId)) {
      const active = tasks.find(
        (task) =>
          task.pluginId === pluginId &&
          task.chainId === chainId &&
          ["preparing", "running", "stopping"].includes(task.lifecycle),
      );
      if (active) {
        openTask({ pluginId, taskId: active.id });
        return;
      }
    }
    const savedLocation = lastChain(pluginId, chainId);
    if (savedLocation) {
      go(
        isCreatorBuild(pluginId, chainId) &&
          savedLocation.view === "round" &&
          savedLocation.studioPage === "library"
          ? { ...savedLocation, studioPage: "work" }
          : savedLocation,
      );
      return;
    }
    if (isBuildStudio(pluginId, chainId))
      go({
        view: "round",
        pluginId,
        chainId,
        collectionId: crypto.randomUUID(),
      });
    else openEditor(pluginId, chainId);
  }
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
  const studio =
    (current.view === "round" || current.view === "editor") &&
    chain &&
    plugin &&
    (isBuildStudio(plugin.id, chain.id) ||
      (plugin.id === "creator-build" &&
        chain.id === "connect" &&
        chain.targetQueue));
  return (
    <section
      className={
        "automation-workspace" +
        (!studio && !recordsOnly ? " generic-workspace" : "")
      }
      data-page="automation-entry"
    >
      {recordsOnly && <h2>自动化记录</h2>}
      {!recordsOnly && !studio && (
        <nav
          className="automation-nav compact-route-nav"
          aria-label="自动化导航"
        >
          <ChainPicker
            plugins={plugins}
            pluginId={scope.pluginId}
            chainId={scope.chainId}
            choose={enterChain}
          />
          {chain && plugin && (
            <button onClick={() => enterChain(plugin.id, chain.id)}>
              本轮工作
            </button>
          )}
          {current.view === "editor" &&
            chain &&
            !chain.targetQueue &&
            plugin && (
              <button onClick={() => openEditor(plugin.id, chain.id)}>
                新一轮测试
              </button>
            )}
          <button
            aria-current={current.view === "resume" ? "page" : undefined}
            onClick={() => go({ view: "resume", ...scope })}
          >
            集合与草稿
          </button>
          <button
            aria-current={current.view === "history" ? "page" : undefined}
            onClick={() => go({ view: "history", ...scope })}
          >
            运行历史
          </button>
        </nav>
      )}
      <div className="automation-workbody">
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
          <p role="status">
            {loaded && !plugins.some((p) => newTestChains(p).length)
              ? "当前没有可用的业务链路。可查看已保存的集合和运行历史，或在设置中更换插件目录。"
              : "正在打开工作区…"}
          </p>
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
            <TaskContinuation
              tasks={tasks.filter(
                (t) =>
                  (!scope.pluginId || t.pluginId === scope.pluginId) &&
                  (!scope.chainId || t.chainId === scope.chainId),
              )}
              open={openTask}
            />
            {plugins.flatMap((p) =>
              p.chains.flatMap((c) => {
                if (
                  !isBuildStudio(p.id, c.id) ||
                  (scope.pluginId && scope.pluginId !== p.id) ||
                  (scope.chainId && scope.chainId !== c.id)
                )
                  return [];
                const key = roundKey(p.id, c.id);
                const round = readBuildRound(p.id, c);
                if (!round) return [];
                return [
                  <button
                    key={key}
                    data-round={p.id + ":" + c.id}
                    className="run-row"
                    onClick={() =>
                      go({
                        view: "round",
                        pluginId: p.id,
                        chainId: c.id,
                        collectionId: round.collection.id,
                        studioPage: "work",
                      })
                    }
                  >
                    <strong>{round.collection.title}</strong>
                    <span>{p.name} · 继续本轮</span>
                  </button>,
                ];
              }),
            )}
            <CollectionLibrary
              saved={saved}
              save={save}
              plugins={plugins}
              scope={scope}
              open={openEditor}
              prepare={prepare}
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
                      c.targetQueue &&
                      (!scope.chainId || scope.chainId === c.id),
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
        {(current.view === "editor" || current.view === "round") &&
          plugin &&
          chain &&
          (chain.targetQueue ? (
            <TargetQueuePanel
              plugins={plugins}
              switchChain={enterChain}
              exit={() => go({ view: "resume" })}
              history={() => go({ view: "history", ...scope })}
              key={plugin.id + ":" + chain.id}
              plugin={plugin}
              chain={chain}
              queue={chain.targetQueue}
              openTask={openTask}
            />
          ) : isBuildStudio(plugin.id, chain.id) ? (
            <BuildStudio
              visible={visible}
              plugins={plugins}
              switchChain={enterChain}
              key={[
                current.view,
                plugin.id,
                chain.id,
                current.collectionId,
              ].join(":")}
              plugin={plugin}
              chain={chain}
              round={current.view === "round"}
              collectionId={current.collectionId}
              saved={saved}
              save={save}
              openTask={openTask}
              returnToRound={() => {
                const savedRound = readBuildRound(plugin.id, chain);
                const original = savedRound?.creatorSettings?.retry
                  ? creatorRoundBeforeRetry(
                      chain,
                      String(savedRound.target.dashboardPath ?? ""),
                    )
                  : savedRound;
                if (savedRound?.creatorSettings?.retry && original) {
                  const problem = replaceStoredDraft(
                    roundKey(plugin.id, chain.id),
                    original,
                  );
                  if (problem) {
                    setError(problem);
                    return;
                  }
                }
                go({
                  view: "round",
                  pluginId: plugin.id,
                  chainId: chain.id,
                  collectionId: original?.collection.id ?? crypto.randomUUID(),
                  studioPage: "work",
                });
              }}
              page={current.studioPage ?? "work"}
              historyId={current.historyId}
              tasks={tasks}
              tasksLoading={tasksLoading}
              switchPage={(studioPage, historyId) =>
                go({ ...current, studioPage, historyId })
              }
              openSaved={(id) => openEditor(plugin.id, chain.id, id)}
              useSaved={prepare}
              useDraftInRound={(v) => loadRound(v, true)}
              exit={() => go({ view: "resume" })}
            />
          ) : (
            <CollectionEditor
              key={plugin.id + ":" + chain.id + ":" + current.collectionId}
              plugin={plugin}
              chain={chain}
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
        {(current.view === "editor" || current.view === "round") &&
          loaded &&
          !chain && (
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
            {!visibleTasks.length && (
              <p>
                {tasksLoading
                  ? "正在读取任务记录…"
                  : "当前范围还没有自动化任务。"}
              </p>
            )}
          </section>
        )}
        {loadChoice && (
          <Dialog title="载入已有集合" onClose={() => setLoadChoice(undefined)}>
            <p>
              当前已有本轮配置。使用「{loadChoice.collection.title}
              」的保存值，继续沿用本轮目标。
            </p>
            <div className="toolbar">
              <button onClick={() => setLoadChoice(undefined)}>取消</button>
              <button onClick={() => loadRound(loadChoice, false)}>
                替换本轮
              </button>
              <button
                className="primary"
                onClick={() => loadRound(loadChoice, true)}
              >
                追加到本轮
              </button>
            </div>
            {error && (
              <p role="alert" className="error-text">
                {error}
              </p>
            )}
          </Dialog>
        )}
        {preparing && preparePlugin && prepareChain && (
          <SavedRunPreparation
            saved={preparing}
            plugin={preparePlugin}
            chain={prepareChain}
            close={() => setPreparing(undefined)}
            edit={() => {
              setPreparing(undefined);
              openEditor(
                preparePlugin.id,
                prepareChain.id,
                preparing.collection.id,
              );
            }}
            openTask={(ref) => {
              setPreparing(undefined);
              openTask(ref);
            }}
          />
        )}
      </div>
    </section>
  );
}
