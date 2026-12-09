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
import { Dialog, PathInput } from "../../components/Dialog";
import {
  adoptTargetPreparation,
  beginTargetPreparation,
  receiveTargetPreparation,
  targetDefinitionsForPreview,
  targetFingerprint,
  updateCaseTargets,
} from "../../../domain/automation/targetDrafts";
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
  BuildPlatformTree,
  creatorPlatformCategory,
} from "./BuildPlatformTree";
import {
  BuildVersionEditorRail,
  addBuildVersions,
  applyVersionEdits,
  freshVersionTarget,
  versionEditorDraft,
  versionPreparation,
} from "./BuildVersionEditor";
import {
  buildVersionRows,
  versionTitle,
  versionValue,
  type VersionPreview,
} from "./BuildVersionTargets";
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
  | "buildVersions"
  | "newBuildVersion"
  | "removeBuildVersion"
  | "project"
  | "materials"
  | "load"
  | "save"
  | "rename"
  | "newGroup"
  | "revision"
  | "newRound"
  | null;
const railViewSchema = z.object({
  versionsFolded: z.boolean().optional(),
  platformsByVersion: z
    .record(
      z.string(),
      z.object({
        categories: z.record(z.string(), z.boolean()).optional(),
        platforms: z.array(z.string()).optional(),
      }),
    )
    .optional(),
});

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
    ...(base?.caseTargets && {
      caseTargets: base.caseTargets,
      targetDrafts: base.targetDrafts,
    }),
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
  const roundDraft = draft.draft;
  const caseTargets = chain.caseTargets;
  const versionRows = caseTargets
    ? buildVersionRows(roundDraft.target, caseTargets)
    : [];
  const versionFocus = useViewState("build-version:" + storage, "", z.string());
  const version =
    versionRows.find((row) => row.id === versionFocus.draft) ?? versionRows[0];
  const targetDrafts = roundDraft.targetDrafts ?? [];
  const bucket =
    version && targetDrafts.find((item) => item.targetItemId === version.id);
  const [acquiring, setAcquiring] = useState<Record<string, string>>({});
  const requests = useRef(new Map<string, string>());
  const data = version ? versionEditorDraft(roundDraft, version) : roundDraft;
  const c = data.collection;
  const defs = creator ? (data.definitions ?? chain.cases) : chain.cases;
  const [preview, setPreview] = useState<{
    plan: TaskPreview;
    collection: Collection;
    target: BuildTarget;
    versioned?: VersionPreview;
  }>();
  const target =
    (preview?.versioned ? undefined : preview?.target) ??
    (creator && !version ? { ...data.target, platformIds: [] } : data.target);
  const units = studioUnits(c, defs),
    scoped = selectedCollection(data),
    selected = studioUnits(scoped, defs);
  const versionSchema =
    caseTargets && chain.targetSchema.properties?.[caseTargets.itemsKey]?.items;
  const itemChain =
    version && versionSchema
      ? { ...chain, targetSchema: versionSchema }
      : chain;
  const properties = itemChain.targetSchema.properties ?? {};
  const platforms = creator
    ? defs.map((d) => ({
        id: scopeOf(d) ?? d.id,
        title: d.title,
        category: creatorPlatformCategory(d),
      }))
    : (properties.platforms?.items?.enum ?? []).map((v) => ({
        id: String(v),
        title: properties.platforms.items?.enumLabels?.[String(v)] ?? String(v),
        category: "other" as const,
      }));
  const singleView = useViewState("build-platform:" + storage, "", z.string());
  const singleFocus = useViewState(
    "execution-group:" +
      plugin.id +
      ":" +
      chain.id +
      ":" +
      (round ? "round" : collectionId),
    "",
    z.string(),
  );
  const selection = useViewState(
    "build-version-position:" + storage,
    {},
    z.record(
      z.string(),
      z.object({
        platform: z.string().optional(),
        group: z.string().optional(),
      }),
    ),
  );
  function versionPosition(
    key: "platform" | "group",
    fallback: typeof singleView,
  ) {
    if (!version) return fallback;
    const id = version.id;
    return {
      draft: selection.draft[id]?.[key] ?? "",
      setDraft: (value: string) =>
        selection.setDraft((previous) => ({
          ...previous,
          [id]: { ...previous[id], [key]: value },
        })),
    };
  }
  const view = versionPosition("platform", singleView);
  const focus = versionPosition("group", singleFocus);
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
  const rail = useViewState("build-rail:" + storage, {}, railViewSchema);
  const railScope = version ? "version:" + version.id : "single-version";
  const platformFold = rail.draft.platformsByVersion?.[railScope] ?? {};
  function setPlatformFold(
    update: (value: typeof platformFold) => typeof platformFold,
  ) {
    rail.setDraft((previous) => ({
      ...previous,
      platformsByVersion: {
        ...previous.platformsByVersion,
        [railScope]: update(previous.platformsByVersion?.[railScope] ?? {}),
      },
    }));
  }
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
  const [singlePrep, setPrep] = useState<{
    result: PrepareCasesResult;
    target: BuildTarget;
    replace: boolean;
  }>();
  const result = versionPreparation(bucket);
  const prep = version
    ? result && {
        result,
        target: version.target,
        replace: !!bucket?.replacement,
      }
    : singlePrep;
  const preparingVersion = !!(version && acquiring[version.id]);
  const [multiProject, setMultiProject] = useState("");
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
  function resetPreview() {
    setPreview(undefined);
    setProgressFailure(undefined);
    setError("");
    setNotice("");
  }
  function change(next: BuildDraft) {
    resetPreview();
    if (caseTargets && version) {
      const { id } = version;
      draft.setDraft((previous) =>
        applyVersionEdits(previous, caseTargets, id, next),
      );
    } else draft.setDraft(next);
  }
  function selectVersion(id: string) {
    setPreview(undefined);
    versionFocus.setDraft(id);
    setScene(false);
    setComparing(false);
    setFieldFocus("");
    setQuery("");
    setError("");
    setNotice("");
    setTab("edit");
  }
  function addVersions(targets: BuildTarget[]) {
    if (!caseTargets || !targets.length) return;
    resetPreview();
    const next = addBuildVersions(roundDraft, caseTargets, targets);
    const rows = buildVersionRows(next.target, caseTargets);
    draft.setDraft(next);
    if (!version && rows.length) selectVersion(rows[0].id);
  }
  function openAddVersion() {
    if (target.launchMode === "dashboard" && target.dashboardPath)
      open("buildVersions");
    else open("newBuildVersion");
  }
  function moveVersion(position: number, direction: number) {
    if (!caseTargets) return;
    const rows = versionRows.map((row) => row.target);
    const at = position + direction;
    if (at < 0 || at >= rows.length) return;
    [rows[position], rows[at]] = [rows[at], rows[position]];
    resetPreview();
    draft.setDraft((previous) =>
      updateCaseTargets(previous, caseTargets, rows),
    );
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
    if (m === "project" && version)
      setMultiProject(versionValue(target.projectPath));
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
      if (version) {
        const empty = versionRows.find(
          (row) =>
            !scope.groups?.some(
              (group) =>
                group.targetItemId === row.id && group.members.length > 0,
            ),
        );
        if (empty)
          throw new Error(
            "请为 " + versionTitle(empty.target) + " 选择至少一个执行组",
          );
      }
      const versioned =
        version && caseTargets
          ? {
              descriptor: caseTargets,
              request: {
                target: roundDraft.target,
                targetDefinitions: targetDefinitionsForPreview(
                  { ...roundDraft, collection: scope },
                  caseTargets,
                ),
              },
            }
          : undefined;
      const previewTarget = versioned?.request.target ?? target;
      const p = await requestCollectionPreview(
        chain,
        scope,
        previewTarget,
        versioned ? [] : defs,
        versioned ? targetDrafts : undefined,
      );
      if (mounted.current) {
        setPreview({
          plan: p,
          collection: scope,
          target: previewTarget,
          versioned,
        });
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
        if (preview.versioned) {
          const descriptor = preview.versioned.descriptor;
          draft.setDraft((previous) =>
            updateCaseTargets(
              previous,
              descriptor,
              buildVersionRows(previous.target, descriptor).map((row) =>
                freshMaterialTarget(row.target),
              ),
            ),
          );
        } else if (target.replaceAgcServiceConfig === true)
          draft.setDraft((previous) => ({
            ...previous,
            target: freshMaterialTarget(previous.target),
          }));
        openTask({ pluginId: task.pluginId, taskId: task.id });
      }
    });
  }
  async function fetchVersion(
    descriptor: NonNullable<BuildChain["caseTargets"]>,
    id: string,
    row: BuildTarget,
  ) {
    if (requests.current.has(id)) return;
    const requestId = crypto.randomUUID();
    requests.current.set(id, requestId);
    setAcquiring((previous) => ({ ...previous, [id]: requestId }));
    resetPreview();
    try {
      draft.setDraft((previous) =>
        beginTargetPreparation(previous, descriptor, id, requestId),
      );
      const input = { ...row };
      delete input[descriptor.itemIdKey];
      const result = await window.qa.prepareCases(plugin.id, {
        chainId: chain.id,
        targetItemId: id,
        requestId,
        target: input,
      });
      if (
        mounted.current &&
        result.targetItemId === id &&
        result.requestId === requestId
      )
        draft.setDraft((previous) =>
          receiveTargetPreparation(previous, descriptor, result),
        );
    } catch (error) {
      if (mounted.current)
        draft.setDraft((previous) =>
          receiveTargetPreparation(previous, descriptor, {
            targetItemId: id,
            requestId,
            status: "failed",
            definitions: [],
            diagnostics: [{ status: "unknown", reason: message(error) }],
          }),
        );
    } finally {
      if (requests.current.get(id) === requestId) {
        requests.current.delete(id);
        if (mounted.current) setAcquiring(Object.fromEntries(requests.current));
      }
    }
  }
  function fetchCases() {
    if (version && caseTargets) {
      void fetchVersion(caseTargets, version.id, version.target);
      return;
    }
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
      const next = loadBuildSelection(
        roundDraft,
        value,
        append,
        creator,
        roundDraft.definitions ?? defs,
      );
      if (!round)
        next.collection = { ...next.collection, id: c.id, title: c.title };
      resetPreview();
      if (next.caseTargets) {
        const rows = buildVersionRows(next.target, next.caseTargets);
        if (!rows.some((row) => row.id === version?.id) && rows[0])
          selectVersion(rows[0].id);
      } else setPrep(undefined);
      draft.setDraft(next);
      setModal(null);
      setNotice(append ? "已追加到本轮" : "已载入保存版");
      const u = studioUnits(next.collection, next.definitions ?? defs).at(-1);
      if (u && !next.caseTargets) selectUnit(u);
    } catch (e) {
      setError(message(e));
    }
  }
  async function storeCollection() {
    const wholeScope = selectedCollection(roundDraft);
    const savedScope = version
      ? round
        ? wholeScope
        : roundDraft.collection
      : round
        ? scoped
        : c;
    const value: SavedCollection = {
      collection: {
        ...savedScope,
        id: round ? crypto.randomUUID() : c.id,
        title: name.trim(),
      },
      pluginName: plugin.name,
      target:
        version && caseTargets
          ? {
              ...roundDraft.target,
              [caseTargets.itemsKey]: versionRows.map((row) =>
                freshMaterialTarget(row.target),
              ),
            }
          : freshMaterialTarget(target),
      ...(version &&
        caseTargets && {
          caseTargets,
          targetDrafts: targetDrafts.map((entry) =>
            entry.attempt?.status ? entry : { ...entry, attempt: undefined },
          ),
        }),
      definitions: version
        ? []
        : creator
          ? defs
          : defs.filter((d) =>
              collectionMembers(savedScope).some((m) => m.caseId === d.id),
            ),
    };
    if (!(await save([...saved.filter((s) => s !== base || round), value])))
      throw new Error("集合保存未完成");
    if (!round) {
      const next = {
        ...roundDraft,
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
  const platformRows = platforms.map((row) => {
    const definitions = platformDefs(row.id);
    const definitionIds = new Set(
      definitions.map((definition) => definition.id),
    );
    const groups = units.filter(
      (unit) =>
        unit.scopeId === row.id ||
        unit.members.some((member) => definitionIds.has(member.caseId)),
    );
    return {
      ...row,
      groups,
      selected: creator
        ? groups.some((unit) => !excluded.has(unit.id))
        : chosenPlatforms.includes(row.id),
      matches:
        row.title.toLowerCase().includes(term) ||
        row.id.toLowerCase().includes(term) ||
        definitions.some(matches) ||
        groups.some((unit) => unit.title.toLowerCase().includes(term)),
      hits: term
        ? definitions.flatMap((definition) =>
            creator
              ? Object.entries(definition.parameters.properties ?? {})
                  .filter(([key, field]) =>
                    [key, field.title ?? ""].some((value) =>
                      value.toLowerCase().includes(term),
                    ),
                  )
                  .map(([key, field]) => ({ key, title: field.title || key }))
              : matches(definition)
                ? [{ key: definition.id, title: definition.title }]
                : [],
          )
        : [],
    };
  });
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
  const fetchLabel = version ? "获取此版本用例" : "接入并获取用例";
  const progress =
    plugin.id === "creator-build" && round && page === "work"
      ? buildDraftProgress({
          target,
          setup,
          fetchLabel,
          selectMultipleVersions: !!caseTargets && !version,
          hasDefinitions: defs.length > 0,
          operation: preparingVersion
            ? "prepare"
            : operation === "other"
              ? undefined
              : operation,
          failure: progressFailure,
          preparation: prep?.result,
          needsAdoption: !!prep?.replace && prep.result.status !== "failed",
          preview: preview?.plan,
          scope:
            version && (operation === "preview" || preview?.versioned)
              ? (selectedCollection(roundDraft).groups?.length ?? 0)
              : selected.length,
        })
      : undefined;
  const fetchButton = creator && (!defs.length || !!version) && (
    <button
      className={defs.length ? undefined : "primary"}
      disabled={preparingVersion}
      onClick={fetchCases}
    >
      {preparingVersion || operation === "prepare"
        ? "正在获取用例…"
        : fetchLabel}
    </button>
  );
  let prepareAction = fetchButton;
  if (
    (firstRead || (version && setup)) &&
    operation !== "prepare" &&
    !preparingVersion
  ) {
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
              onRead={
                caseTargets && !version
                  ? () => open("buildVersions")
                  : openCreatorScene
              }
            />
          )}
          <button
            onClick={() =>
              open(caseTargets && !version ? "buildVersions" : "buildVersion")
            }
          >
            选择本轮构建版本
          </button>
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
              {caseTargets && (
                <BuildVersionEditorRail
                  rows={versionRows}
                  drafts={targetDrafts}
                  selected={version?.id ?? ""}
                  acquiring={acquiring}
                  pluginId={plugin.id}
                  folded={!!rail.draft.versionsFolded}
                  toggleFold={() =>
                    rail.setDraft((previous) => ({
                      ...previous,
                      versionsFolded: !previous.versionsFolded,
                    }))
                  }
                  choose={selectVersion}
                  add={openAddVersion}
                  move={moveVersion}
                  remove={() => open("removeBuildVersion")}
                />
              )}
              <BuildPlatformTree
                rows={platformRows}
                query={query}
                onQuery={setQuery}
                current={platform?.id}
                currentGroup={active?.id}
                grouped={plugin.id === "creator-build"}
                preparing={operation === "prepare" || preparingVersion}
                reviewing={!!preview}
                foldedCategories={platformFold.categories}
                foldedPlatforms={platformFold.platforms}
                setCategoryFolded={(id, folded) =>
                  setPlatformFold((previous) => ({
                    ...previous,
                    categories: { ...previous.categories, [id]: folded },
                  }))
                }
                setPlatformFolded={(id, folded) =>
                  setPlatformFold((previous) => ({
                    ...previous,
                    platforms: folded
                      ? [
                          ...(previous.platforms ?? []).filter(
                            (item) => item !== id,
                          ),
                          id,
                        ]
                      : previous.platforms?.filter((item) => item !== id),
                  }))
                }
                choosePlatform={(id) => {
                  view.setDraft(id);
                  setTab("edit");
                }}
                includePlatform={(id, included) => setPlatform(id, !included)}
                chooseGroup={(unit, id) => {
                  selectUnit(unit);
                  view.setDraft(id);
                }}
                chooseField={(key, id) => {
                  setComparing(false);
                  view.setDraft(id);
                  setOnly(false);
                  setFieldFocus(key);
                  setTab("edit");
                }}
              />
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
                    {creator
                      ? version
                        ? "本版本只测此平台"
                        : "本轮只测此平台"
                      : "只取此平台"}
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
            {version && (
              <p className="hint">正在查看 {versionTitle(version.target)}</p>
            )}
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
                totalGroups={
                  (preview.versioned
                    ? roundDraft.collection.groups
                    : scoped.groups
                  )?.length ?? 0
                }
                byTarget={false}
                versioned={preview.versioned}
                origins={origins}
                actionHost={actionHost}
                adjust={(gid, mid, targetId) => {
                  setPreview(undefined);
                  if (targetId && targetId !== version?.id) {
                    selectVersion(targetId);
                    return;
                  }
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
                {prep?.result.dispatchHold && (
                  <p role="status" className="operation-problem">
                    Creator 窗口状态待确认 · {prep.result.dispatchHold.reason}
                  </p>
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
                            if (version && caseTargets) {
                              resetPreview();
                              draft.setDraft((previous) =>
                                adoptTargetPreparation(
                                  previous,
                                  caseTargets,
                                  version.id,
                                ),
                              );
                              return;
                            }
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
                          {version
                            ? "使用新用例并清空本版本选值"
                            : "使用新用例并清空本轮组合"}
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
                      {creator && !version && (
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
            {!showingScene && !preview?.versioned && (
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
                      !(
                        (firstRead || version) &&
                        setup === "dashboard-version"
                      ) ? (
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
                      {(firstRead || version) && setup === "project" ? (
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
            ) : preview?.versioned ? (
              <section className="studio-target-summary" aria-label="整轮清单">
                <h3>整轮清单</h3>
                <small>
                  {
                    buildVersionRows(
                      preview.versioned.request.target,
                      preview.versioned.descriptor,
                    ).length
                  }{" "}
                  个版本 · {preview.collection.groups?.length ?? 0} 组
                </small>
                <p className="hint">
                  {preview.plan.plannedSubmissions == null
                    ? "构建次数待确认"
                    : "预计构建 " + preview.plan.plannedSubmissions + " 次"}
                </p>
              </section>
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
                  <h3>
                    {version ? "此版本清单" : round ? "本轮清单" : "集合草稿"}
                  </h3>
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
                    const whole = selectedCollection(roundDraft);
                    review(
                      version
                        ? {
                            ...whole,
                            groups: versionRows.flatMap(
                              (row) =>
                                whole.groups?.filter(
                                  (group) => group.targetItemId === row.id,
                                ) ?? [],
                            ),
                          }
                        : scoped,
                    );
                  }}
                >
                  预览执行计划
                </button>
                {version && (
                  <small>
                    整轮 {versionRows.length} 个版本 ·{" "}
                    {selectedCollection(roundDraft).groups?.length ?? 0} 组
                  </small>
                )}
                {!round && (
                  <button
                    className="text-button"
                    onClick={() =>
                      useDraftInRound({
                        pluginName: plugin.name,
                        collection: {
                          ...(version
                            ? selectedCollection(roundDraft)
                            : scoped),
                          title: c.title + " · 草稿",
                        },
                        target: version
                          ? roundDraft.target
                          : freshMaterialTarget(target),
                        definitions: version ? [] : defs,
                        ...(version && { caseTargets, targetDrafts }),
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
      {modal === "buildVersions" && dashboard && (
        <DashboardVersionPicker
          plugin={plugin}
          path={envPath}
          mode="versionItems"
          close={() => setModal(null)}
          apply={(targets) =>
            addVersions(targets.map((item) => freshVersionTarget(item, false)))
          }
        />
      )}
      {modal === "newBuildVersion" && caseTargets && (
        <BuildEnvironment
          target={freshVersionTarget(target, false)}
          remember={false}
          initialMode="direct"
          confirmLabel="加入本轮构建"
          close={() => setModal(null)}
          apply={(item) => addVersions([freshVersionTarget(item, false)])}
        />
      )}
      {modal === "removeBuildVersion" &&
        version &&
        caseTargets &&
        versionRows.length > 1 && (
          <Dialog
            title="移出本轮版本"
            onClose={() => setModal(null)}
            footer={
              <>
                <button onClick={() => setModal(null)}>取消</button>
                <button
                  onClick={() => {
                    const remaining = versionRows.filter(
                      (row) => row.id !== version.id,
                    );
                    resetPreview();
                    draft.setDraft((previous) =>
                      updateCaseTargets(
                        previous,
                        caseTargets,
                        remaining.map((row) => row.target),
                      ),
                    );
                    selectVersion(remaining[0].id);
                    setModal(null);
                  }}
                >
                  确认移出
                </button>
              </>
            }
          >
            <p>移出 {versionTitle(version.target)} 及其本轮组合。</p>
          </Dialog>
        )}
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
      {modal === "project" && version && (
        <Dialog
          title="本轮目标"
          onClose={() => setModal(null)}
          footer={
            <>
              <button onClick={() => setModal(null)}>取消</button>
              <button
                className="primary"
                onClick={() => {
                  changeTarget(
                    freshMaterialTarget({
                      ...target,
                      projectPath: multiProject,
                    }),
                  );
                  setModal(null);
                }}
              >
                用于此版本
              </button>
            </>
          }
        >
          <PathInput
            label="工程目录"
            value={multiProject}
            onChange={setMultiProject}
          />
        </Dialog>
      )}
      {modal === "project" && !version && (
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
              const baseTarget = { ...target };
              if (caseTargets) delete baseTarget[caseTargets.itemIdKey];
              const nextTarget = defaults
                ? withEnvironment(baseTarget, environmentValues(defaults))
                : baseTarget;
              setScene(false);
              setEditQueue(true);
              resetPreview();
              draft.setDraft({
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
