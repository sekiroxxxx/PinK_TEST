import { mkdir, readdir, readFile, realpath, stat } from "node:fs/promises";
import { dirname, resolve, join, relative, isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  collectionMembers,
  pluginSchema,
  prepareCasesRequestSchema,
  prepareCasesResultSchema,
  previewSchema,
  requestSchema,
  setupActionRequestSchema,
  setupActionResultSchema,
  taskActionRequestSchema,
  taskActionSchema,
  taskSchema,
  taskRefSchema,
  recordSchema,
  type AutomationPlugin,
  type PluginDescriptor,
  type TaskRequest,
  type TaskRef,
  type AutomationRecord,
  type AutomationTask,
  type TaskDetail,
} from "@qa/automation-contracts";
import { readJson, atomicWrite, json } from "../files.js";
import {
  accountResults,
  hasFinalReport,
  confirmedScope,
  receiptSchema,
  sameConfirmedScope,
  validateGroupPlan,
  type ConfirmedScope,
  type ScopeReceipt,
} from "./result-accounting.js";

import { discoveryFileIssues } from "./automatic-accounting.js";

export class PluginHost {
  private plugins = new Map<string, AutomationPlugin>();
  private descriptors: PluginDescriptor[] = [];
  private errors: string[] = [];
  private directories = new Map<string, string>();
  // Control is scoped to a start acknowledged by this host instance. Disk
  // snapshots remain readable across restarts, but cannot grant control.
  private startedRequests = new Map<string, string>();
  private pendingStarts = 0;
  private receipts = new Map<string, ScopeReceipt>();
  private attachedPlans = new Map<string, string>();
  // List polls frequently. Finished records may contain large case snapshots and logs;
  // cache only the checked task summary until the record or local confirmation changes.
  private finishedSummaries = new Map<
    string,
    { stamp: string; receipt?: ScopeReceipt; task: AutomationTask }
  >();
  private previews = new Map<
    string,
    {
      requestId: string;
      chainId: string;
      collectionId: string;
      canStart: boolean;
      scope?: ConfirmedScope;
    }
  >();
  constructor(
    private readonly options: {
      pluginsDirectory: string;
      outputDirectory: string;
      dataDirectory: string;
      nodePath: string;
      outputDirectories?: string[];
    },
  ) {}
  async load() {
    this.descriptors = [];
    this.errors = [];
    const entries = await readdir(this.options.pluginsDirectory, {
      withFileTypes: true,
    }).catch((e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT") return [];
      this.errors.push("插件目录无法读取：" + e.message);
      return [];
    });
    for (const entry of entries
      .filter((e) => e.isDirectory())
      .sort((a, b) => a.name.localeCompare(b.name))) {
      try {
        const root = await realpath(
          join(this.options.pluginsDirectory, entry.name),
        );
        const manifestPath = join(root, "qa-plugin.json");
        try {
          await stat(manifestPath);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
          throw e;
        }
        const manifest = z
          .object({
            id: z.string().regex(/^[a-zA-Z0-9][\w.-]{0,199}$/),
            entry: z.string().min(1),
          })
          .parse(await readJson(manifestPath));
        const file = await realpath(resolve(root, manifest.entry));
        const rel = relative(root, file);
        if (!rel || rel.startsWith("..") || isAbsolute(rel))
          throw new Error("插件入口必须位于插件包内");
        const module = await import(pathToFileURL(file).href);
        if (typeof module.createPlugin !== "function")
          throw new Error("缺少 createPlugin 入口");
        const plugin: AutomationPlugin = await module.createPlugin({
          dataDirectory: join(this.options.dataDirectory, manifest.id),
          outputDirectory: join(this.options.outputDirectory, manifest.id),
          nodePath: this.options.nodePath,
        });
        if (
          ![
            "describe",
            "preview",
            "start",
            "list",
            "detail",
            "stop",
            "shutdown",
          ].every(
            (k) =>
              typeof (plugin as unknown as Record<string, unknown>)[k] ===
              "function",
          )
        )
          throw new Error("插件接口不完整");
        const descriptor = pluginSchema.parse(await plugin.describe());
        if (
          descriptor.chains.some((c) => c.supportsPrepareCases) &&
          typeof plugin.prepareCases !== "function"
        )
          throw new Error("链路声明可准备用例，但插件缺少 prepareCases");
        if (
          descriptor.chains.some((c) => c.setupActions?.length) &&
          !plugin.setupAction
        )
          throw new Error("插件缺少已声明的准备操作接口");
        if (descriptor.id !== manifest.id || this.plugins.has(descriptor.id))
          throw new Error("插件身份不匹配或重复");
        this.plugins.set(descriptor.id, plugin);
        this.descriptors.push(descriptor);
      } catch (e) {
        this.errors.push(
          entry.name + "：" + (e instanceof Error ? e.message : String(e)),
        );
      }
    }
    return this.catalog();
  }
  catalog() {
    return {
      plugins: structuredClone(this.descriptors),
      errors: [...this.errors],
    };
  }
  private plugin(id: string) {
    const value = this.plugins.get(id);
    if (!value) throw new Error("执行器未接入；已有归档仍可查看");
    return value;
  }
  private directory(ref: TaskRef) {
    const value = taskRefSchema.parse(ref);
    return (
      this.directories.get(value.pluginId + ":" + value.taskId) ||
      join(this.options.outputDirectory, value.pluginId, value.taskId)
    );
  }
  private verify(task: AutomationTask, pluginId: string, taskId = task.id) {
    if (task.pluginId !== pluginId || task.id !== taskId)
      throw new Error("任务不属于本次请求的执行器或轮次");
    return task;
  }
  private receiptPath(ref: TaskRef) {
    return join(
      this.options.dataDirectory,
      ".confirmed-scopes",
      ref.pluginId,
      ref.taskId + ".json",
    );
  }
  private async reconcile(
    task: AutomationTask,
    record?: AutomationRecord,
    directory = this.directory({ pluginId: task.pluginId, taskId: task.id }),
  ): Promise<AutomationTask> {
    if (!hasFinalReport(task)) {
      const receipt = this.receipts.get(task.pluginId + ":" + task.id);
      const issues = receipt?.scope.automaticPlan
        ? await discoveryFileIssues(directory, task, receipt.scope, true, false)
        : [];
      return accountResults(
        task,
        receipt?.scope,
        issues.join("；") || undefined,
      );
    }
    const project = async (scope?: ConfirmedScope, issue?: string) => {
      const issues = issue ? [issue] : [];
      if (scope?.automaticPlan) {
        const local = this.receipts.has(task.pluginId + ":" + task.id);
        issues.push(
          ...(await discoveryFileIssues(directory, task, scope, local, true)),
        );
        if (record && !record.preview.canStart)
          issues.push("归档中的自动预览未确认可开始");
      } else if (task.requestedTarget.buildMode === "automatic" && !scope) {
        issues.push("自动构建缺少已确认的全平台计划");
      }
      const attached = record?.task;
      if (attached && !isDeepStrictEqual(task, attached)) {
        if (
          attached.requestId !== task.requestId ||
          attached.pluginVersion !== task.pluginVersion ||
          attached.chainId !== task.chainId ||
          attached.collectionId !== task.collectionId
        )
          issues.push("随附归档与当前执行结果的轮次身份不一致");
        else if (!hasFinalReport(attached))
          issues.push("随附归档尚未报告本轮终态");
        else {
          if (
            scope?.automaticPlan &&
            !isDeepStrictEqual(task.discoveries, attached.discoveries)
          )
            issues.push("随附归档的平台发现清单与本轮结果不一致");
          const audited = accountResults(attached, scope);
          if (audited !== attached)
            issues.push(
              "随附归档结果不完整：" +
                audited.errors.slice(attached.errors.length).join("；"),
            );
        }
      }
      return accountResults(task, scope, issues.join("；") || undefined);
    };
    const key = task.pluginId + ":" + task.id;
    let receipt = this.receipts.get(key);
    if (!receipt) {
      try {
        receipt = receiptSchema.parse(
          await readJson(
            this.receiptPath({ pluginId: task.pluginId, taskId: task.id }),
          ),
        );
        this.receipts.set(key, receipt);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT")
          return project(undefined, "本轮确认范围凭据无法读取：" + String(e));
      }
    }
    if (receipt) {
      const { scope } = receipt;
      const mismatch =
        receipt.taskId !== task.id ||
        receipt.requestId !== task.requestId ||
        receipt.chainId !== task.chainId ||
        receipt.collectionId !== task.collectionId ||
        receipt.pluginVersion !== task.pluginVersion ||
        receipt.pluginId !== task.pluginId ||
        (record && receipt.previewId !== record.preview.id);
      if (mismatch)
        return project(scope, "本轮结果与宿主已确认的轮次身份不一致");
      if (record) {
        try {
          validateGroupPlan(
            record.request,
            record.preview,
            record.task.caseTargets,
          );
          const saved = confirmedScope(
            record.request,
            record.preview,
            !!task.targetQueue,
            record.task.caseTargets,
          );
          if (!sameConfirmedScope(scope, saved))
            return project(scope, "归档中的执行范围与宿主已确认的计划不一致");
        } catch (error) {
          return project(scope, "归档确认范围无效：" + String(error));
        }
      }
      return project(scope);
    }
    if (!record) return task;
    try {
      validateGroupPlan(
        record.request,
        record.preview,
        record.task.caseTargets,
      );
      return project(
        confirmedScope(
          record.request,
          record.preview,
          !!task.targetQueue,
          record.task.caseTargets,
        ),
      );
    } catch (e) {
      return project(undefined, "归档确认范围无效：" + String(e));
    }
  }
  private async archivedTask(directory: string): Promise<AutomationTask> {
    const recordFile = join(directory, "record.json");
    let recordTask: AutomationTask | undefined, archiveError: unknown;
    try {
      const info = await stat(recordFile);
      const stamp = [info.ino, info.mtimeMs, info.ctimeMs, info.size].join(":");
      const cached = this.finishedSummaries.get(directory);
      if (
        cached?.stamp === stamp &&
        cached.task.requestedTarget.buildMode !== "automatic" &&
        cached.receipt ===
          this.receipts.get(cached.task.pluginId + ":" + cached.task.id)
      )
        return structuredClone(cached.task);
      const record = recordSchema.parse(await readJson(recordFile));
      recordTask = record.task;
      if (hasFinalReport(recordTask)) {
        const task = await this.reconcile(recordTask, record, directory);
        this.finishedSummaries.set(directory, {
          stamp,
          receipt: this.receipts.get(task.pluginId + ":" + task.id),
          task,
        });
        return structuredClone(task);
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") archiveError = e;
    }
    this.finishedSummaries.delete(directory);
    try {
      const task = taskSchema.parse(
        await readJson(join(directory, "task.json")),
      );
      if (recordTask) this.verify(recordTask, task.pluginId, task.id);
      if (archiveError)
        task.errors.push("归档读取失败：" + String(archiveError));
      return this.reconcile(task, undefined, directory);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") {
        if (archiveError) throw archiveError;
        if (recordTask) return recordTask;
      }
      throw e;
    }
  }
  private chain(pluginId: string, chainId: string) {
    return this.descriptors
      .find((p) => p.id === pluginId)
      ?.chains.find((c) => c.id === chainId);
  }
  async prepareCases(pluginId: string, input: unknown) {
    const request = prepareCasesRequestSchema.parse(input);
    const plugin = this.plugin(pluginId);
    const chain = this.chain(pluginId, request.chainId);
    if (!chain?.supportsPrepareCases || !plugin.prepareCases)
      throw new Error("当前链路不支持动态准备用例");
    if (request.targetItemId && !chain.caseTargets)
      throw new Error("当前链路未声明按目标项准备用例");
    if (chain.caseTargets) {
      if (Object.hasOwn(request.target, chain.caseTargets.itemsKey))
        throw new Error("请逐项目标准备用例");
      const rowId = request.target[chain.caseTargets.itemIdKey];
      if (rowId !== undefined && rowId !== request.targetItemId)
        throw new Error("准备请求与目标项编号不一致");
    }
    const { targetItemId, requestId } = request;
    const result = prepareCasesResultSchema.parse(
      await plugin.prepareCases(request),
    );
    if (result.targetItemId !== targetItemId || result.requestId !== requestId)
      throw new Error("准备回报与发起的目标项或请求编号不一致");
    return result;
  }
  async setupAction(pluginId: string, input: unknown) {
    const request = setupActionRequestSchema.parse(input);
    const plugin = this.plugin(pluginId);
    if (
      !plugin.setupAction ||
      !this.chain(pluginId, request.chainId)?.setupActions?.some(
        (a) => a.id === request.actionId,
      )
    )
      throw new Error("该链路未提供此操作");
    return setupActionResultSchema.parse(await plugin.setupAction(request));
  }
  private owns(task: AutomationTask) {
    return (
      this.startedRequests.get(task.pluginId + ":" + task.id) === task.requestId
    );
  }
  private observed(task: AutomationTask): AutomationTask {
    if (hasFinalReport(task) || this.owns(task)) return task;
    return {
      ...task,
      lifecycle: "unknown",
      outcome: ["running", "pending"].includes(task.outcome)
        ? "unknown"
        : task.outcome,
      phase: { id: "unconfirmed", label: "当前执行状态待确认" },
      errors: [...task.errors, "仅显示上次记录，当前宿主未持有这轮任务。"],
    };
  }
  async preview(pluginId: string, input: TaskRequest) {
    const request = requestSchema.parse(input);
    if (
      request.collection.pluginId !== pluginId ||
      request.collection.chainId !== request.chainId
    )
      throw new Error("用例集合归属不匹配");
    const chain = this.chain(pluginId, request.chainId);
    if (
      request.collection.groups !== undefined &&
      !chain?.supportsExecutionGroups
    )
      throw new Error("该链路不支持显式编组");
    if (
      chain?.supportsPrepareCases &&
      collectionMembers(request.collection).some(
        (m) => !m.caseRevision && !chain.cases.some((c) => c.id === m.caseId),
      )
    )
      throw new Error("动态成员缺少用例修订及对应定义快照");
    const automatic = request.target.buildMode === "automatic";
    if (automatic && (!chain?.supportsAutomaticBuild || !chain.caseTargets))
      throw new Error("当前链路未声明自动全平台构建");
    if (request.targetDefinitions && !chain?.caseTargets)
      throw new Error("当前链路未声明多目标用例能力");
    if (
      chain?.caseTargets &&
      Object.hasOwn(request.target, chain.caseTargets.itemsKey) &&
      !automatic &&
      !request.targetDefinitions
    )
      throw new Error("多目标请求缺少按项定义");
    const preview = previewSchema.parse(
      await this.plugin(pluginId).preview(structuredClone(request)),
    );
    if (
      preview.pluginId !== pluginId ||
      preview.requestId !== request.requestId ||
      preview.chainId !== request.chainId
    )
      throw new Error("预览不属于本次请求");
    validateGroupPlan(request, preview, chain?.caseTargets);
    this.previews.set(pluginId + ":" + preview.id, {
      requestId: request.requestId,
      collectionId: request.collection.id,
      chainId: request.chainId,
      canStart: preview.canStart,
      scope: confirmedScope(
        request,
        preview,
        !!chain?.targetQueue,
        chain?.caseTargets,
      ),
    });
    return preview;
  }
  async start(pluginId: string, previewId: string) {
    const expected = this.previews.get(pluginId + ":" + previewId);
    if (!expected) throw new Error("请先取得当前执行器的计划预览");
    if (!expected.canStart) throw new Error("执行器未允许开始此计划");
    // A dispatched start cannot be repeated with the same token, even if its reply is lost.
    this.previews.delete(pluginId + ":" + previewId);
    this.pendingStarts++;
    try {
      const task = this.verify(
        taskSchema.parse(await this.plugin(pluginId).start(previewId)),
        pluginId,
      );
      if (
        task.requestId !== expected.requestId ||
        task.chainId !== expected.chainId ||
        task.collectionId !== expected.collectionId
      )
        throw new Error("启动结果与本次预览身份不一致");
      this.startedRequests.set(pluginId + ":" + task.id, task.requestId);
      if (expected.scope) {
        const receipt: ScopeReceipt = {
          pluginId,
          pluginVersion: task.pluginVersion,
          collectionId: task.collectionId,
          taskId: task.id,
          requestId: task.requestId,
          chainId: task.chainId,
          previewId,
          scope: expected.scope,
        };
        this.receipts.set(pluginId + ":" + task.id, receipt);
        try {
          await atomicWrite(
            this.receiptPath({ pluginId, taskId: task.id }),
            json(receipt),
          );
        } catch (e) {
          task.errors.push(
            "已发起本轮任务，确认范围凭据保存失败：" + String(e),
          );
        }
      }
      return this.reconcile(task);
    } finally {
      this.pendingStarts--;
    }
  }
  private async readBackendTasks() {
    const tasks: AutomationTask[] = [];
    const errors: string[] = [];
    for (const [pluginId, plugin] of this.plugins) {
      try {
        for (const raw of await plugin.list())
          tasks.push(this.verify(taskSchema.parse(raw), pluginId));
      } catch (e) {
        errors.push(pluginId + "：" + String(e));
      }
    }
    return { tasks, errors };
  }
  async assertCanChangeSettings() {
    const { tasks, errors } = await this.readBackendTasks();
    if (errors.length)
      throw new Error(
        "无法确认执行器的任务状态，未修改设置：" + errors.join("；"),
      );
    if (
      this.pendingStarts ||
      tasks.some((task) => this.owns(task) && task.lifecycle !== "finished")
    )
      throw new Error("请等待执行任务收尾后再修改设置");
  }
  async list(source?: "archive") {
    const tasks = new Map<string, AutomationTask>();
    const errors = [...this.errors];
    async function historyEntries(directory: string) {
      try {
        return await readdir(directory, { withFileTypes: true });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT")
          errors.push("历史目录无法读取：" + directory + "：" + String(e));
        return [];
      }
    }
    for (const outputRoot of new Set([
      this.options.outputDirectory,
      ...(this.options.outputDirectories || []),
    ])) {
      const dirs = await historyEntries(outputRoot);
      for (const dir of dirs.filter((e) => e.isDirectory())) {
        const runs = await historyEntries(join(outputRoot, dir.name));
        for (const run of runs.filter((e) => e.isDirectory())) {
          try {
            const task = await this.archivedTask(
              join(outputRoot, dir.name, run.name),
            );
            this.verify(task, dir.name, run.name);
            const key = task.pluginId + ":" + task.id,
              directory = join(outputRoot, dir.name, run.name);
            if (
              this.directories.has(key) &&
              this.directories.get(key) !== directory
            )
              throw new Error("多个输出目录包含同一轮任务：" + key);
            this.directories.set(key, directory);
            tasks.set(key, this.observed(task));
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== "ENOENT")
              errors.push(`${dir.name}/${run.name}：${String(e)}`);
          }
        }
      }
    }
    const result = () => ({
      tasks: [...tasks.values()].sort((a, b) =>
        b.startedAt.localeCompare(a.startedAt),
      ),
      errors,
    });
    if (source === "archive") return result();
    const backend = await this.readBackendTasks();
    for (const task of backend.tasks) {
      const key = task.pluginId + ":" + task.id,
        archived = tasks.get(key);
      if (
        archived?.lifecycle === "finished" &&
        archived.requestId === task.requestId &&
        this.finishedSummaries.has(this.directories.get(key)!)
      )
        continue;
      let summary = await this.reconcile(task);
      if (
        task.lifecycle === "finished" &&
        summary.phase.id !== "incomplete-results" &&
        (this.receipts.has(key) ||
          task.groups !== undefined ||
          this.attachedPlans.get(key) === task.requestId)
      ) {
        // No finished record on disk: the plugin may be the only source of
        // a differently truncated attached export. Never recurse via detail().
        try {
          const detail = await this.readPluginDetail(
            { pluginId: task.pluginId, taskId: task.id },
            this.plugin(task.pluginId),
          );
          if (
            detail.task.requestId !== task.requestId ||
            detail.task.chainId !== task.chainId ||
            detail.task.collectionId !== task.collectionId ||
            detail.task.pluginVersion !== task.pluginVersion
          )
            throw new Error("详情与列表中的任务身份不一致");
          if (detail.task.phase.id === "incomplete-results")
            summary = {
              ...summary,
              phase: detail.task.phase,
              outcome:
                summary.outcome === "passed" ? "unknown" : summary.outcome,
              errors: [...new Set([...summary.errors, ...detail.task.errors])],
            };
        } catch (e) {
          summary = accountResults(
            summary,
            undefined,
            "随附详情无法核对：" + String(e),
          );
        }
      }
      tasks.set(key, this.observed(summary));
    }
    errors.push(...backend.errors);
    return result();
  }
  async detail(ref: TaskRef): Promise<TaskDetail> {
    ref = taskRefSchema.parse(ref);
    const key = ref.pluginId + ":" + ref.taskId;
    if (!this.directories.has(key) && !this.startedRequests.has(key))
      await this.list("archive");
    let archiveError = "";
    let archiveFailure: unknown;
    // Finished archives are read directly, independent of installed plugin code.
    try {
      const record = recordSchema.parse(
        await readJson(join(this.directory(ref), "record.json")),
      );
      this.verify(record.task, ref.pluginId, ref.taskId);
      if (hasFinalReport(record.task))
        return {
          task: await this.reconcile(record.task, record),
          record,
          logs: record.logs,
        };
      if (!this.owns(record.task))
        return {
          task: this.observed(record.task),
          record,
          logs: record.logs,
        };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
        archiveFailure = e;
        archiveError = "归档读取失败：" + String(e);
      }
    }
    const plugin = this.plugins.get(ref.pluginId);
    if (!this.startedRequests.has(ref.pluginId + ":" + ref.taskId)) {
      try {
        const task = this.verify(
          taskSchema.parse(
            await readJson(join(this.directory(ref), "task.json")),
          ),
          ref.pluginId,
          ref.taskId,
        );
        if (archiveError) task.errors.push(archiveError);
        return { task: this.observed(await this.reconcile(task)), logs: "" };
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
        if (!plugin) throw archiveFailure ?? e;
      }
    }
    if (!plugin) throw new Error("执行器未接入");
    return this.readPluginDetail(ref, plugin, archiveError);
  }
  private async readPluginDetail(
    ref: TaskRef,
    plugin: AutomationPlugin,
    archiveError = "",
  ): Promise<TaskDetail> {
    const detail = await plugin.detail(ref.taskId);
    const task = this.verify(
      taskSchema.parse(detail.task),
      ref.pluginId,
      ref.taskId,
    );
    if (archiveError) task.errors.push(archiveError);
    let record: AutomationRecord | undefined;
    if (detail.record) {
      record = recordSchema.parse(detail.record);
      this.verify(record.task, ref.pluginId, ref.taskId);
      if (
        task.lifecycle === "finished" &&
        (record.preview.expectedItems ||
          record.request.collection.groups ||
          confirmedScope(
            record.request,
            record.preview,
            !!task.targetQueue,
            record.task.caseTargets,
          ))
      )
        this.attachedPlans.set(ref.pluginId + ":" + ref.taskId, task.requestId);
    }
    const actions =
      this.owns(task) && !hasFinalReport(task) && plugin.taskAction
        ? taskActionSchema.array().parse(detail.actions ?? [])
        : [];
    return {
      task: this.observed(await this.reconcile(task, record)),
      record,
      logs: detail.logs,
      actions,
    };
  }
  async taskAction(ref: TaskRef, input: unknown) {
    ref = taskRefSchema.parse(ref);
    const request = taskActionRequestSchema.parse(input);
    const plugin = this.plugin(ref.pluginId);
    if (
      !plugin.taskAction ||
      !this.startedRequests.has(ref.pluginId + ":" + ref.taskId)
    )
      throw new Error("当前宿主未持有可操作的任务");
    // The executor atomically rechecks action availability and handles duplicate
    // request IDs. A previously rendered button is never an execution grant.
    await plugin.taskAction(ref.taskId, request);
  }
  async stop(ref: TaskRef) {
    ref = taskRefSchema.parse(ref);
    if (!this.startedRequests.has(ref.pluginId + ":" + ref.taskId))
      throw new Error("当前宿主未持有这轮任务，不能停止");
    await this.plugin(ref.pluginId).stop(ref.taskId);
  }
  async importRecord(input: unknown) {
    const record = recordSchema.parse(input);
    const existing = await this.list();
    const ref = { pluginId: record.task.pluginId, taskId: record.task.id },
      directory = this.directory(ref);
    if (
      existing.tasks.some(
        (task) => task.pluginId === ref.pluginId && task.id === ref.taskId,
      )
    )
      throw new Error("已有同编号任务，未替换原记录");
    await mkdir(dirname(directory), { recursive: true });
    try {
      // Reserve a new run directory; even an incomplete existing archive is owned elsewhere.
      await mkdir(directory);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST")
        throw new Error("已有同编号任务目录，未替换原记录");
      throw e;
    }
    await atomicWrite(join(directory, "record.json"), json(record));
    await atomicWrite(join(directory, "task.json"), json(record.task));
  }
  async artifact(ref: TaskRef, artifactId: string) {
    const detail = await this.detail(ref);
    const artifact = detail.record?.artifacts.find((a) => a.id === artifactId);
    if (!artifact?.path) throw new Error(artifact?.error || "本轮没有该文件");
    const root = await realpath(this.directory(ref)),
      path = await realpath(resolve(root, artifact.path)),
      rel = relative(root, path);
    if (!rel || rel.startsWith("..") || isAbsolute(rel))
      throw new Error("文件不在本轮归档目录内");
    if ((await stat(path)).size > 32 * 1024 * 1024)
      throw new Error("文件过大，请从本轮目录查看");
    return readFile(path, "utf8");
  }
  runDirectory(ref: TaskRef) {
    return this.directory(ref);
  }
  async shutdown() {
    await Promise.all([...this.plugins.values()].map((p) => p.shutdown()));
  }
}
