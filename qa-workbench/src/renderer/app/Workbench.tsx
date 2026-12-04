import { TaskContinuation } from "../features/automation/TaskContinuation";
import { Home } from "./Home";
import { RecordsPage } from "../features/records/RecordsPage";
import {
  createManualRun,
  createAutomationFollowUp,
} from "../../domain/manual/sessions";
import { useEffect, useRef, useState } from "react";
import type {
  AutomationRecord,
  AutomationTask,
} from "@qa/automation-contracts";
import { initializeDraftStore } from "../draftStore";
import { PersistenceError } from "../localDatabase";
import type {
  Bootstrap,
  Route,
  Run,
  State,
  Environment,
} from "../../shared/model";
import type { TestContent, Mount } from "../../shared/content";
import { ProjectChooser } from "../features/targets/ProjectChooser";
import { targetLabel, editorName } from "../features/targets/testTarget";
import { ProjectDialog } from "../features/targets/ProjectDialog";
import { SettingsDialog } from "../features/workspace/SettingsDialog";
import { ManualRun } from "../features/manual/ManualRun";
import { ManualEntry } from "../features/manual/ManualEntry";
import { ContinueTests } from "../features/manual/ContinueTests";
import { Memo } from "../features/workspace/Memo";
import { ChainWorkspace } from "../features/manual/ChainWorkspace";
import { AutomationWorkspace } from "../features/automation/Workspace";
import {
  ManualPreparation,
  type PreparedSelection,
} from "../features/manual/Preparation";
import {
  returnLabel,
  type RecordMode,
  type Page,
  type Preparation,
  type CaseLocation,
} from "../features/navigation";
import { Dialog } from "../components/Dialog";
import { Feedback } from "../components/Feedback";
import {
  hasHostAccess,
  browserMode,
  exportBeforeRestoreBackup,
} from "../browserBridge";
import {
  MountDialog,
  contentSteps,
  fromRoute,
} from "../features/manual/ContentWorkspace";

