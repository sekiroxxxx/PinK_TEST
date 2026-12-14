import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import {
  collectionMembers,
  type CaseDefinition,
  type CaseTargets,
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
  targetDefinitionsForPreview,
  targetFingerprint,
  updateCaseTargets,
} from "../../../domain/automation/targetDrafts";
import {
  DraftNotice,
  readDraft,
  useDraft,
  useViewState,
} from "../../components/useDraft";
import { chooseFile } from "../../browserBridge";
import { collectionDraftKey } from "./collectionDrafts";
import {
  asGroups,
  buildDraftSchema,
  buildRoundStorageKey,
  collectionOrigins,
  creatorRetryPrefix,
  defaultCreatorSettings,
  freshMaterialTarget,
  isCreatorBuild,
  legacyRoundKey,
  loadBuildSelection,
  scopeOf,
  sameCreatorTarget,
  selectedCollection,
  studioUnits,
  type BuildChain,
  type BuildDraft,
  type BuildTarget,
  type BuildUnit,
  type CreatorSettings,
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
import { AutomaticAgcDialog, BuildMaterials } from "./BuildMaterials";
import {
  AutomaticBuildPreview,
  AutomaticBuildSettings,
  AutomaticProjectEditor,
} from "./AutomaticBuildStudio";
import {
  automaticBuildTarget,
  automaticPreviewMatches,
  automaticTemplateLabel,
  automaticVersions,
  clearAgcApprovals,
  creatorRoundBeforeRetry,
  migrateCreatorRound,
  setAgcMaterial,
  updateAutomaticMaterials,
} from "./automaticBuildDraft";
import { automaticBuildStages } from "./automaticBuildProgress";
import { BuildProjectCreation } from "./BuildProjectCreation";
import {
  creationNeedsReview,
  matchesCreationTarget,
  projectInstallation,
  useProjectCreationJournal,
  type CreatedProject,
  type ProjectCreationAttempt,
} from "./projectCreation";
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
  type Progress,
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
import {
  pendingVersionPreparations,
  prepareBuildVersion,
} from "./prepareBuildVersion";
import { message, statusLabels } from "./presentation";
import {
  BuildComparison,
  BuildUnitList,
  BuildFieldTable,
  BuildValue,
  TargetFields,
} from "./BuildStudioPanels";
import "./buildStudio.css";
import "./creatorWorkspace.css";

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
  openTask: (ref: TaskRef, versionItemId?: string) => void;
  returnToRound?: () => void;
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
  | "automaticProject"
  | "roundAgc"
  | "versionAgc"
  | "newBuildVersion"
  | "removeBuildVersion"
  | "project"
  | "createProject"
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
function originalProjectTarget(
  draft: BuildDraft,
  descriptor: CaseTargets | undefined,
  attempt: ProjectCreationAttempt,
) {
  if (draft.collection.id !== attempt.roundId) return undefined;
  const rows = descriptor ? buildVersionRows(draft.target, descriptor) : [];
  return attempt.input.targetItemId
    ? rows.find((row) => row.id === attempt.input.targetItemId)?.target
    : rows.length
      ? undefined
      : draft.target;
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
  returnToRound,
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
  const creatorBuild = isCreatorBuild(plugin.id, chain.id);
  const records = tasks.filter(
    (t) =>
      t.pluginId === plugin.id &&
      t.chainId === chain.id &&
      (!historyId || t.collectionId === historyId),
  );
  const activeTask =
    creatorBuild && round
      ? tasks.find(
          (task) =>
            task.pluginId === plugin.id &&
            task.chainId === chain.id &&
            ["preparing", "running", "stopping"].includes(task.lifecycle),
        )
      : undefined;
  const base = round
    ? undefined
    : saved.find(
        (s) =>
          s.collection.pluginId === plugin.id &&
          s.collection.chainId === chain.id &&
          s.collection.id === collectionId,
      );
  const isolatedRetry =
    creatorBuild && round && collectionId.startsWith(creatorRetryPrefix);
  const [migrated] = useState(() =>
    round && creatorBuild && !isolatedRetry
      ? migrateCreatorRound(chain)
      : undefined,
  );
  const initial: BuildDraft = migrated ?? {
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
      ? buildRoundStorageKey(plugin.id, chain.id, collectionId)
      : collectionDraftKey(initial.collection),
  );
  const draft = useDraft<BuildDraft>(
    storage,
    initial,
    buildDraftSchema,
    undefined,
    {
      followStoredValue: creator && !!chain.caseTargets,
    },
  );
  const automaticAvailable =
    round &&
    creatorBuild &&
    !!chain.caseTargets &&
    chain.supportsAutomaticBuild === true;
  const projectCreations = useProjectCreationJournal(
    round && creatorBuild ? legacyRoundKey(plugin.id, chain.id) : storage,
  );
  const [creationRecovery, setCreationRecovery] =
    useState<ProjectCreationAttempt>();
  const roundDraft = draft.draft;
  const caseTargets = chain.caseTargets;
  const versionRows = caseTargets
    ? buildVersionRows(roundDraft.target, caseTargets)
    : [];
  const targetDrafts = roundDraft.targetDrafts ?? [];
  const creatorSettings = roundDraft.creatorSettings ?? defaultCreatorSettings;
  const automaticRows = automaticAvailable
    ? automaticVersions(versionRows.map((row) => row.target))
    : undefined;
  const dashboardQueue = !!(
    automaticRows?.length &&
    automaticRows.every(
      (row) => row.dashboardPath === automaticRows[0].dashboardPath,
    )
  );
  const previewScope = creatorSettings.previewScope ?? "all-platforms";
  const previewAllPlatforms =
    dashboardQueue && previewScope === "all-platforms";
  const needsProjectRoot =
    dashboardQueue && automaticRows!.some((row) => !row.projectPath);
  const versionFocus = useViewState("build-version:" + storage, "", z.string());
  const version =
    versionRows.find((row) => row.id === versionFocus.draft) ?? versionRows[0];
  const dashboardVersion = dashboardQueue
    ? automaticRows!.find((row) => row.versionItemId === version?.id)
    : undefined;
  const bucket =
    version && targetDrafts.find((item) => item.targetItemId === version.id);
  const acquiring = pendingVersionPreparations(targetDrafts);
  const data = version ? versionEditorDraft(roundDraft, version) : roundDraft;
  const c = data.collection;
  const defs = creator ? (data.definitions ?? chain.cases) : chain.cases;
  const [preview, setPreview] = useState<{
    plan: TaskPreview;
    collection: Collection;
    target: BuildTarget;
    versioned?: VersionPreview;
    automatic?: true;
  }>();
  const target =
    (preview?.versioned || preview?.automatic ? undefined : preview?.target) ??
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
  const [editQueue, setEditQueue] = useState(false);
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
  useEffect(() => {
    projectCreations.supersede((attempt) => {
      if (attempt.applied) return false;
      const original = originalProjectTarget(roundDraft, caseTargets, attempt);
      return !original || !matchesCreationTarget(attempt, original);
    });
  }, [roundDraft, caseTargets, projectCreations.attempts]);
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
  function changeCreatorSettings(
    update: (settings: CreatorSettings) => CreatorSettings,
  ) {
    resetPreview();
    draft.setDraft((previous) =>
      updateAutomaticMaterials(previous, {
        ...previous,
        creatorSettings: update(
          previous.creatorSettings ?? defaultCreatorSettings,
        ),
      }),
    );
  }
  function change(next: BuildDraft) {
    resetPreview();
    if (caseTargets && version) {
      const { id } = version;
      draft.setDraft((previous) => {
        const edited = applyVersionEdits(previous, caseTargets, id, next);
        return automaticAvailable && data.target !== next.target
          ? updateAutomaticMaterials(previous, edited)
          : edited;
      });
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
    const next = updateAutomaticMaterials(
      roundDraft,
      addBuildVersions(roundDraft, caseTargets, targets),
    );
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
    if (creatorBuild && next.projectPath && next.template) {
      next = { ...next };
      delete next.template;
    }
    if (!sameCreatorTarget(data.target, next)) {
      next = freshMaterialTarget(next);
      delete next.creationReceiptId;
      projectCreations.supersede(
        (attempt) =>
          attempt.roundId === c.id &&
          attempt.input.targetItemId === version?.id,
      );
    }
    if (
      next.launchMode !== target.launchMode ||
      next.dashboardPath !== target.dashboardPath
    ) {
      setScene(false);
      setEditQueue(false);
    }
    setPrep(undefined);
    change({ ...data, target: next });
  }
  function useCreatedProject(
    attempt: ProjectCreationAttempt,
    result: CreatedProject,
  ) {
    if (attempt.superseded || !mounted.current) return false;
    let applied = false;
    draft.setDraft((previous) => {
      const original = originalProjectTarget(previous, caseTargets, attempt);
      if (!original || !matchesCreationTarget(attempt, original))
        return previous;
      const target = freshMaterialTarget({
        ...original,
        projectPath: result.projectPath,
        creationReceiptId: result.creationReceiptId,
      });
      delete target.template;
      applied = true;
      const next =
        attempt.input.targetItemId && caseTargets
          ? updateCaseTargets(
              previous,
              caseTargets,
              buildVersionRows(previous.target, caseTargets).map((row) =>
                row.id === attempt.input.targetItemId ? target : row.target,
              ),
            )
          : { ...previous, target };
      return updateAutomaticMaterials(previous, next);
    });
    if (applied) {
      resetPreview();
      setPrep(undefined);
      setNotice(
        "Creator " +
          result.version +
          " 已使用新建工程 " +
          pathName(result.projectPath) +
          "。",
      );
    }
    return applied;
  }

  function changeEnvironment(environment: BuildTarget) {
    if (
      dashboardQueue &&
      caseTargets &&
      environment.launchMode === "dashboard" &&
      typeof environment.dashboardPath === "string" &&
      environment.dashboardPath
    ) {
      const path = environment.dashboardPath;
      if (envPath === path) return;
      projectCreations.supersede((attempt) => attempt.roundId === c.id);
      resetPreview();
      draft.setDraft((previous) => {
        const next = updateCaseTargets(
          previous,
          caseTargets,
          buildVersionRows(previous.target, caseTargets).map((row) => {
            const target: BuildTarget = { ...row.target, dashboardPath: path };
            delete target.creationReceiptId;
            return target;
          }),
        );
        return updateAutomaticMaterials(previous, next);
      });
      return;
    }
    changeTarget(withEnvironment(target, environment));
  }
  function open(m: Modal, title = "") {
    if (m === "project" && version)
      setMultiProject(versionValue(target.projectPath));
    setName(title);
    setError("");
    setModal(m);
  }
  function openProjectCreation(recovery?: ProjectCreationAttempt) {
    setCreationRecovery(recovery);
    open("createProject");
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
  function reviewAutomatic() {
    if (
      !dashboardQueue ||
      !automaticRows ||
      (needsProjectRoot && !creatorSettings.projectRoot.trim())
    )
      return;
    const collection = {
      ...roundDraft.collection,
      title: "Dashboard 自动构建",
      cases: [],
    };
    delete collection.groups;
    const target = automaticBuildTarget(creatorSettings, automaticRows);
    void perform("preview", async () => {
      const plan = await window.qa.previewTask(plugin.id, {
        requestId: crypto.randomUUID(),
        chainId: chain.id,
        title: collection.title,
        target,
        collection,
      });
      if (mounted.current && verifyAutomaticPreview(target)) {
        setPreview({ plan, collection, target, automatic: true });
        setTab("edit");
      }
    });
  }
  function verifyAutomaticPreview(previewTarget: BuildTarget) {
    const latest = buildDraftSchema.safeParse(
      readDraft(storage) ?? initial,
    ).data;
    if (
      latest &&
      latest.collection.id === c.id &&
      automaticPreviewMatches(previewTarget, latest)
    )
      return true;
    resetPreview();
    setError("本轮目标或材料已更改，请重新预览整轮。");
    return false;
  }
  function start() {
    if (!preview?.plan.canStart) return;
    if (
      preview.automatic &&
      (!preview.plan.automaticPlan || !verifyAutomaticPreview(preview.target))
    )
      return;
    const id = preview.plan.id;
    void perform("start", async () => {
      setPreview(undefined);
      if (creatorBuild) draft.setDraft(clearAgcApprovals);
      const task = await window.qa.startTask(plugin.id, id);
      if (mounted.current) {
        openTask({ pluginId: task.pluginId, taskId: task.id });
      }
    });
  }
  function fetchCases() {
    if (version && caseTargets) {
      resetPreview();
      void prepareBuildVersion(
        storage,
        roundDraft,
        caseTargets,
        version.id,
      ).catch((error) => {
        if (mounted.current) setError(message(error));
      });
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
  function prepareCurrentVersion() {
    if (!versionValue(target.projectPath).trim()) {
      if (
        canUseProjectCreation &&
        installation &&
        (currentCreation || !projectCreations.error)
      )
        openProjectCreation(currentCreation);
      else open("automaticProject");
      return;
    }
    fetchCases();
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
  const showInspector =
    !showComparison && (!creatorBuild || (page === "work" && !!envPath));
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
        .filter((k) => showInspector || k !== "scope")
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
  const installation = projectInstallation(data.target);
  const canUseProjectCreation =
    plugin.id === "creator-build" &&
    chain.id === "build" &&
    ["listProjectTemplates", "createProject", "getProjectCreationStatus"].every(
      (id) => chain.setupActions?.some((action) => action.id === id),
    );
  const reviewable = projectCreations.attempts.filter((attempt) => {
    if (creationNeedsReview(attempt)) return true;
    if (
      !attempt.applied ||
      attempt.superseded ||
      attempt.result.status !== "created"
    )
      return false;
    // If the renderer closed before the target draft was saved, let QA recover
    // the receipt against the original target.
    const original = originalProjectTarget(roundDraft, caseTargets, attempt);
    return !!original && matchesCreationTarget(attempt, original);
  });
  const currentCreation = reviewable.findLast(
    (attempt) =>
      !attempt.superseded &&
      attempt.roundId === c.id &&
      attempt.input.targetItemId === version?.id &&
      matchesCreationTarget(attempt, data.target),
  );
  const reviewCreation = currentCreation ?? reviewable.at(-1);
  const projectCreationActions = canUseProjectCreation &&
    !preview &&
    page === "work" && (
      <>
        {installation && !currentCreation && (
          <button
            type="button"
            disabled={preparingVersion || !!projectCreations.error}
            onClick={() => openProjectCreation()}
          >
            新建工程
          </button>
        )}
        {reviewCreation && (
          <button
            type="button"
            className="text-button"
            onClick={() => openProjectCreation(reviewCreation)}
          >
            核对建项结果
          </button>
        )}
        {projectCreations.error && (
          <small className="error-text" role="alert">
            {projectCreations.error}
          </small>
        )}
      </>
    );
  const fetchLabel = version ? "获取此版本用例" : "接入并获取用例";
  const caseProgress =
    creatorBuild && round && page === "work"
      ? buildDraftProgress({
          target,
          setup,
          fetchLabel,
          selectMultipleVersions: !!caseTargets && !version,
          hasDefinitions:
            defs.length > 0 &&
            (!dashboardVersion ||
              bucket?.preparedFingerprint ===
                targetFingerprint(target, plugin.id)),
          operation: preparingVersion
            ? "prepare"
            : dashboardVersion || operation === "other"
              ? undefined
              : operation,
          failure: dashboardVersion ? undefined : progressFailure,
          preparation: prep?.result,
          needsAdoption: !!prep?.replace && prep.result.status !== "failed",
          preview: dashboardVersion ? undefined : preview?.plan,
          scope:
            version && (operation === "preview" || preview?.versioned)
              ? (selectedCollection(roundDraft).groups?.length ?? 0)
              : selected.length,
        })
      : undefined;
  const progress: Progress | undefined =
    dashboardVersion && page === "work"
      ? {
          labels: automaticBuildStages,
          stage: "plan",
          tone: operation
            ? "active"
            : preview?.plan.canStart === false
              ? "blocked"
              : "wait",
          current:
            operation === "preview"
              ? "执行器正在确认整轮计划"
              : preview
                ? "核对本轮版本和工程"
                : "选择版本和工程后预览整轮",
          next: preview ? "确认后开始构建" : "预览整轮",
        }
      : caseProgress;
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
        <>
          <button className="primary" onClick={() => open("project")}>
            选择工程
          </button>
          {projectCreationActions}
        </>
      );
  }
  const automaticAgc =
    previewAllPlatforms &&
    !!chain.targetSchema.properties?.agcServiceConfigPath;
  const materialAvailable = !!(
    (!automaticAgc &&
      (properties.agcServiceConfigPath || properties.materialsPath)) ||
    chain.setupActions?.some((a) => a.id === "configureAndroidTools")
  );
  const showVersionCombinations = !dashboardVersion || defs.length > 0;
  const manageCollections =
    creatorBuild && round && !preview && relevant.length > 0;
  const showProgressHeader =
    !!progress &&
    (!creatorBuild || (!!envPath && setup !== "dashboard-version"));
  function reviewRound() {
    if (previewAllPlatforms) {
      reviewAutomatic();
      return;
    }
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
  }
  const actions = (
    <div
      className="studio-foot"
      role="group"
      aria-label="本轮操作"
      ref={setActionHost}
    >
      {showingScene && (
        <button
          onClick={() => {
            setScene(false);
            if (dashboardVersion || firstRead) setTab("edit");
          }}
        >
          返回本轮
        </button>
      )}
      {preview?.automatic && (
        <>
          <button onClick={() => setPreview(undefined)}>返回设置</button>
          <button
            className="primary"
            disabled={!preview.plan.canStart || !preview.plan.automaticPlan}
            onClick={start}
          >
            开始构建
          </button>
        </>
      )}
      {!preview && !showingScene && (dashboardQueue || !firstRead) && (
        <>
          {version && !previewAllPlatforms && (
            <small className="studio-action-scope">
              整轮 {versionRows.length} 个版本 ·{" "}
              {selectedCollection(roundDraft).groups?.length ?? 0} 组
            </small>
          )}
          {!firstRead && (
            <button
              onClick={() => open("save", base?.collection.title ?? c.title)}
            >
              {round ? "另存为集合" : "保存个人集合"}
            </button>
          )}
          {!round && (
            <button
              className="text-button"
              onClick={() =>
                useDraftInRound({
                  pluginName: plugin.name,
                  collection: {
                    ...(version ? selectedCollection(roundDraft) : scoped),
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
          {dashboardQueue && (
            <label className="studio-preview-scope">
              执行范围
              <select
                value={previewScope}
                onChange={(event) => {
                  const scope = event.target.value as typeof previewScope;
                  changeCreatorSettings((previous) => ({
                    ...previous,
                    previewScope: scope,
                  }));
                }}
              >
                <option value="all-platforms">全部 Builder 平台</option>
                <option value="selected-groups">已选用例组合</option>
              </select>
            </label>
          )}
          <button
            className="primary"
            disabled={
              previewAllPlatforms
                ? needsProjectRoot && !creatorSettings.projectRoot.trim()
                : !!staleMessage
            }
            onClick={reviewRound}
          >
            {automaticAvailable ? "预览整轮" : "预览执行计划"}
          </button>
        </>
      )}
    </div>
  );
  return (
    <section
      ref={region}
      className={
        "build-studio tab-" + tab + (creatorBuild ? " creator-studio" : "")
      }
      data-page="build-studio"
      data-dashboard-build={dashboardQueue || undefined}
      data-compare={showComparison}
      data-stage-progress={showProgressHeader}
      data-inspector={showInspector}
    >
      {narrowTabs}
      {showProgressHeader && progress && (
        <BuildProgressHeader progress={progress} />
      )}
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
                {round ? (creatorBuild ? "本轮配置" : "本轮工作") : "集合编辑"}
              </button>
              {round && (
                <button
                  className="new-round"
                  aria-label="新一轮测试"
                  title="新一轮测试"
                  onClick={() => open("newRound")}
                >
                  {creatorBuild ? "新一轮" : "＋"}
                </button>
              )}
            </div>
            {activeTask && (
              <button
                onClick={() =>
                  openTask({
                    pluginId: activeTask.pluginId,
                    taskId: activeTask.id,
                  })
                }
              >
                回到任务
              </button>
            )}
            {creatorSettings.retry && (
              <button
                onClick={() => {
                  if (isolatedRetry && returnToRound) {
                    returnToRound();
                    return;
                  }
                  const previous = creatorRoundBeforeRetry(chain, envPath);
                  if (!previous) {
                    setError("没有找到原队列，可在这里重新选择版本。");
                    return;
                  }
                  resetPreview();
                  draft.setDraft(previous);
                }}
              >
                返回完整队列
              </button>
            )}
            {(!creatorBuild || !round) && (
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
            )}
          </nav>
          {page === "work" && (
            <>
              {caseTargets &&
                (!creatorBuild || envPath || versionRows.length > 0) && (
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
                    readOnly={!!preview}
                    minimumRows={dashboardQueue ? 0 : 1}
                    projectLabel={
                      dashboardQueue
                        ? ({ target: row }) =>
                            row.projectPath
                              ? pathName(row.projectPath)
                              : "构建时新建 · " +
                                automaticTemplateLabel(
                                  String(
                                    row.template ??
                                      creatorSettings.defaultTemplate,
                                  ),
                                )
                        : undefined
                    }
                    choose={(id) => {
                      if (!preview) {
                        selectVersion(id);
                        return;
                      }
                      versionFocus.setDraft(id);
                      setTab("edit");
                      requestAnimationFrame(() =>
                        editor.current
                          ?.querySelector(
                            '[data-preview-target="' + CSS.escape(id) + '"]',
                          )
                          ?.scrollIntoView({ block: "nearest" }),
                      );
                    }}
                    add={openAddVersion}
                    move={moveVersion}
                    remove={() => open("removeBuildVersion")}
                  />
                )}
              {(!creatorBuild || (platformRows.length > 0 && !preview)) && (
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
              )}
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
              继续{round ? (creatorBuild ? "配置" : "本轮") : "编辑"}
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
            {(!creatorBuild || !preview) && (
              <div className="section-heading">
                <div className="studio-platform-heading">
                  <span className="studio-device">
                    <StudioIcon name="device" />
                  </span>
                  <div>
                    <h2>
                      {preview
                        ? "执行计划"
                        : (!dashboardVersion && platform?.title) ||
                          (creatorBuild ? "Creator 构建" : "准备构建用例")}
                    </h2>
                    <small>
                      {round
                        ? (!dashboardVersion && platform?.id) || chain.title
                        : "个人集合 · " + c.title}
                      {platform &&
                        !dashboardVersion &&
                        (creator ? " · Builder 配置" : " · 静态用例")}
                    </small>
                  </div>
                </div>
                {platform && !preview && (
                  <div className="toolbar">
                    <button
                      disabled={creator && !localUnits.length}
                      onClick={() => setPlatform(platform.id, false, true)}
                    >
                      {dashboardVersion
                        ? "仅保留此平台的组合"
                        : creator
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
            )}
            {version && !dashboardVersion && (!creatorBuild || !preview) && (
              <p className="hint">正在查看 {versionTitle(version.target)}</p>
            )}
            {caseProgress &&
              !dashboardVersion &&
              (!creatorBuild || !preview) && (
                <BuildProgressPanel
                  progress={caseProgress}
                  actions={
                    prepareAction ? (
                      <>
                        {!setup && (
                          <small>
                            读取实际 Builder 的平台与字段，准备阶段提交 0
                            次构建。
                          </small>
                        )}
                        {prepareAction}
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
                <button onClick={() => draft.setDraft((previous) => previous)}>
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
            {dashboardVersion && !preview && (
              <>
                <div className="toolbar creator-environment-line">
                  <small title={envPath}>
                    通过 Dashboard · {pathName(envPath)}
                  </small>
                  <button
                    className="text-button"
                    onClick={() => open("environment")}
                  >
                    更改环境
                  </button>
                  <button className="text-button" onClick={openCreatorScene}>
                    查看本版接入
                  </button>
                </div>
                <AutomaticBuildSettings
                  settings={creatorSettings}
                  current={dashboardVersion}
                  hasNewProjects={needsProjectRoot}
                  change={changeCreatorSettings}
                  editProject={() => open("automaticProject")}
                  editAgc={automaticAgc ? open : undefined}
                  projectActions={projectCreationActions}
                  prepareCases={prepareCurrentVersion}
                  preparing={preparingVersion}
                />
                {caseProgress && (preparingVersion || prep) && (
                  <BuildProgressPanel progress={caseProgress} />
                )}
              </>
            )}
            {preview?.automatic && automaticRows ? (
              <AutomaticBuildPreview
                preview={preview.plan}
                versionItems={automaticRows}
                settings={creatorSettings}
                selected={version?.id}
                canStart={preview.plan.canStart && !!preview.plan.automaticPlan}
                adjust={(id) => {
                  selectVersion(id);
                  requestAnimationFrame(() =>
                    editor.current
                      ?.querySelector<HTMLButtonElement>(
                        "[data-version-project]",
                      )
                      ?.focus(),
                  );
                }}
              />
            ) : preview ? (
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
                startLabel={automaticAvailable ? "开始构建" : undefined}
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
                {!progress && !dashboardVersion && prepareAction && (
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
                  platform &&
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
        <aside className="studio-inspector" hidden={!showInspector}>
          <div className="studio-inspector-scroll">
            {(!dashboardVersion || showingScene || preview?.versioned) && (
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
            )}
            {!showingScene && !dashboardVersion && !preview?.versioned && (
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
                {!((firstRead || version) && setup === "project") &&
                  projectCreationActions && (
                    <div className="toolbar">{projectCreationActions}</div>
                  )}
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
                  targetItemId={version?.id}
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
                  openTask={(t, versionItemId) =>
                    openTask(
                      { pluginId: t.pluginId, taskId: t.id },
                      versionItemId,
                    )
                  }
                />
                {dashboard &&
                  (!dashboardQueue || !activeTask) &&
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
                      编排接入队列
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
            ) : !preview?.automatic ? (
              <>
                {materialAvailable &&
                  !preview &&
                  (!dashboardVersion || !!target.projectPath) && (
                    <button
                      className="studio-material-entry studio-strip"
                      onClick={() => open("materials")}
                    >
                      <StudioIcon name="materials" />
                      {automaticAgc ? "Android 工具路径" : "材料与工具"}
                      {!automaticAgc && (
                        <small>
                          {target.agcServiceConfigPath || target.materialsPath
                            ? "已选文件"
                            : "按需配置"}{" "}
                          ›
                        </small>
                      )}
                    </button>
                  )}
                {(showVersionCombinations || manageCollections) && (
                  <div className="studio-scope-head">
                    {showVersionCombinations && (
                      <h3>
                        {dashboardVersion
                          ? "此版本组合"
                          : version
                            ? "此版本清单"
                            : round
                              ? "本轮清单"
                              : "集合草稿"}
                      </h3>
                    )}
                    <div>
                      {showVersionCombinations && (
                        <small>
                          {selected.length} / {units.length} 组
                        </small>
                      )}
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
                      {manageCollections && (
                        <button
                          className="text-button"
                          onClick={() => switchPage("library")}
                        >
                          管理个人集合
                        </button>
                      )}
                    </div>
                  </div>
                )}
                {!creator && (
                  <p className="hint">
                    所选组将在 {chosenPlatforms.length}{" "}
                    个所选平台展开，次数以执行器预览为准。
                  </p>
                )}
                {showVersionCombinations && (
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
                )}
                {showVersionCombinations && !units.length && (
                  <p className="hint">从目录选入本轮组合。</p>
                )}
              </>
            ) : null}
          </div>
          {!creatorBuild && actions}
        </aside>
        {creatorBuild &&
          page === "work" &&
          (showingScene ||
            preview ||
            (dashboardQueue && !showComparison) ||
            (!firstRead && !showComparison)) &&
          actions}
      </fieldset>
      {!creatorBuild && (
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
      )}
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
      {modal === "automaticProject" && dashboardVersion && (
        <AutomaticProjectEditor
          row={dashboardVersion}
          defaultTemplate={creatorSettings.defaultTemplate}
          close={() => setModal(null)}
          save={(row) => {
            const next = { ...data.target };
            delete next.projectPath;
            delete next.template;
            changeTarget({
              ...next,
              ...(row.projectPath && { projectPath: row.projectPath }),
              ...(row.template && { template: row.template }),
            });
            setModal(null);
          }}
        />
      )}
      {modal === "removeBuildVersion" &&
        version &&
        caseTargets &&
        versionRows.length > (dashboardQueue ? 0 : 1) && (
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
                        remaining.length
                          ? previous
                          : {
                              ...previous,
                              target: {
                                launchMode: "dashboard",
                                dashboardPath: envPath,
                              },
                            },
                        caseTargets,
                        remaining.map((row) => row.target),
                      ),
                    );
                    selectVersion(remaining[0]?.id ?? "");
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
            apply={changeEnvironment}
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
      {modal === "createProject" && (installation || creationRecovery) && (
        <BuildProjectCreation
          installation={installation}
          roundId={c.id}
          targetItemId={version?.id}
          originalProjectPath={versionValue(data.target.projectPath)}
          defaultTemplate={
            target.template === "gi" || target.template === "hello-world"
              ? target.template
              : creatorSettings.defaultTemplate
          }
          defaultParentDirectory={creatorSettings.projectRoot}
          recovery={creationRecovery}
          record={projectCreations.record}
          useProject={useCreatedProject}
          close={() => setModal(null)}
        />
      )}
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
                "creationReceiptId",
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
      {(modal === "roundAgc" || modal === "versionAgc") &&
        automaticAgc &&
        dashboardVersion && (
          <AutomaticAgcDialog
            settings={creatorSettings}
            row={modal === "versionAgc" ? dashboardVersion : undefined}
            close={() => setModal(null)}
            save={(material) => {
              const itemId =
                modal === "versionAgc"
                  ? dashboardVersion.versionItemId
                  : undefined;
              resetPreview();
              draft.setDraft((previous) =>
                setAgcMaterial(previous, itemId, material),
              );
              setModal(null);
            }}
          />
        )}
      {modal === "materials" && (
        <BuildMaterials
          pluginId={plugin.id}
          chain={chain}
          target={target}
          toolsOnly={automaticAgc}
          change={(next) => {
            if (!dashboardVersion) {
              changeTarget(next);
              return;
            }
            resetPreview();
            draft.setDraft((previous) =>
              setAgcMaterial(previous, dashboardVersion.versionItemId, {
                agcServiceConfigPath: versionValue(next.agcServiceConfigPath),
                replaceAgcServiceConfig: next.replaceAgcServiceConfig === true,
              }),
            );
          }}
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
              if (!sameCreatorTarget(baseTarget, nextTarget))
                delete nextTarget.creationReceiptId;
              setScene(false);
              setEditQueue(false);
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
