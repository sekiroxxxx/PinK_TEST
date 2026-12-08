import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import {
  collectionMembers,
  type CaseDefinition,
  type Collection,
  type CollectionMember,
  type PluginDescriptor,
  type PrepareCasesResult,
  type TaskPreview,
  type TaskRef,
  type AutomationTask,
} from "@qa/automation-contracts";
import {
  savedCollectionSchema,
  type SavedCollection,
} from "../../../domain/automation/collections";
import { Dialog } from "../../components/Dialog";
import { DraftNotice, useDraft, useViewState } from "../../components/useDraft";
import { chooseFile } from "../../browserBridge";
import { collectionDraftKey } from "./collectionDrafts";
import {
  asGroups,
  buildDraftSchema,
  collectionOrigins,
  freshMaterialTarget,
  loadBuildSelection,
  roundKey,
  scopeOf,
  sameCreatorTarget,
  selectedCollection,
  studioUnits,
  type BuildChain,
  type BuildDraft,
  type BuildTarget,
  type BuildUnit,
} from "./buildStudioModel";
import {
  BuildEnvironment,
  DashboardReadButton,
  DashboardVersionPicker,
  environmentValues,
  rememberedEnvironment,
  withEnvironment,
} from "./BuildEnvironment";
import { ChainPicker } from "./ChainPicker";
import { BuildMaterials } from "./BuildMaterials";
import {
  BuildProgressHeader,
  BuildProgressPanel,
  buildDraftProgress,
  type BuildOperation,
} from "./BuildProgress";
import { TargetQueuePanel } from "./TargetQueuePanel";
import { DashboardSessionPanel } from "./CreatorSessionPanel";
import { CollectionLibrary } from "./CollectionLibrary";
import { StudioIcon } from "./StudioIcon";
import { ExecutionPreview } from "./ExecutionPreview";
import { copyGroup } from "./ExecutionGroups";
import { newMember } from "./ExecutionMembers";
import { memberValues, SelectedValues } from "./CollectionSnapshot";
import { requestCollectionPreview } from "./previewCollection";
import { message, statusLabels } from "./presentation";
import {
  BuildComparison,
  BuildUnitList,
  BuildFieldTable,
  BuildValue,
  TargetFields,
} from "./BuildStudioPanels";
import "./buildStudio.css";

type Props = {
  visible: boolean;
  plugin: PluginDescriptor;
  chain: BuildChain;
  plugins: PluginDescriptor[];
  switchChain: (pluginId: string, chainId: string) => void;
  collectionId: string;
  round: boolean;
  saved: SavedCollection[];
  save: (rows: SavedCollection[]) => Promise<boolean>;
  openTask: (ref: TaskRef) => void;
  page: "work" | "library" | "history";
  historyId?: string;
  tasks: AutomationTask[];
  tasksLoading: boolean;
  switchPage: (
    page: "work" | "library" | "history",
    historyId?: string,
  ) => void;
  openSaved: (id: string) => void;
  useSaved: (s: SavedCollection) => void;
  useDraftInRound: (s: SavedCollection) => void;
  exit: () => void;
};
type Modal =
  | "environment"
  | "environmentDirect"
  | "environmentDashboard"
  | "buildVersion"
  | "project"
  | "materials"
  | "load"
  | "save"
  | "rename"
  | "newGroup"
  | "revision"
  | "newRound"
  | null;