function pageKey(page: Page) {
  if (page.kind === "automation-entry")
    return "automation:" + JSON.stringify(page.automation ?? { view: "new" });
  if (page.kind === "automation-run")
    return "task:" + page.pluginId + ":" + page.id;
  if (page.kind === "records")
    return "records:" + page.sourceId + ":" + page.mode;
  if ("location" in page)
    return page.kind + ":" + page.location.mode + ":" + page.location.mountId;
  return page.kind + ("id" in page ? ":" + page.id : "");
}
function definitionItems(run: Run) {
  return run.items.map(
    ({
      status: _status,
      reviews: _reviews,
      definitionHistory: _history,
      ...item
    }) => item,
  );
}
export function Workbench() {
  const [bootstrap, setBootstrap] = useState<Bootstrap | null>(null);
  const [state, setState] = useState<State | null>(null);
  const [page, setPage] = useState<Page>({ kind: "home" });
  const [modal, setModal] = useState<
    | ""
    | "project"
    | "project-settings"
    | "memo"
    | "backup"
    | "mount"
    | "settings"
  >("");
  const [preparation, setPreparation] = useState<Preparation | null>(null);
  const [theme, setTheme] = useState(
    () => localStorage.getItem("qa-theme") || "light",
  );
  const [feedback, setFeedback] = useState<{
    text: string;
    error: boolean;
    action?: { label: string; page: Page };
    detail?: string;
  }>({ text: "", error: false });
  const [busy, setBusy] = useState(false);
  const [progressSave, setProgressSave] = useState<{
    runId: string;
    status: "saving" | "saved" | "error";
  } | null>(null);
  const busyRef = useRef(false),
    started = useRef(false);
  const scrollPositions = useRef(new Map<string, number>());
  function navigate(next: Page) {
    if (pageKey(page) !== pageKey(next))
      scrollPositions.current.set(pageKey(page), window.scrollY);
    setPage(next);
    setFeedback({ text: "", error: false });
  }
  useEffect(() => {
    window.document.documentElement.dataset.theme = theme;
    localStorage.setItem("qa-theme", theme);
  }, [theme]);
  const locationKey = pageKey(page);
  useEffect(() => {
    window.scrollTo({ top: scrollPositions.current.get(locationKey) || 0 });
  }, [locationKey]);
  const notify = (text: string) => setFeedback({ text, error: false });
  const fail = (error: unknown) =>
    setFeedback({
      text: error instanceof Error ? error.message : String(error),
      error: true,
      detail: error instanceof PersistenceError ? error.detail : undefined,
    });
  async function task<T>(
    action: () => Promise<T>,
    onError: (error: unknown) => void = fail,
  ): Promise<T | undefined> {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setFeedback({ text: "", error: false });
    try {
      return await action();
    } catch (error) {
      onError(error);
      return;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void Promise.all([window.qa.bootstrap(), initializeDraftStore()])
      .then(([value]) => {
        setBootstrap(value);
        setState(value.state);
      })
      .catch(fail);
  }, []);
  useEffect(() => {
    if (!feedback.text || feedback.error || feedback.action) return;
    const timer = setTimeout(
      () => setFeedback({ text: "", error: false }),
      4000,
    );
    return () => clearTimeout(timer);
  }, [feedback]);
  async function commit(next: State, onError?: (error: unknown) => void) {
    if (!state) return false;
    const saved = await task(
      () => window.qa.saveState(next, state.revision),
      onError,
    );
    if (!saved) return false;
    setState(saved);
    return true;
  }
  async function launchSelected(environment: Environment) {
    const result = await task(() =>
      window.qa.launchTarget({
        executable: environment.softwarePath,
        projectPath: environment.projectPath,
        mode: environment.launchMode || "editor",
      }),
    );
    if (result) notify(result.message);
    return !!result;
  }
  async function saveProgress(
    id: string,
    action: () => Promise<boolean | null>,
  ) {
    const previous = progressSave;
    setProgressSave({ runId: id, status: "saving" });
    const saved = await action();
    setProgressSave(
      saved === null
        ? previous
        : { runId: id, status: saved ? "saved" : "error" },
    );
    return saved === true;
  }
  function viewCases(
    mode: CaseLocation["mode"],
    mountId: string,
    nodeId?: string,
  ) {
    navigate({ kind: "case-view", location: { mode, mountId, nodeId } });
  }
  function editCases(
    mode: CaseLocation["mode"],
    mountId: string,
    nodeId?: string,
    resumeDraft?: boolean,
  ) {
    navigate({
      kind: "case-edit",
      location: { mode, mountId, nodeId, resumeDraft },
    });
  }
  function showRecords(sourceId = "", mode: RecordMode = "all") {
    navigate({
      kind: "records",
      sourceId,
      mode,
      back: page.kind === "records" ? page.back : page,
    });
  }
  function openRun(id: string, type: "manual") {
    navigate({
      kind: "manual-run",
      id,
      back: page,
    });
  }
  function prepare(mount: Mount, ids: string[], content = mount.content) {
    setPreparation({
      id: crypto.randomUUID(),
      mode: "manual",
      title: mount.name,
      content,
      mount,
      candidates: ids,
      returnTo: page,
    });
  }
  function emptyManual() {
    const content = fromRoute({
      id: crypto.randomUUID(),
      name: "探索测试",
      items: [],
    });
    setPreparation({
      id: crypto.randomUUID(),
      mode: "manual",
      title: "探索测试",
      content,
      candidates: [],
      blank: true,
      returnTo: page,
    });
  }
  function newRound(run: Run) {
    const content = fromRoute({
      id: run.id,
      name: run.title,
      items: definitionItems(run),
    });
    setPreparation({
      id: crypto.randomUUID(),
      mode: "manual",
      title: run.title,
      content,
      candidates: content.groups.flatMap((g) => g.units.map((u) => u.id)),
      blank: !run.items.length,
      snapshot: true,
      snapshotItems: structuredClone(definitionItems(run)),
      returnTo: page,
      target: {
        project: structuredClone(run.project),
        environment: structuredClone(run.environment),
      },
    });
  }
  async function begin(selection: PreparedSelection) {
    if (!state || !preparation) return false;
    const testEnvironment = {
      ...selection.environment,
      version: selection.version,
      lastUsedAt: new Date().toISOString(),
    };
    const environments = state.environments.some(
      (env) => env.id === testEnvironment.id,
    )
      ? state.environments.map((env) =>
          env.id === testEnvironment.id ? testEnvironment : env,
        )
      : [...state.environments, testEnvironment];
    const projects = state.projects.some(
      (project) => project.id === selection.project.id,
    )
      ? state.projects
      : [...state.projects, selection.project];
    const nextBase = {
      ...state,
      projects,
      environments,
      selectedProjectId: selection.project.id,
      selectedEnvironmentId: testEnvironment.id,
    };
    const run = createManualRun({
      title: preparation.title,
      content: preparation.content,
      ids: selection.ids,
      project: selection.project,
      environment: testEnvironment,
      version: selection.version,
      blank: preparation.blank,
      snapshotItems: preparation.snapshotItems,
      sourceId: preparation.mount?.id,
    });
    if (await commit({ ...nextBase, runs: [...state.runs, run] })) {
      navigate({
        kind: "manual-run",
        id: run.id,
        back: preparation.returnTo,
      });
      return true;
    }
    return false;
  }
  async function mountContent(content: TestContent, sourceName: string) {
    if (!state) return false;
    const mount = {
      id: crypto.randomUUID(),
      name: content.name,
      sourceName,
      content,
    };
    if (await commit({ ...state, mounts: [...state.mounts, mount] })) {
      viewCases("manual", mount.id);
      return true;
    }
    return false;
  }
  async function followRecord(
    record: AutomationRecord,
    item: AutomationTask["items"][number],
  ) {
    if (!state) return;
    const run = createAutomationFollowUp(record, item);
    if (await commit({ ...state, runs: [...state.runs, run] }))
      navigate({ kind: "manual-run", id: run.id, back: page });
  }
  async function saveTarget(next: State) {
    if (!(await commit(next))) return false;
    setPreparation((value) => (value ? { ...value, target: undefined } : null));
    return true;
  }
  const currentProject = state?.projects.find(
    (project) => project.id === state.selectedProjectId,
  );
  const currentEnvironment = state?.environments.find(
    (env) => env.id === state.selectedEnvironmentId,
  );
  const run =
    page.kind === "manual-run"
      ? state?.runs.find((item) => item.id === page.id)
      : undefined;
  const location = "location" in page ? page.location : undefined;
  const continueTests = (mode?: "manual" | "automation") =>
    state && (
      <ContinueTests
        state={state}
        mode={mode}
        open={openRun}
        all={() => showRecords("", mode || "all")}
      />
    );
  if (!state || !bootstrap)
    return (
      <div className="startup">
        <h1>QA 工作台</h1>
        <p role="alert">{feedback.text || "正在读取本机记录…"}</p>
        {feedback.detail && (
          <details>
            <summary>错误详情</summary>
            <p>{feedback.detail}</p>
          </details>
        )}
        <p className="hint">记录读取失败时不会覆盖原数据。</p>
      </div>
    );
  const recordsSource = page.kind === "records" ? page.sourceId : "";
  const recordMode = page.kind === "records" ? page.mode : "all";
  const recordSource = state.mounts.find((item) => item.id === recordsSource);
  const showManual = recordMode !== "automation" && !recordsSource;
  const showAuto = recordMode !== "manual";
  const recordTitle = recordsSource
    ? (recordSource?.name || "来源已移除") + " · 运行记录"
    : "测试记录";
  const backPage: Page = "back" in page ? page.back : { kind: "home" };
  return (
    <Feedback.Provider value={feedback}>
      <fieldset
        className="application"
        disabled={busy}
        aria-busy={busy}
        onClick={(event) => {
          (event.target as HTMLElement)
            .closest("button")
            ?.closest("details.more-menu")
            ?.removeAttribute("open");
        }}
      >
        <header className="app-header">
          <button className="brand" onClick={() => navigate({ kind: "home" })}>
            <span className="brand-mark">✓</span> QA 工作台
          </button>
          <div className="header-tools">
            <button onClick={() => showRecords()}>测试记录</button>
            <button onClick={() => setModal("memo")}>备忘录</button>
            <details className="more-menu">
              <summary aria-label="更多功能">•••</summary>
              <div>
                <button onClick={() => setModal("settings")}>设置</button>
                <button onClick={() => setModal("backup")}>备份与恢复</button>
                <button
                  onClick={() => setTheme(theme === "light" ? "dark" : "light")}
                >
                  切换深浅主题
                </button>
              </div>
            </details>
          </div>
        </header>
        <main
          className={page.kind === "home" ? "main home-main" : "main"}
          data-page={page.kind}
        >
          {feedback.text && (
            <div
              role={feedback.error ? "alert" : "status"}
              className={"feedback " + (feedback.error ? "error" : "")}
            >
              <span className="feedback-message">
                {feedback.text}
                {feedback.action && (
                  <button
                    className="text-button"
                    onClick={() => navigate(feedback.action!.page)}
                  >
                    {feedback.action.label}
                  </button>
                )}
              </span>
              {feedback.detail && (
                <details>
                  <summary>错误详情</summary>
                  <small>{feedback.detail}</small>
                </details>
              )}
              <button
                aria-label="关闭提示"
                onClick={() => setFeedback({ text: "", error: false })}
              >
                ×
              </button>
            </div>
          )}
          {page.kind === "home" && (
            <Home
              state={state}
              manual={() => navigate({ kind: "manual-entry" })}
              automation={() => navigate({ kind: "automation-entry" })}
              selectTarget={() => setModal("project")}
              selectEnvironment={(environment) =>
                void commit({
                  ...state,
                  selectedProjectId: environment.projectId,
                  selectedEnvironmentId: environment.id,
                })
              }
              launch={(environment) => void launchSelected(environment)}
              continuation={
                <>
                  {continueTests()}
                  <TaskContinuation
                    open={(ref) =>
                      navigate({
                        kind: "automation-run",
                        id: ref.taskId,
                        pluginId: ref.pluginId,
                        back: page,
                      })
                    }
                  />
                </>
              }
            />
          )}
          {page.kind === "manual-entry" && (
            <>
              <ManualEntry
                continuation={continueTests("manual")}
                state={state}
                back={() => navigate({ kind: "home" })}
                view={(id, unit) => viewCases("manual", id, unit)}
                edit={(id, unit) => editCases("manual", id, unit)}
                start={(mount, ids) => prepare(mount, ids)}
                blank={emptyManual}
                importContent={() => setModal("mount")}
              />
            </>
          )}
          {(page.kind === "automation-entry" ||
            page.kind === "automation-run") && (
            <AutomationWorkspace
              location={
                page.kind === "automation-entry" ? page.automation : undefined
              }
              navigate={(automation) =>
                navigate({ kind: "automation-entry", automation })
              }
              back={() =>
                navigate(
                  page.kind === "automation-run" ? page.back : { kind: "home" },
                )
              }
              reference={
                page.kind === "automation-run"
                  ? { pluginId: page.pluginId, taskId: page.id }
                  : undefined
              }
              saved={state.automationCollections}
              save={(automationCollections) =>
                commit({ ...state, automationCollections })
              }
              openTask={(ref) =>
                navigate({
                  kind: "automation-run",
                  id: ref.taskId,
                  pluginId: ref.pluginId,
                  back: page,
                })
              }
              follow={(record, item) => void followRecord(record, item)}
            />
          )}
          {location?.mode === "manual" && (
            <ChainWorkspace
              key={page.kind + ":" + location.mountId}
              state={state}
              mountId={location.mountId}
              unitId={location.nodeId}
              editing={page.kind === "case-edit"}
              resume={location.resumeDraft}
              save={commit}
              back={() => navigate({ kind: "manual-entry" })}
              view={(id, unit) => viewCases("manual", id, unit)}
              edit={(id, unit, resume) => editCases("manual", id, unit, resume)}
              prepare={(mount, ids) => prepare(mount, ids)}
              importContent={() => setModal("mount")}
            />
          )}
          {page.kind === "records" && (
            <RecordsPage
              state={state}
              mode={recordMode}
              title={recordTitle}
              back={() => navigate(page.back)}
              backLabel={returnLabel(page.back)}
              filter={(mode) => navigate({ ...page, mode })}
              openManual={(id) => openRun(id, "manual")}
              newRound={newRound}
              automation={
                <AutomationWorkspace
                  recordsOnly
                  back={() => navigate(page.back)}
                  saved={state.automationCollections}
                  save={(automationCollections) =>
                    commit({ ...state, automationCollections })
                  }
                  openTask={(ref) =>
                    navigate({
                      kind: "automation-run",
                      id: ref.taskId,
                      pluginId: ref.pluginId,
                      back: page,
                    })
                  }
                  follow={(record, item) => void followRecord(record, item)}
                />
              }
            />
          )}
          {run && (
            <ManualRun
              key={run.id}
              run={run}
              reviewing={page.kind === "manual-run" && !!page.reviewing}
              setReviewing={(reviewing) => {
                if (page.kind === "manual-run")
                  navigate({ ...page, reviewing });
              }}
              goHome={() => navigate({ kind: "home" })}
              back={() => navigate(backPage)}
              backLabel={returnLabel(backPage)}
              finished={() => {
                navigate(backPage);
                setFeedback({
                  text: "本轮测试已结束",
                  error: false,
                  action: {
                    label: "查看结果",
                    page: { kind: "manual-run", id: run.id, back: backPage },
                  },
                });
              }}
              newRound={() => newRound(run)}
              saveStatus={
                progressSave?.runId === run.id ? progressSave.status : "saved"
              }
              viewSource={() => {
                if (run.automationSource)
                  navigate({
                    kind: "automation-run",
                    id: run.automationSource.taskId,
                    pluginId: run.automationSource.pluginId,
                    back: page,
                  });
              }}
              update={(value) =>
                saveProgress(value.id, () =>
                  commit({
                    ...state,
                    runs: state.runs.map((item) =>
                      item.id === value.id ? value : item,
                    ),
                  }),
                )
              }
              attach={async (issueId) => {
                await saveProgress(run.id, async () => {
                  const next = await task(() =>
                    window.qa.addAttachment(run.id, issueId, state.revision),
                  );
                  if (next) {
                    setState(next);
                    notify("证据已保存，可随个人备份携带");
                  }
                  return next === null ? null : !!next;
                });
              }}
              openAttachment={(issueId, attachmentId) => {
                void task(() =>
                  window.qa.openAttachment(run.id, issueId, attachmentId),
                );
              }}
              exportRun={() => {
                void task(() => window.qa.exportRun(run.id)).then((path) => {
                  if (path) notify("结果已导出；完整附件请使用个人备份");
                });
              }}
              report={notify}
              saveRoute={(route: Route) =>
                commit({
                  ...state,
                  mounts: [
                    ...state.mounts,
                    {
                      id: route.id,
                      name: route.name,
                      sourceName: "从本轮记录保存",
                      content: fromRoute(route),
                    },
                  ],
                })
              }
            />
          )}
        </main>
        {preparation && (
          <ManualPreparation
            key={preparation.id}
            context={preparation}
            state={state}
            suspended={!!modal}
            close={() => setPreparation(null)}
            target={() => setModal("project")}
            start={begin}
          />
        )}
        {modal === "mount" && (
          <MountDialog save={mountContent} close={() => setModal("")} />
        )}
        {modal === "project" && (
          <ProjectChooser
            state={state}
            save={saveTarget}
            close={() => setModal("")}
            advanced={() => setModal("project-settings")}
            launch={launchSelected}
          />
        )}
        {modal === "project-settings" && (
          <ProjectDialog
            state={state}
            save={saveTarget}
            close={() => setModal("")}
          />
        )}
        {modal === "memo" && (
          <Memo
            value={state.memo}
            close={() => setModal("")}
            save={async (memo) => {
              return commit({ ...state, memo });
            }}
          />
        )}
        {modal === "settings" && (
          <SettingsDialog
            close={() => setModal("")}
            backup={() => setModal("backup")}
            saved={(settings) => {
              setModal("");
              notify("设置已保存，仅对新计划生效");
            }}
          />
        )}
        {modal === "backup" && (
          <Dialog title="个人备份与恢复" onClose={() => setModal("")}>
            <p>
              备份包含项目、目标、已保存用例、备忘录、人工记录和自动化个人集合及证据。外部报告和本机真实执行目录请另外保留。
            </p>
            <p className="hint">
              恢复前会保留当前记录副本{browserMode && "，可在此导出"}
              。未保存的编辑草稿仍留在本机，请先保存重要草稿再导出。
            </p>
            <code className="path-block">{bootstrap.dataPath}</code>
            <footer className="dialog-actions">
              <button
                onClick={() => {
                  void task(() => window.qa.exportBackup()).then((path) => {
                    if (path) notify("个人备份已保存");
                  });
                }}
              >
                导出个人备份
              </button>
              {browserMode && (
                <button
                  onClick={() => {
                    void task(exportBeforeRestoreBackup).then((path) => {
                      if (path) notify("恢复前副本已导出");
                    });
                  }}
                >
                  导出恢复前副本
                </button>
              )}
              <button
                onClick={() => {
                  void task(() => window.qa.restoreBackup(state.revision)).then(
                    (next) => {
                      if (next) {
                        setState(next);
                        navigate({ kind: "home" });
                        setPreparation(null);
                        setModal("");
                        notify("记录已恢复，请核对本机目标路径");
                      }
                    },
                  );
                }}
              >
                从备份恢复
              </button>
            </footer>
          </Dialog>
        )}
      </fieldset>
    </Feedback.Provider>
  );
}