function pathName(value: unknown) {
  return typeof value === "string"
    ? (value.split(/[\\/]/).filter(Boolean).at(-1) ?? value)
    : "";
}
function metaFor(d: CaseDefinition) {
  const ctx = d.source?.context;
  return ctx
    ? [ctx.creatorVersion, ctx.projectPath]
        .filter((x) => typeof x === "string" && x)
        .join(" · ")
    : "";
}
function startupTarget(creator: boolean, defaults: BuildTarget): BuildTarget {
  if (!creator) return { ...defaults };
  return withEnvironment(defaults, environmentValues(rememberedEnvironment()));
}
export function BuildStudio({
  visible,
  plugin,
  chain,
  collectionId,
  plugins,
  switchChain,
  round,
  saved,
  save,
  openTask,
  page,
  switchPage,
  openSaved,
  useSaved,
  useDraftInRound,
  tasks,
  tasksLoading,
  historyId,
  exit,
}: Props) {
  const creator = !!chain.supportsPrepareCases;
  const records = tasks.filter(
    (t) =>
      t.pluginId === plugin.id &&
      t.chainId === chain.id &&
      (!historyId || t.collectionId === historyId),
  );
  const base = round
    ? undefined
    : saved.find(
        (s) =>
          s.collection.pluginId === plugin.id &&
          s.collection.chainId === chain.id &&
          s.collection.id === collectionId,
      );
  const initial: BuildDraft = {
    target: base
      ? freshMaterialTarget(base.target)
      : startupTarget(creator, chain.targetDefaults),
    collection: base?.collection ?? {
      id: collectionId,
      title: chain.title,
      pluginId: plugin.id,
      chainId: chain.id,
      revision: chain.revision,
      cases: [],
    },
    ...(base && creator && { definitions: base.definitions }),
    ...(base && {
      origins: collectionOrigins(base.collection, base.collection.title),
    }),
  };
  const [storage] = useState(() =>
    round
      ? roundKey(plugin.id, chain.id)
      : collectionDraftKey(initial.collection),
  );
  const draft = useDraft<BuildDraft>(storage, initial, buildDraftSchema);
  const data = draft.draft,
    c = data.collection,
    defs = creator ? (data.definitions ?? chain.cases) : chain.cases;
  const [preview, setPreview] = useState<{
    plan: TaskPreview;
    collection: Collection;
    target: BuildTarget;
  }>();
  const target =
    preview?.target ??
    (creator ? { ...data.target, platformIds: [] } : data.target);
  const units = studioUnits(c, defs),
    scoped = selectedCollection(data),
    selected = studioUnits(scoped, defs);
  const properties = chain.targetSchema.properties ?? {};
  const platforms = creator
    ? defs.map((d) => ({ id: scopeOf(d) ?? d.id, title: d.title }))
    : (properties.platforms?.items?.enum ?? []).map((v) => ({
        id: String(v),
        title: properties.platforms.items?.enumLabels?.[String(v)] ?? String(v),
      }));
  const view = useViewState("build-platform:" + storage, "", z.string());
  const focus = useViewState(
    "execution-group:" +
      plugin.id +
      ":" +
      chain.id +
      ":" +
      (round ? "round" : collectionId),
    "",
    z.string(),
  );
  const focused = units.find((u) => u.id === focus.draft);
  const platform =
    platforms.find((p) => p.id === view.draft) ??
    platforms.find((p) => p.id === focused?.scopeId) ??
    platforms[0];
  const platformDef = defs.find((d) => (scopeOf(d) ?? d.id) === platform?.id);
  const onPlatform = (u: BuildUnit) =>
    !creator ||
    !platform ||
    u.scopeId === platform.id ||
    u.members.some((m) => m.caseId === platformDef?.id);
  const localUnits = units.filter(onPlatform);
  const active = localUnits.find((u) => u.id === focus.draft) ?? localUnits[0];
  const chosenPlatforms = Array.isArray(target.platforms)
    ? (target.platforms as string[])
    : [];
  const excluded = new Set(data.excluded ?? []);
  const [scene, setScene] = useState(false);
  const [collapsedPlatforms, setCollapsedPlatforms] = useState<string[]>([]);
  const [startedQueue, setStartedQueue] = useState<{
    task: AutomationTask;
    path: string;
  }>();
  const [editQueue, setEditQueue] = useState(true);
  const connect = plugin.chains.find(
    (c) => c.id === "connect" && c.targetQueue,
  );
  const [fieldFocus, setFieldFocus] = useState("");
  const [query, setQuery] = useState(""),
    [only, setOnly] = useState(
      () => !!base || Object.keys(data.origins ?? {}).length > 0,
    ),
    [tab, setTab] = useState<"directory" | "edit" | "scope">("edit");
  const [modal, setModal] = useState<Modal>(null),
    [name, setName] = useState(""),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [operation, setOperation] = useState<BuildOperation | "other">();
  const [progressFailure, setProgressFailure] = useState<{
    operation: BuildOperation;
    reason: string;
  }>();
  const [comparing, setComparing] = useState(false);
  const busy = operation !== undefined;
  const [prep, setPrep] = useState<{
    result: PrepareCasesResult;
    target: BuildTarget;
    replace: boolean;
  }>();
  const [actionHost, setActionHost] = useState<HTMLDivElement | null>(null);
  const mounted = useRef(true),
    working = useRef(false),
    region = useRef<HTMLElement>(null);
  const editor = useRef<HTMLElement>(null);
  const compareEntry = useRef<HTMLButtonElement>(null);
  const editorScroll = useRef(0);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const envPath = String(
    creator
      ? target.launchMode === "dashboard"
        ? (target.dashboardPath ?? "")
        : (target.creatorPath ?? "")
      : (target.executable ?? ""),
  );
  const stale = c.revision !== chain.revision;
  const relevant = saved.filter(
    (v) =>
      v.collection.pluginId === plugin.id && v.collection.chainId === chain.id,
  );
  const missing = collectionMembers(scoped).some(
    (m) =>
      !defs.some(
        (d) => d.id === m.caseId && (!creator || m.caseRevision === d.revision),
      ),
  );
  const selectedSources = [
    ...new Set(
      collectionMembers(preview?.collection ?? scoped).flatMap((m) => {
        const d = defs.find(
            (d) =>
              d.id === m.caseId && (!creator || d.revision === m.caseRevision),
          ),
          ctx = d?.source?.context;
        return d &&
          ctx &&
          ((ctx.creatorVersion && ctx.creatorVersion !== target.version) ||
            (ctx.projectPath && ctx.projectPath !== target.projectPath))
          ? [metaFor(d)]
          : [];
      }),
    ),
  ];
  useEffect(() => {
    if (!fieldFocus) return;
    const row = region.current?.querySelector<HTMLElement>(
      '[data-field-key="' + CSS.escape(fieldFocus) + '"]',
    );
    const input = row?.querySelector<HTMLElement>("input,select,button");
    input?.focus();
    row?.scrollIntoView({ block: "nearest" });
    setFieldFocus("");
  }, [fieldFocus, platform?.id]);
  function change(next: BuildDraft) {
    setPreview(undefined);
    setProgressFailure(undefined);
    setError("");
    setNotice("");
    draft.setDraft(next);
  }
  function changeTarget(next: BuildTarget) {
    if (
      next.launchMode !== target.launchMode ||
      next.dashboardPath !== target.dashboardPath
    ) {
      setScene(false);
      setEditQueue(true);
    }
    setPrep(undefined);
    change({ ...data, target: next });
  }
  function open(m: Modal, title = "") {
    setName(title);
    setError("");
    setModal(m);
  }
  function openCreatorScene() {
    setScene(true);
    setTab("scope");
    requestAnimationFrame(() => {
      region.current
        ?.querySelector<HTMLElement>("#dashboard-session-panel")
        ?.focus({ preventScroll: true });
    });
  }
  function selectUnit(u: BuildUnit) {
    setComparing(false);
    focus.setDraft(u.id);
    if (creator) {
      const id =
        u.scopeId ?? scopeOf(defs.find((d) => d.id === u.members[0]?.caseId));
      if (id) view.setDraft(id);
    }
    setTab("edit");
  }
  function exclude(ids: string[], off: boolean) {
    const next = new Set(data.excluded);
    for (const id of ids) {
      if (off) next.add(id);
      else next.delete(id);
    }
    change({ ...data, excluded: [...next] });
  }
  function writeMembers(u: BuildUnit | undefined, members: CollectionMember[]) {
    let collection: Collection,
      unitId = u?.id;
    if (c.groups) {
      if (u)
        collection = {
          ...c,
          groups: c.groups.map((g) =>
            g.groupId === u.id ? { ...g, members } : g,
          ),
        };
      else {
        unitId = crypto.randomUUID();
        collection = {
          ...c,
          groups: [
            ...c.groups,
            {
              groupId: unitId,
              title: platform?.title ?? "本轮配置",
              ...(creator && platform && { scopeId: platform.id }),
              members,
            },
          ],
        };
      }
    } else if (!creator) collection = { ...c, cases: members };
    else
      collection = {
        ...c,
        cases: u
          ? c.cases.flatMap((m) => (m.instanceId === u.id ? members : [m]))
          : [...c.cases, ...members],
      };
    change({ ...data, collection });
    if (unitId) focus.setDraft(unitId);
  }
  function updateParam(
    def: CaseDefinition,
    member: CollectionMember | undefined,
    key: string,
    next: unknown,
    enabled: boolean,
  ) {
    const peers = active?.members ?? [];
    const m = member ?? newMember(def, creator, false);
    const parameters = { ...m.parameters };
    if (enabled) parameters[key] = next;
    else delete parameters[key];
    const updated = { ...m, parameters };
    writeMembers(
      active,
      member
        ? peers.map((item) =>
            item.instanceId === m.instanceId ? updated : item,
          )
        : [...peers, updated],
    );
  }
  function add(copy: boolean) {
    const groups = asGroups(c, defs),
      src = groups.find((g) => g.groupId === active?.id);
    const g =
      copy && src
        ? { ...copyGroup(src), title: src.title + " · 副本" }
        : {
            groupId: crypto.randomUUID(),
            title: name.trim(),
            ...(creator && platform && { scopeId: platform.id }),
            members: [],
          };
    const copyOrigins = { ...origins };
    if (copy && src)
      src.members.forEach((m, i) => {
        if (origins[m.instanceId])
          copyOrigins[g.members[i].instanceId] = origins[m.instanceId];
      });
    change({
      ...data,
      collection: { ...c, cases: [], groups: [...groups, g] },
      origins: copyOrigins,
    });
    focus.setDraft(g.groupId);
    setModal(null);
  }
  function move(id: string) {
    const groups = [...asGroups(c, defs)],
      i = groups.findIndex((g) => g.groupId === id);
    if (i < 1) return;
    [groups[i - 1], groups[i]] = [groups[i], groups[i - 1]];
    change({ ...data, collection: { ...c, cases: [], groups } });
  }
  function setPlatform(id: string, off: boolean, onlyThis = false) {
    if (!creator) {
      changeTarget({
        ...target,
        platforms: onlyThis
          ? [id]
          : off
            ? chosenPlatforms.filter((x) => x !== id)
            : [...new Set([...chosenPlatforms, id])],
      });
      return;
    }
    const matches = units.filter(
      (u) =>
        u.scopeId === id ||
        u.members.some(
          (m) => m.caseId === defs.find((d) => (scopeOf(d) ?? d.id) === id)?.id,
        ),
    );
    if (onlyThis) {
      change({
        ...data,
        excluded: units
          .filter((u) => !matches.some((m) => m.id === u.id))
          .map((u) => u.id),
      });
      return;
    }
    if (matches.length)
      exclude(
        matches.map((u) => u.id),
        off,
      );
    else {
      const d = defs.find((d) => (scopeOf(d) ?? d.id) === id);
      if (!d) return;
      const m = newMember(d, true, true);
      const collection = c.groups
        ? {
            ...c,
            groups: [
              ...c.groups,
              {
                groupId: crypto.randomUUID(),
                scopeId: id,
                title: d.title,
                members: [m],
              },
            ],
          }
        : { ...c, cases: [...c.cases, m] };
      change({ ...data, collection });
      view.setDraft(id);
    }
  }
  async function perform(
    operation: BuildOperation | "other",
    fn: () => Promise<void>,
  ) {
    if (working.current) return;
    working.current = true;
    setOperation(operation);
    setProgressFailure(undefined);
    setError("");
    try {
      await fn();
    } catch (e) {
      if (mounted.current) {
        const reason = message(e);
        setError(reason);
        if (operation !== "other") setProgressFailure({ operation, reason });
      }
    } finally {
      working.current = false;
      if (mounted.current) setOperation(undefined);
    }
  }
  function review(scope: Collection) {
    void perform("preview", async () => {
      setPreview(undefined);
      const p = await requestCollectionPreview(chain, scope, target, defs);
      if (mounted.current) {
        setPreview({ plan: p, collection: scope, target });
        setTab("edit");
      }
    });
  }
  function start() {
    if (!preview?.plan.canStart) return;
    const id = preview.plan.id;
    void perform("start", async () => {
      setPreview(undefined);
      const task = await window.qa.startTask(plugin.id, id);
      if (mounted.current) {
        if (target.replaceAgcServiceConfig === true)
          draft.setDraft((previous) => ({
            ...previous,
            target: freshMaterialTarget(previous.target),
          }));
        openTask({ pluginId: task.pluginId, taskId: task.id });
      }
    });
  }
  function fetchCases() {
    void perform("prepare", async () => {
      setPrep(undefined);
      const result = await window.qa.prepareCases(plugin.id, {
        chainId: chain.id,
        target,
      });
      if (!mounted.current) return;
      const replace = collectionMembers(c).some(
        (m) =>
          !result.definitions.some(
            (d) => d.id === m.caseId && d.revision === m.caseRevision,
          ),
      );
      if (result.status !== "failed" && !replace)
        change({ ...data, target, definitions: result.definitions });
      setPrep({ result, replace, target });
      setTab("edit");
    });
  }
  function load(value: SavedCollection, append: boolean) {
    try {
      if (value.collection.revision !== chain.revision)
        throw new Error("请先在集合编辑中核对当前修订");
      const next = loadBuildSelection(data, value, append, creator, defs);
      if (!round)
        next.collection = { ...next.collection, id: c.id, title: c.title };
      change(next);
      setModal(null);
      setNotice(append ? "已追加到本轮" : "已载入保存版");
      const u = studioUnits(next.collection, next.definitions ?? defs).at(-1);
      if (u) selectUnit(u);
    } catch (e) {
      setError(message(e));
    }
  }
  async function storeCollection() {
    const savedScope = round ? scoped : c;
    const value: SavedCollection = {
      collection: {
        ...savedScope,
        id: round ? crypto.randomUUID() : c.id,
        title: name.trim(),
      },
      pluginName: plugin.name,
      target: freshMaterialTarget(target),
      definitions: creator
        ? defs
        : defs.filter((d) =>
            collectionMembers(savedScope).some((m) => m.caseId === d.id),
          ),
    };
    if (!(await save([...saved.filter((s) => s !== base || round), value])))
      throw new Error("集合保存未完成");
    if (!round) {
      const next = {
        ...data,
        collection: value.collection,
        origins: collectionOrigins(value.collection, value.collection.title),
        excluded: [],
        target: value.target,
      };
      draft.setDraft(next);
      draft.clearDraft(false, next);
      if (data.excluded?.length)
        draft.setDraft({ ...next, excluded: data.excluded });
    }
    setModal(null);
    setNotice("已保存「" + value.collection.title + "」");
  }
  const term = query.trim().toLowerCase();
  const fieldTerm =
    platform?.title.toLowerCase().includes(term) ||
    platform?.id.toLowerCase().includes(term) ||
    active?.title.toLowerCase().includes(term)
      ? ""
      : term;
  const platformDefs = (id: string) =>
    creator
      ? defs.filter((d) => (scopeOf(d) ?? d.id) === id)
      : defs.filter((d) => !d.platforms || d.platforms.includes(id));
  function matches(d: CaseDefinition) {
    return (
      !term ||
      [
        d.id,
        d.title,
        ...Object.entries(d.parameters.properties ?? {}).flatMap(([k, f]) => [
          k,
          f.title ?? "",
        ]),
      ].some((s) => s.toLowerCase().includes(term))
    );
  }
  const origins = {
    ...(base ? collectionOrigins(base.collection, base.collection.title) : {}),
    ...data.origins,
  };
  const showComparison = creator && comparing && page === "work" && !preview;
  const picker = (
    <ChainPicker
      plugins={plugins}
      pluginId={plugin.id}
      chainId={chain.id}
      choose={switchChain}
    />
  );
  const narrowTabs = (
    <div className="studio-narrow-tabs">
      {picker}
      {(["directory", "edit", "scope"] as const)
        .filter((k) => !showComparison || k !== "scope")
        .map((k, i) => (
          <button aria-pressed={tab === k} key={k} onClick={() => setTab(k)}>
            {
              [
                "目录",
                showComparison ? "对照" : "配置",
                (creator && target.launchMode === "dashboard"
                  ? "启动与本轮 "
                  : "本轮 ") + selected.length,
              ][i]
            }
          </button>
        ))}
    </div>
  );
  const staleMessage =
    c.groups && !chain.supportsExecutionGroups
      ? "此链路未开放执行组合。"
      : stale
        ? "集合修订已变化，请核对当前定义。"
        : missing
          ? "所选成员缺少匹配的定义，请重新获取用例或移出缺项。"
          : "";
  const showingScene = scene && !preview && creator;
  const firstRead = creator && round && page === "work" && !defs.length;
  const dashboard = creator && target.launchMode === "dashboard";
  const setup =
    !envPath || (!dashboard && target.launchMode !== "direct")
      ? "environment"
      : !target.version || !target.creatorPath
        ? dashboard
          ? "dashboard-version"
          : "direct-version"
        : !target.projectPath
          ? "project"
          : undefined;
  const progress =
    plugin.id === "creator-build" && round && page === "work"
      ? buildDraftProgress({
          target,
          setup,
          hasDefinitions: defs.length > 0,
          operation: operation === "other" ? undefined : operation,
          failure: progressFailure,
          preparation: prep?.result,
          needsAdoption: !!prep?.replace && prep.result.status !== "failed",
          preview: preview?.plan,
          scope: selected.length,
        })
      : undefined;
  const fetchButton = creator && !defs.length && (
    <button className="primary" onClick={fetchCases}>
      {operation === "prepare" ? "正在获取用例…" : "接入并获取用例"}
    </button>
  );
  let prepareAction = fetchButton;
  if (firstRead && operation !== "prepare") {
    if (setup === "environment")
      prepareAction = (
        <>
          <button onClick={() => open("environmentDirect")}>
            直接启动 Creator
          </button>
          <button onClick={() => open("environmentDashboard")}>
            通过 Dashboard
          </button>
        </>
      );
    if (setup === "dashboard-version")
      prepareAction = (
        <>
          {!showingScene && (
            <DashboardReadButton
              plugin={plugin}
              path={envPath}
              className="primary"
              onRead={openCreatorScene}
            />
          )}
          <button onClick={() => open("buildVersion")}>选择本轮构建版本</button>
        </>
      );
    if (setup === "direct-version")
      prepareAction = (
        <button className="primary" onClick={() => open("environmentDirect")}>
          填写 Creator 版本
        </button>
      );
    if (setup === "project")
      prepareAction = (
        <button className="primary" onClick={() => open("project")}>
          选择工程
        </button>
      );
  }
  const materialAvailable = !!(
    properties.agcServiceConfigPath ||
    properties.materialsPath ||
    chain.setupActions?.some((a) => a.id === "configureAndroidTools")
  );
  return (
    <section
      ref={region}
      className={"build-studio tab-" + tab}
      data-page="build-studio"
      data-compare={showComparison}
      data-stage-progress={!!progress}
    >
      {narrowTabs}
      {progress && <BuildProgressHeader progress={progress} />}
      <fieldset
        className="studio-layout plain-fieldset"
        disabled={busy}
        aria-busy={busy}
      >
        <aside className="studio-directory">
          {picker}
          <nav className="studio-navigation" aria-label="构建工作区">
            <div className="work-route-line">
              <button
                aria-current={page === "work" ? "page" : undefined}
                onClick={() => {
                  setComparing(false);
                  switchPage("work");
                  setTab("edit");
                }}
              >
                <StudioIcon name="work" />
                {round ? "本轮工作" : "集合编辑"}
              </button>
              {round && (
                <button
                  className="new-round"
                  aria-label="新一轮测试"
                  title="新一轮测试"
                  onClick={() => open("newRound")}
                >
                  ＋
                </button>
              )}
            </div>
            <button
              aria-current={page === "library" ? "page" : undefined}
              onClick={() => {
                setComparing(false);
                switchPage("library");
                setTab("edit");
              }}
            >
              <StudioIcon name="library" />
              集合与草稿
            </button>
          </nav>
          {page === "work" && (
            <>
              <div className="studio-tree-title">
                <h3>平台与组合</h3>
                <small>
                  {operation === "prepare" && !platforms.length
                    ? "目录准备中"
                    : platforms.length + " 个平台"}
                </small>
              </div>
              <label className="studio-tree-search">
                <StudioIcon name="search" />
                <input
                  aria-label="查找平台、组合或字段"
                  placeholder="查找平台、组合或字段"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </label>
              {platforms
                .filter(
                  (p) =>
                    p.title.toLowerCase().includes(term) ||
                    p.id.toLowerCase().includes(term) ||
                    platformDefs(p.id).some(matches) ||
                    units.some(
                      (u) =>
                        u.title.toLowerCase().includes(term) &&
                        (u.scopeId === p.id ||
                          u.members.some((m) =>
                            platformDefs(p.id).some((d) => d.id === m.caseId),
                          )),
                    ),
                )
                .map((p) => {
                  const list = units.filter(
                      (u) =>
                        u.scopeId === p.id ||
                        u.members.some((m) =>
                          platformDefs(p.id).some((d) => d.id === m.caseId),
                        ),
                    ),
                    checked = creator
                      ? list.some((u) => !excluded.has(u.id))
                      : chosenPlatforms.includes(p.id);
                  return (
                    <div key={p.id}>
                      <div
                        className="studio-platform"
                        data-current={platform?.id === p.id}
                        key={p.id}
                      >
                        <button
                          aria-expanded={
                            !!term || !collapsedPlatforms.includes(p.id)
                          }
                          disabled={!!preview}
                          onClick={() => {
                            setCollapsedPlatforms((old) =>
                              platform?.id === p.id && !old.includes(p.id)
                                ? [...old, p.id]
                                : old.filter((id) => id !== p.id),
                            );
                            view.setDraft(p.id);
                            setTab("edit");
                          }}
                        >
                          <span aria-hidden="true">
                            {!term && collapsedPlatforms.includes(p.id)
                              ? "›"
                              : "⌄"}
                          </span>
                          <StudioIcon
                            name={
                              /android|mobile|ios/i.test(p.id)
                                ? "phone"
                                : "device"
                            }
                          />
                          {p.title}
                          <small>{list.length}</small>
                        </button>
                        <input
                          aria-label={"选入" + p.title}
                          type="checkbox"
                          disabled={!!preview}
                          checked={checked}
                          onChange={(e) => setPlatform(p.id, !e.target.checked)}
                        />
                      </div>
                      {(!!term || !collapsedPlatforms.includes(p.id)) &&
                        list.length > 0 && (
                          <div className="studio-tree-groups">
                            {list.map((u) => (
                              <button
                                key={u.id}
                                aria-pressed={
                                  platform?.id === p.id && u.id === active?.id
                                }
                                disabled={!!preview}
                                onClick={() => {
                                  selectUnit(u);
                                  view.setDraft(p.id);
                                }}
                              >
                                <StudioIcon name="materials" />
                                {u.title}
                              </button>
                            ))}
                          </div>
                        )}
                      {term &&
                        platformDefs(p.id)
                          .flatMap((d) =>
                            creator
                              ? Object.entries(d.parameters.properties ?? {})
                                  .filter(([k, f]) =>
                                    [k, f.title ?? ""].some((v) =>
                                      v.toLowerCase().includes(term),
                                    ),
                                  )
                                  .map(([key, f]) => ({
                                    key,
                                    title: f.title || key,
                                  }))
                              : matches(d)
                                ? [{ key: d.id, title: d.title }]
                                : [],
                          )
                          .map((hit) => (
                            <button
                              className="studio-hit text-button"
                              key={hit.key}
                              disabled={!!preview}
                              onClick={() => {
                                setComparing(false);
                                view.setDraft(p.id);
                                setOnly(false);
                                setFieldFocus(hit.key);
                                setTab("edit");
                              }}
                            >
                              ↳ {hit.title}
                            </button>
                          ))}
                    </div>
                  );
                })}
              {!platforms.length && <small>获取用例后显示平台</small>}
            </>
          )}
        </aside>
        {page === "library" ? (
          <section className="studio-editor">
            <div className="section-heading">
              <h2>集合与草稿</h2>
              <div className="toolbar">
                <button onClick={() => open("load")}>载入已有集合</button>
                <button onClick={exit}>查看全部链路</button>
              </div>
            </div>
            <button
              onClick={() => {
                switchPage("work");
                setTab("edit");
              }}
            >
              继续{round ? "本轮" : "编辑"}
            </button>
            <CollectionLibrary
              saved={saved}
              save={save}
              plugins={plugins}
              scope={{ pluginId: plugin.id, chainId: chain.id }}
              open={(_p, _c, id) => openSaved(id)}
              prepare={useSaved}
              history={(ref) => switchPage("history", ref.id)}
            />
          </section>
        ) : page === "history" ? (
          <section className="studio-editor">
            <div className="section-heading">
              <h2>运行记录</h2>
              {historyId && (
                <button onClick={() => switchPage("history")}>
                  全部链路记录
                </button>
              )}
            </div>
            {records.map((t) => (
              <button
                className="run-row"
                key={t.id}
                onClick={() => openTask({ pluginId: t.pluginId, taskId: t.id })}
              >
                <strong>{t.title}</strong>
                <span>
                  {t.phase.label} · {statusLabels[t.outcome]}
                </span>
                <small>{new Date(t.startedAt).toLocaleString()}</small>
              </button>
            ))}
            {!records.length && (
              <p>
                {tasksLoading
                  ? "正在读取任务记录…"
                  : "当前范围还没有运行记录。"}
              </p>
            )}
          </section>
        ) : (
          <section
            className="studio-editor"
            aria-label="构建编辑区"
            ref={editor}
            hidden={showComparison}
          >
            <div className="section-heading">
              <div className="studio-platform-heading">
                <span className="studio-device">
                  <StudioIcon name="device" />
                </span>
                <div>
                  <h2>
                    {preview ? "执行计划" : (platform?.title ?? "准备构建用例")}
                  </h2>
                  <small>
                    {round
                      ? (platform?.id ?? chain.title)
                      : "个人集合 · " + c.title}
                    {platform && (creator ? " · Builder 配置" : " · 静态用例")}
                  </small>
                </div>
              </div>
              {platform && !preview && (
                <div className="toolbar">
                  <button
                    disabled={creator && !localUnits.length}
                    onClick={() => setPlatform(platform.id, false, true)}
                  >
                    只取此平台
                  </button>
                  {creator && units.length >= 2 && (
                    <button
                      ref={compareEntry}
                      onClick={() => {
                        editorScroll.current = editor.current?.scrollTop ?? 0;
                        setScene(false);
                        setComparing(true);
                        setTab("edit");
                      }}
                    >
                      组合对照
                    </button>
                  )}
                </div>
              )}
            </div>
            {progress && (
              <BuildProgressPanel
                progress={progress}
                actions={
                  prepareAction ? (
                    <>
                      {!setup && (
                        <small>
                          读取实际 Builder 的平台与字段，准备阶段提交 0 次构建。
                        </small>
                      )}
                      {prepareAction}
                      {firstRead &&
                        dashboard &&
                        envPath &&
                        !showingScene &&
                        setup !== "dashboard-version" &&
                        connect?.targetQueue && (
                          <button onClick={openCreatorScene}>
                            编排接入队列
                          </button>
                        )}
                    </>
                  ) : undefined
                }
              />
            )}
            {error && (
              <p role="alert" className="error-text">
                {error}
              </p>
            )}
            {notice && (
              <p role="status" className="notice">
                {notice}
              </p>
            )}
            {draft.storageError && (
              <div>
                <DraftNotice {...draft} discard={() => draft.clearDraft()} />
                <button onClick={() => draft.setDraft(data)}>
                  重试保存草稿
                </button>
              </div>
            )}
            {selectedSources.length > 0 && (
              <div className="notice">
                用例取自 {selectedSources.join("、")}
                <br />
                本轮运行于 {String(target.version ?? "")} ·{" "}
                {String(target.projectPath ?? "")}，执行器将在现场复核。
              </div>
            )}
            {preview ? (
              <ExecutionPreview
                plan={preview.plan}
                collection={preview.collection}
                definitions={defs}
                totalGroups={scoped.groups?.length ?? 0}
                byTarget={false}
                origins={origins}
                actionHost={actionHost}
                adjust={(gid, mid) => {
                  setPreview(undefined);
                  const u = units.find(
                    (g) =>
                      g.id === gid ||
                      g.members.some((m) => m.instanceId === mid),
                  );
                  if (u) selectUnit(u);
                }}
                previewReady={review}
                start={start}
              />
            ) : (
              <>
                {staleMessage && (
                  <p role="alert" className="notice">
                    {staleMessage}{" "}
                    {stale && (
                      <button onClick={() => open("revision")}>
                        核对当前修订
                      </button>
                    )}
                  </p>
                )}
                {!progress && prepareAction && (
                  <div className="studio-first-read">
                    <p>
                      从所选 Creator 和工程获取全部 Builder
                      平台用例，准备阶段提交 0 次构建。
                    </p>
                    {prepareAction}
                  </div>
                )}
                {prep &&
                  (prep.result.status !== "ready" ||
                    prep.replace ||
                    prep.result.diagnostics.length > 0) && (
                    <div
                      className={
                        prep.result.status === "failed"
                          ? "notice error-text"
                          : "notice"
                      }
                      role={
                        prep.result.status === "failed" ? "alert" : "status"
                      }
                    >
                      {
                        {
                          ready: "用例已就绪",
                          partial: "部分用例已就绪",
                          failed: "获取用例失败",
                        }[prep.result.status]
                      }
                      {prep.result.diagnostics.map((d, i) => (
                        <p key={i}>
                          {d.targetId} {statusLabels[d.status]} · {d.reason}
                        </p>
                      ))}
                      {prep.replace && prep.result.status !== "failed" && (
                        <button
                          onClick={() => {
                            change({
                              ...data,
                              definitions: prep.result.definitions,
                              collection: {
                                ...c,
                                cases: [],
                                groups: undefined,
                              },
                              origins: {},
                              excluded: [],
                            });
                            setPrep(undefined);
                          }}
                        >
                          采用新目录并清空选择
                        </button>
                      )}
                    </div>
                  )}
                {only &&
                  (!active ||
                    !active.members.some(
                      (m) => Object.keys(m.parameters).length,
                    )) && (
                    <p className="hint">
                      此范围暂无已选字段。
                      <button onClick={() => setOnly(false)}>
                        显示全部字段
                      </button>
                    </p>
                  )}
                {platform && (
                  <>
                    <div className="toolbar studio-groupbar">
                      <small>执行组</small>
                      {localUnits.map((u) => (
                        <button
                          aria-pressed={u.id === active?.id}
                          key={u.id}
                          onClick={() => selectUnit(u)}
                        >
                          {u.id === active?.id && <StudioIcon name="check" />}
                          {u.title}
                        </button>
                      ))}
                      <button
                        onClick={() =>
                          open("newGroup", "组合 " + (units.length + 1))
                        }
                      >
                        <StudioIcon name="plus" />
                        新组
                      </button>
                      {active && (
                        <>
                          <button onClick={() => add(true)}>
                            <StudioIcon name="copy" />
                            复制组
                          </button>
                          <details className="more-menu">
                            <summary aria-label="执行组操作">•••</summary>
                            <div>
                              <button
                                onClick={() => open("rename", active.title)}
                              >
                                改名
                              </button>
                              <button
                                disabled={units[0]?.id === active.id}
                                onClick={() => move(active.id)}
                              >
                                上移此组
                              </button>
                            </div>
                          </details>
                        </>
                      )}
                    </div>
                    <div className="studio-config-card">
                      <div className="studio-config-head">
                        <h3>配置项</h3>
                        <label className="studio-check">
                          <input
                            type="checkbox"
                            checked={only}
                            onChange={(e) => setOnly(e.target.checked)}
                          />
                          只看已选
                        </label>
                      </div>
                      {creator && platformDef
                        ? (active?.members.filter(
                            (m) => m.caseId === platformDef.id,
                          ).length
                            ? active.members.filter(
                                (m) => m.caseId === platformDef.id,
                              )
                            : [undefined]
                          ).map((m, i) => (
                            <section key={m?.instanceId ?? "new"}>
                              {(active?.members.length ?? 0) > 1 && (
                                <h4>
                                  {platformDef.title} · 成员 {i + 1}
                                </h4>
                              )}
                              <BuildFieldTable
                                definition={platformDef}
                                member={m}
                                only={only}
                                term={fieldTerm}
                                updateParam={updateParam}
                              />
                            </section>
                          ))
                        : platformDefs(platform.id)
                            .filter((d) => !fieldTerm || matches(d))
                            .filter(
                              (d) =>
                                !only ||
                                active?.members.some((m) => m.caseId === d.id),
                            )
                            .map((d) => {
                              const member = active?.members.find(
                                (m) => m.caseId === d.id,
                              );
                              const props = d.parameters.properties;
                              const single =
                                props &&
                                Object.keys(props).length === 1 &&
                                d.parameters.required?.includes("value")
                                  ? props.value
                                  : undefined;
                              return (
                                <section
                                  className="studio-pink-field studio-field-row"
                                  key={d.id}
                                  data-field-key={d.id}
                                >
                                  <label className="studio-check">
                                    <input
                                      type="checkbox"
                                      checked={!!member}
                                      onChange={(e) =>
                                        writeMembers(
                                          active,
                                          e.target.checked
                                            ? [
                                                ...(active?.members ?? []),
                                                newMember(d, false, true),
                                              ]
                                            : (active?.members ?? []).filter(
                                                (m) => m.caseId !== d.id,
                                              ),
                                        )
                                      }
                                    />
                                    <span className="studio-field-label">
                                      {d.title}
                                      <small>{d.id}</small>
                                    </span>
                                  </label>
                                  {member ? (
                                    <BuildValue
                                      label={d.title + "取值"}
                                      schema={single ?? d.parameters}
                                      value={
                                        single
                                          ? member.parameters.value
                                          : member.parameters
                                      }
                                      change={(v) =>
                                        writeMembers(
                                          active,
                                          active!.members.map((m) =>
                                            m.instanceId === member.instanceId
                                              ? {
                                                  ...m,
                                                  parameters: single
                                                    ? {
                                                        ...m.parameters,
                                                        value: v,
                                                      }
                                                    : (v as BuildTarget),
                                                }
                                              : m,
                                          ),
                                        )
                                      }
                                    />
                                  ) : (
                                    <small>未选入</small>
                                  )}
                                </section>
                              );
                            })}
                    </div>
                    <div className="studio-source">
                      <small
                        title={platformDef ? metaFor(platformDef) : plugin.name}
                      >
                        <StudioIcon name="materials" /> 用例来源 ·{" "}
                        {creator
                          ? [
                              platformDef?.source?.context?.creatorVersion
                                ? "Creator " +
                                  platformDef.source.context.creatorVersion
                                : undefined,
                              pathName(
                                platformDef?.source?.context?.projectPath,
                              ),
                            ]
                              .filter(Boolean)
                              .join(" · ") || chain.title
                          : plugin.name}
                      </small>
                      {creator && (
                        <button
                          className="text-button"
                          title="获取全部平台，可能保存工程配置；提交 0 次构建"
                          onClick={fetchCases}
                        >
                          重新读取
                        </button>
                      )}
                    </div>
                  </>
                )}
              </>
            )}
          </section>
        )}
        {showComparison && (
          <section
            className="studio-editor studio-compare-editor"
            aria-label="组合对照"
          >
            <div className="section-heading">
              <div>
                <h2>组合对照</h2>
                <small>{platform?.title ?? chain.title}</small>
              </div>
              <button
                onClick={() => {
                  setComparing(false);
                  requestAnimationFrame(() => {
                    if (editor.current)
                      editor.current.scrollTop = editorScroll.current;
                    compareEntry.current?.focus({ preventScroll: true });
                  });
                }}
              >
                返回配置
              </button>
            </div>
            {platform && (
              <BuildComparison
                key={platform.id}
                units={localUnits}
                definitions={platformDefs(platform.id)}
              />
            )}
          </section>
        )}
        <aside className="studio-inspector" hidden={showComparison}>
          <div className="studio-inspector-scroll">
            <header className="studio-round-heading">
              <h2>
                {preview
                  ? "本轮计划"
                  : showingScene
                    ? dashboard
                      ? "Dashboard 现场"
                      : "Creator 直启"
                    : "本轮"}
              </h2>
              <small>
                {preview
                  ? "已预览"
                  : showingScene
                    ? "启动环境"
                    : firstRead
                      ? operation === "prepare"
                        ? "获取用例中"
                        : "准备中"
                      : "编辑中"}
              </small>
            </header>
            {!showingScene && (
              <section className="studio-target-summary">
                <div className="section-heading">
                  <h3>{preview ? "计划目标" : "启动与工程"}</h3>
                  {!preview && (
                    <button
                      className="text-button"
                      onClick={() => open("environment")}
                    >
                      {envPath ? "更改环境" : "设置启动环境"}
                    </button>
                  )}
                </div>
                <dl>
                  <div>
                    <dt>启动方式</dt>
                    <dd title={envPath}>
                      {creator
                        ? dashboard
                          ? "Dashboard"
                          : target.launchMode === "direct"
                            ? "Creator 直启"
                            : "尚未选择"
                        : "PinK 直启"}
                    </dd>
                  </div>
                  <div>
                    <dt>{creator ? "构建版本" : "程序"}</dt>
                    <dd>
                      {dashboard &&
                      envPath &&
                      !preview &&
                      !(firstRead && setup === "dashboard-version") ? (
                        <button
                          className="text-button"
                          aria-label="选择本轮构建版本"
                          title={String(target.creatorPath ?? "")}
                          onClick={() => open("buildVersion")}
                        >
                          {String(target.version || "选择版本")} ›
                        </button>
                      ) : creator ? (
                        String(target.version || "待选择")
                      ) : (
                        pathName(envPath) || "待选择"
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>构建工程</dt>
                    <dd>
                      {firstRead && setup === "project" ? (
                        "待选择"
                      ) : (
                        <button
                          className="text-button"
                          disabled={!!preview}
                          aria-label={
                            creator
                              ? target.projectPath
                                ? "更换工程"
                                : "选择工程"
                              : "更改目标"
                          }
                          title={String(target.projectPath ?? "")}
                          onClick={() => open("project")}
                        >
                          {pathName(target.projectPath) || "待选择"} ›
                        </button>
                      )}
                    </dd>
                  </div>
                </dl>
                {creator && envPath && !preview && (
                  <button
                    className="studio-scene-link"
                    onClick={openCreatorScene}
                  >
                    <StudioIcon name="environment" />
                    查看启动现场<span aria-hidden="true">›</span>
                  </button>
                )}
              </section>
            )}
            {showingScene ? (
              <>
                {dashboard && (
                  <DashboardReadButton plugin={plugin} path={envPath} />
                )}
                <DashboardSessionPanel
                  visible={visible}
                  target={target}
                  collectionId={c.id}
                  recent={
                    startedQueue?.path === envPath
                      ? startedQueue.task
                      : undefined
                  }
                  preparation={
                    prep && sameCreatorTarget(prep.target, target)
                      ? prep.result.actualTarget
                      : undefined
                  }
                  tasks={tasks}
                  openTask={(t) =>
                    openTask({ pluginId: t.pluginId, taskId: t.id })
                  }
                />
                {dashboard &&
                  connect?.targetQueue &&
                  (editQueue ? (
                    <TargetQueuePanel
                      plugin={plugin}
                      plugins={plugins}
                      chain={connect}
                      queue={connect.targetQueue}
                      sceneTarget={target}
                      switchChain={switchChain}
                      exit={() => setScene(false)}
                      history={() => switchPage("history")}
                      openTask={openTask}
                      onStarted={(task) => {
                        setStartedQueue({ task, path: envPath });
                        setEditQueue(false);
                      }}
                    />
                  ) : (
                    <button onClick={() => setEditQueue(true)}>
                      编辑接入队列
                    </button>
                  ))}
                {dashboard && startedQueue?.path === envPath && (
                  <button
                    className="text-button"
                    onClick={() =>
                      openTask({
                        pluginId: startedQueue.task.pluginId,
                        taskId: startedQueue.task.id,
                      })
                    }
                  >
                    查看刚启动的接入任务
                  </button>
                )}
              </>
            ) : (
              <>
                {materialAvailable && !preview && (
                  <button
                    className="studio-material-entry studio-strip"
                    onClick={() => open("materials")}
                  >
                    <StudioIcon name="materials" />
                    材料与工具
                    <small>
                      {target.agcServiceConfigPath || target.materialsPath
                        ? "已选文件"
                        : "按需配置"}{" "}
                      ›
                    </small>
                  </button>
                )}
                <div className="studio-scope-head">
                  <h3>{round ? "本轮清单" : "集合草稿"}</h3>
                  <div>
                    <small>
                      {selected.length} / {units.length} 组
                    </small>
                    {!preview &&
                      page === "work" &&
                      (defs.length > 0 || !creator) && (
                        <button
                          className="text-button"
                          title="载入已有集合"
                          aria-label="载入已有集合"
                          onClick={() => open("load")}
                        >
                          ＋
                        </button>
                      )}
                  </div>
                </div>
                {!creator && (
                  <p className="hint">
                    所选组将在 {chosenPlatforms.length}{" "}
                    个所选平台展开，次数以执行器预览为准。
                  </p>
                )}
                <BuildUnitList
                  units={
                    preview ? studioUnits(preview.collection, defs) : units
                  }
                  defs={defs}
                  origins={origins}
                  excluded={excluded}
                  preview={!!preview}
                  select={(u) => {
                    setPreview(undefined);
                    switchPage("work");
                    selectUnit(u);
                  }}
                  exclude={exclude}
                  move={move}
                  remove={
                    !round && !preview
                      ? (unit) => {
                          const removedMembers = new Set(
                            unit.members.map((m) => m.instanceId),
                          );
                          change({
                            ...data,
                            collection: c.groups
                              ? {
                                  ...c,
                                  groups: c.groups.filter(
                                    (g) => g.groupId !== unit.id,
                                  ),
                                }
                              : {
                                  ...c,
                                  cases: c.cases.filter(
                                    (m) => !removedMembers.has(m.instanceId),
                                  ),
                                },
                            excluded: data.excluded?.filter(
                              (id) => id !== unit.id,
                            ),
                            origins: Object.fromEntries(
                              Object.entries(origins).filter(
                                ([id]) => !removedMembers.has(id),
                              ),
                            ),
                          });
                        }
                      : undefined
                  }
                />
                {!units.length && <p className="hint">从目录选入本轮组合。</p>}
              </>
            )}
          </div>
          <div className="studio-foot" ref={setActionHost}>
            {showingScene && (
              <button
                onClick={() => {
                  setScene(false);
                  if (firstRead) setTab("edit");
                }}
              >
                返回本轮
              </button>
            )}
            {!preview && !showingScene && !firstRead && (
              <>
                <button
                  onClick={() =>
                    open("save", base?.collection.title ?? c.title)
                  }
                >
                  {round ? "另存为集合" : "保存个人集合"}
                </button>
                <button
                  className="primary"
                  disabled={!!staleMessage}
                  onClick={() => {
                    switchPage("work");
                    review(scoped);
                  }}
                >
                  预览执行计划
                </button>
                {!round && (
                  <button
                    className="text-button"
                    onClick={() =>
                      useDraftInRound({
                        pluginName: plugin.name,
                        collection: { ...scoped, title: c.title + " · 草稿" },
                        target: freshMaterialTarget(target),
                        definitions: defs,
                      })
                    }
                  >
                    追加草稿到本轮
                  </button>
                )}
              </>
            )}
          </div>
        </aside>
      </fieldset>
      <footer className="studio-status">
        <small>
          {draft.storageError
            ? "草稿保存异常"
            : draft.hasDraft
              ? "本机草稿"
              : "当前工作区"}
        </small>
        <small>
          {plugin.name} · {plugin.version}
        </small>
      </footer>
      {modal === "buildVersion" && dashboard && (
        <DashboardVersionPicker
          plugin={plugin}
          path={envPath}
          mode="build"
          target={target}
          close={() => setModal(null)}
          apply={(v) => changeTarget(withEnvironment(target, v))}
        />
      )}
      {(modal === "environment" ||
        modal === "environmentDirect" ||
        modal === "environmentDashboard") &&
        (creator ? (
          <BuildEnvironment
            target={target}
            initialMode={
              modal === "environmentDirect"
                ? "direct"
                : modal === "environmentDashboard"
                  ? "dashboard"
                  : undefined
            }
            close={() => setModal(null)}
            apply={(v) => changeTarget(withEnvironment(target, v))}
          />
        ) : (
          <TargetFields
            title="PinK 启动环境"
            keys={["executable", "version"]}
            chain={chain}
            target={target}
            close={() => setModal(null)}
            apply={changeTarget}
          />
        ))}
      {modal === "project" && (
        <TargetFields
          title="本轮目标"
          keys={Object.keys(properties).filter(
            (k) =>
              ![
                "launchMode",
                "creatorPath",
                "dashboardPath",
                "executable",
                "version",
                "platformIds",
                "platforms",
                "agcServiceConfigPath",
                "replaceAgcServiceConfig",
                "materialsPath",
              ].includes(k),
          )}
          chain={chain}
          target={target}
          close={() => setModal(null)}
          apply={(v) =>
            changeTarget(
              v.projectPath !== target.projectPath ? freshMaterialTarget(v) : v,
            )
          }
        />
      )}
      {modal === "materials" && (
        <BuildMaterials
          pluginId={plugin.id}
          chain={chain}
          target={target}
          change={changeTarget}
          close={() => setModal(null)}
          applying={() => setPreview(undefined)}
          applied={(resultMessage) => {
            setNotice(resultMessage + "。重新获取用例可更新候选值。");
          }}
        />
      )}
      {modal === "load" && (
        <Dialog title="载入用例集合" onClose={() => setModal(null)}>
          {relevant.map((s) => (
            <div className="section-heading" key={s.collection.id}>
              <strong>{s.collection.title}</strong>
              <div className="toolbar">
                <button onClick={() => load(s, units.length > 0)}>
                  {units.length ? "追加到本轮" : "载入本轮"}
                </button>
                {units.length > 0 && (
                  <button onClick={() => load(s, false)}>替换本轮</button>
                )}
              </div>
            </div>
          ))}
          {chain.presets.map((p) => (
            <button
              key={p.id}
              onClick={() =>
                load(
                  {
                    collection: p,
                    target,
                    definitions: chain.cases,
                    pluginName: plugin.name,
                  },
                  units.length > 0,
                )
              }
            >
              取用预设 · {p.title}
            </button>
          ))}
          {!relevant.length && !chain.presets.length && (
            <p>当前链路没有已保存集合，可直接选取本轮用例。</p>
          )}
          <button
            onClick={() =>
              void perform("other", async () => {
                const file = await chooseFile();
                if (file) {
                  const v = savedCollectionSchema.parse(
                    JSON.parse(await file.text()),
                  );
                  load(v, units.length > 0);
                }
              })
            }
          >
            导入集合文件
          </button>
          {error && <p role="alert">{error}</p>}
        </Dialog>
      )}
      {(["rename", "newGroup", "save"] as Modal[]).includes(modal) && (
        <Dialog
          title={
            modal === "save"
              ? "保存个人集合"
              : modal === "rename"
                ? "修改组名"
                : "新建执行组"
          }
          onClose={() => {
            if (!busy) setModal(null);
          }}
          footer={
            <>
              <button disabled={busy} onClick={() => setModal(null)}>
                取消
              </button>
              <button
                className="primary"
                disabled={busy || !name.trim() || (modal === "save" && stale)}
                onClick={() => {
                  if (modal === "save") void perform("other", storeCollection);
                  else if (modal === "newGroup") add(false);
                  else {
                    change({
                      ...data,
                      collection: {
                        ...c,
                        cases: [],
                        groups: asGroups(c, defs).map((g) =>
                          g.groupId === active?.id
                            ? { ...g, title: name.trim() }
                            : g,
                        ),
                      },
                    });
                    setModal(null);
                  }
                }}
              >
                确认
              </button>
            </>
          }
        >
          <label className="field">
            名称
            <input value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          {error && <p role="alert">{error}</p>}
        </Dialog>
      )}
      {modal === "revision" && (
        <Dialog title="核对当前修订" onClose={() => setModal(null)}>
          <p>
            {c.revision} → {chain.revision}
          </p>
          {collectionMembers(c).map((m) => (
            <p key={m.instanceId}>
              {defs.find((d) => d.id === m.caseId)?.title ?? m.caseId} ·{" "}
              {memberValues(
                defs.find((d) => d.id === m.caseId),
                m.parameters,
              )}
            </p>
          ))}
          <button
            disabled={missing}
            onClick={() => {
              change({
                ...data,
                collection: { ...c, revision: chain.revision },
              });
              setModal(null);
            }}
          >
            确认采用当前修订
          </button>
        </Dialog>
      )}
      {modal === "newRound" && (
        <Dialog title="开始新一轮测试？" onClose={() => setModal(null)}>
          <p>
            清空本轮的选择和临时取值，沿用当前工程。
            {creator
              ? "有默认启动环境时，新一轮会采用该环境。"
              : "启动环境一并沿用。"}
          </p>
          <button onClick={() => setModal(null)}>取消</button>
          <button
            onClick={() => {
              const defaults = creator ? rememberedEnvironment() : undefined;
              const nextTarget = defaults
                ? withEnvironment(target, environmentValues(defaults))
                : target;
              setScene(false);
              setEditQueue(true);
              change({
                target: freshMaterialTarget(nextTarget),
                collection: {
                  ...initial.collection,
                  id: crypto.randomUUID(),
                  cases: [],
                  groups: undefined,
                },
              });
              setPrep(undefined);
              setModal(null);
            }}
          >
            开始新一轮
          </button>
        </Dialog>
      )}
    </section>
  );
}
