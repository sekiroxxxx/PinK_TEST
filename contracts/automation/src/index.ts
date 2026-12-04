import { z } from "zod";

export type ParameterSchema = {
  type?: string;
  title?: string;
  description?: string;
  format?: string;
  enumLabels?: Record<string, string>;
  const?: unknown;
  enum?: unknown[];
  oneOf?: ParameterSchema[];
  properties?: Record<string, ParameterSchema>;
  additionalProperties?: boolean | ParameterSchema;
  items?: ParameterSchema;
  required?: string[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  pattern?: string;
  "x-reference"?: string;
};
const id = z.string().regex(/^[a-zA-Z0-9][\w.-]{0,199}$/);
const text = z.string();
const values = z.record(z.string(), z.unknown());
const schema = values as z.ZodType<ParameterSchema>;
export const caseSchema = z.object({
  id,
  title: text,
  summary: text,
  revision: text,
  parameters: schema,
  fieldGroups: z
    .array(z.object({ title: text, fieldIds: z.array(text) }))
    .optional(),
  groupScopes: z.array(z.object({ id, title: text.min(1) })).optional(),
  defaults: values,
  steps: z.array(z.object({ title: text, action: text, expected: text })),
  platforms: z.array(text).optional(),
  source: z.object({ kind: z.literal("prepared"), context: values }).optional(),
});
export type CaseDefinition = z.infer<typeof caseSchema>;
export const prepareCasesRequestSchema = z.object({
  chainId: id,
  target: values,
});
export type PrepareCasesRequest = z.infer<typeof prepareCasesRequestSchema>;
export const prepareCasesResultSchema = z
  .object({
    status: z.enum(["ready", "partial", "failed"]),
    actualTarget: values.optional(),
    definitions: z.array(caseSchema),
    diagnostics: z.array(
      z.object({
        targetId: text.optional(),
        status: z.enum(["blocked", "not-applicable", "unknown"]),
        reason: text.min(1),
      }),
    ),
  })
  .superRefine((result, ctx) => {
    if (
      new Set(result.definitions.map((d) => d.id)).size !==
      result.definitions.length
    )
      ctx.addIssue({ code: "custom", message: "准备用例含重复编号" });
    if (result.status !== "ready" && !result.diagnostics.length)
      ctx.addIssue({ code: "custom", message: "准备未完成时需要给出原因" });
  });
export type PrepareCasesResult = z.infer<typeof prepareCasesResultSchema>;
export const memberSchema = z.object({
  instanceId: id,
  caseId: id,
  caseRevision: text.min(1).optional(),
  parameters: values,
});
export type CollectionMember = z.infer<typeof memberSchema>;
const executionGroupSchema = z.object({
  groupId: id,
  title: text.min(1),
  scopeId: id.optional(),
  members: z.array(memberSchema),
});
export type ExecutionGroup = z.infer<typeof executionGroupSchema>;
export function collectionMembers(collection: {
  cases: CollectionMember[];
  groups?: ExecutionGroup[];
}): CollectionMember[] {
  return (
    collection.groups?.flatMap((group) => group.members) ?? collection.cases
  );
}
export const collectionSchema = z
  .object({
    id,
    title: text.min(1),
    pluginId: id,
    chainId: id,
    revision: text,
    cases: z.array(memberSchema),
    groups: z.array(executionGroupSchema).optional(),
  })
  .superRefine((collection, ctx) => {
    if (collection.groups !== undefined) {
      if (collection.cases.length)
        ctx.addIssue({
          code: "custom",
          path: ["cases"],
          message: "编组集合仅在组内保存成员",
        });
      const groupIds = collection.groups.map((group) => group.groupId);
      if (new Set(groupIds).size !== groupIds.length)
        ctx.addIssue({
          code: "custom",
          path: ["groups"],
          message: "组合编号重复",
        });
    }
    const members = collectionMembers(collection);
    if (new Set(members.map((m) => m.instanceId)).size !== members.length)
      ctx.addIssue({ code: "custom", message: "集合内的成员实例编号重复" });
  });
export type Collection = z.infer<typeof collectionSchema>;
const queueDescriptorSchema = z.object({
  itemsKey: id,
  itemIdKey: id,
  resultFields: z
    .array(
      z.object({
        key: id,
        title: text,
        labels: z.record(text, text).optional(),
      }),
    )
    .optional(),
});
export type TargetQueue = z.infer<typeof queueDescriptorSchema>;
export const setupActionRequestSchema = z.object({
  chainId: id,
  actionId: id,
  input: values,
});
export const setupActionResultSchema = z.object({
  message: text,
  items: z.array(z.object({ title: text, values })).optional(),
});
export type SetupActionRequest = z.infer<typeof setupActionRequestSchema>;
export type SetupActionResult = z.infer<typeof setupActionResultSchema>;
export const taskActionRequestSchema = z.object({
  requestId: id,
  actionId: id,
  targetId: id.optional(),
});
export type TaskActionRequest = z.infer<typeof taskActionRequestSchema>;
export const taskActionSchema = z.object({
  id,
  title: text,
  targetId: id.optional(),
});
export const pluginSchema = z.object({
  kind: z.literal("qa-automation-plugin"),
  protocolVersion: z.literal(1),
  id,
  name: text,
  version: text,
  chains: z.array(
    z.object({
      id,
      title: text,
      description: text,
      revision: text,
      selectionMode: z.enum(["cases", "target"]),
      supportsPrepareCases: z.boolean().optional(),
      supportsExecutionGroups: z.boolean().optional(),
      targetQueue: queueDescriptorSchema.optional(),
      setupActions: z
        .array(z.object({ id, title: text, inputSchema: schema }))
        .optional(),
      targetSchema: schema,
      targetDefaults: values,
      cases: z.array(caseSchema),
      presets: z.array(collectionSchema),
    }),
  ),
});
export type PluginDescriptor = z.infer<typeof pluginSchema>;
export const requestSchema = z
  .object({
    requestId: id,
    title: text.min(1),
    chainId: id,
    target: values,
    collection: collectionSchema,
    definitions: z.array(caseSchema).optional(),
  })
  .superRefine((request, ctx) => {
    const members = collectionMembers(request.collection);
    const definitions = request.definitions ?? [];
    const byId = new Map(definitions.map((d) => [d.id, d]));
    if (byId.size !== definitions.length)
      ctx.addIssue({ code: "custom", message: "定义快照编号重复" });
    for (const member of members) {
      const snapshot = byId.get(member.caseId);
      if (
        (member.caseRevision !== undefined || snapshot) &&
        (!snapshot || snapshot.revision !== member.caseRevision)
      )
        ctx.addIssue({
          code: "custom",
          message: "成员与定义快照修订不一致：" + member.caseId,
        });
    }
    if (definitions.some((d) => !members.some((m) => m.caseId === d.id)))
      ctx.addIssue({ code: "custom", message: "请求中含未选用的定义快照" });
  });
export type TaskRequest = z.infer<typeof requestSchema>;
const previewStatus = z.enum(["ready", "blocked", "not-applicable", "pending"]);
const submissionCount = z.number().int().nonnegative().nullable();
const expectedItemSchema = z.object({
  id,
  groupId: id.optional(),
  instanceId: id.optional(),
  title: text.optional(),
});
export type ExpectedItem = z.infer<typeof expectedItemSchema>;
export const previewSchema = z.object({
  id,
  requestId: id,
  pluginId: id,
  chainId: id,
  title: text,
  canStart: z.boolean(),
  reason: text,
  selectedCount: z.number().int().nonnegative(),
  resolvedCount: z.number().int().nonnegative().nullable(),
  plannedSubmissions: submissionCount,
  expectedItems: z.array(expectedItemSchema).optional(),
  groups: z
    .array(
      z.object({
        groupId: id,
        title: text.optional(),
        status: previewStatus,
        reason: text.optional(),
        plannedSubmissions: submissionCount,
      }),
    )
    .optional(),
  items: z.array(
    z.object({
      id,
      title: text,
      groupId: id.optional(),
      instanceId: id.optional(),
      status: previewStatus,
      reason: text.optional(),
    }),
  ),
});
export type TaskPreview = z.infer<typeof previewSchema>;
export const statusSchema = z.enum([
  "pending",
  "running",
  "passed",
  "failed",
  "blocked",
  "stopped",
  "skipped",
  "not-applicable",
  "unknown",
]);
export const taskRefSchema = z.object({ pluginId: id, taskId: id });
export type TaskRef = z.infer<typeof taskRefSchema>;
const checks = z.array(
  z.object({
    id: text,
    title: text,
    status: statusSchema,
    expected: z.unknown().optional(),
    actual: z.unknown().optional(),
    reason: text.optional(),
  }),
);
const nativeTasks = z.array(
  z.object({
    id: text,
    state: text,
    progress: z.number().min(0).max(1).optional(),
  }),
);
const evidence = z.array(
  z.object({
    title: text,
    path: text.optional(),
    error: text.optional(),
  }),
);
export const taskSchema = z.object({
  id,
  pluginId: id,
  pluginVersion: text,
  chainId: id,
  collectionId: id,
  requestId: id,
  title: text,
  startedAt: text,
  finishedAt: text.optional(),
  lifecycle: z.enum([
    "preparing",
    "running",
    "stopping",
    "finished",
    "unknown",
  ]),
  outcome: statusSchema,
  phase: z.object({ id: text, label: text }),
  counts: z.object({
    total: z.number().int().nonnegative().nullable(),
    completed: z.number().int().nonnegative(),
  }),
  requestedTarget: values,
  actualTarget: values.optional(),
  targetQueue: queueDescriptorSchema.optional(),
  groups: z
    .array(
      z.object({
        groupId: id,
        title: text.min(1),
        status: statusSchema,
        reason: text.optional(),
        checks: checks.optional(),
        nativeTasks: nativeTasks.optional(),
        evidence: evidence.optional(),
      }),
    )
    .optional(),
  items: z.array(
    z.object({
      id,
      caseId: text,
      instanceId: id.optional(),
      groupId: id.optional(),
      title: text,
      target: text,
      status: statusSchema,
      reason: text.optional(),
      checks,
      nativeTasks,
      evidence,
    }),
  ),
  errors: z.array(text),
});
export type AutomationTask = z.infer<typeof taskSchema>;
export const recordSchema = z
  .object({
    kind: z.literal("qa-automation-record"),
    schemaVersion: z.literal(1),
    plugin: pluginSchema.pick({ id: true, name: true, version: true }),
    request: requestSchema,
    preview: previewSchema,
    task: taskSchema,
    cases: z.array(caseSchema),
    logs: text,
    artifacts: z.array(
      z.object({
        id: text,
        title: text,
        kind: z.enum(["report", "result", "log", "evidence"]),
        path: text.optional(),
        error: text.optional(),
      }),
    ),
  })
  .superRefine((record, context) => {
    const { task, request, preview, plugin } = record;
    if (
      plugin.id !== task.pluginId ||
      plugin.version !== task.pluginVersion ||
      request.collection.pluginId !== plugin.id ||
      preview.pluginId !== plugin.id ||
      request.chainId !== task.chainId ||
      request.collection.chainId !== task.chainId ||
      request.collection.id !== task.collectionId ||
      preview.chainId !== task.chainId ||
      request.requestId !== task.requestId ||
      preview.requestId !== task.requestId
    )
      context.addIssue({
        code: "custom",
        message: "归档的执行器、链路或请求身份不一致",
      });
    const definitions = new Set(record.cases.map((c) => c.id));
    const members = new Map(
      collectionMembers(request.collection).map((m) => [m.instanceId, m]),
    );
    // With a frozen manifest, mismatched result rows are useful evidence. The
    // host reports them alongside the missing rows without discarding the archive.
    const hasManifest = preview.expectedItems !== undefined;
    if (
      (!hasManifest &&
        task.items.some(
          (item) =>
            item.instanceId !== undefined &&
            members.get(item.instanceId)?.caseId !== item.caseId,
        )) ||
      request.definitions?.some(
        (d) =>
          !record.cases.some((c) => c.id === d.id && c.revision === d.revision),
      )
    )
      context.addIssue({
        code: "custom",
        message: "归档的执行项或定义与当轮选择不一致",
      });
    if (
      definitions.size !== record.cases.length ||
      (hasManifest
        ? [...members.values()].some(
            (member) => !definitions.has(member.caseId),
          )
        : task.items.some((item) => !definitions.has(item.caseId)))
    )
      context.addIssue({
        code: "custom",
        message: "归档缺少明确的当轮用例定义",
      });
  });
export type AutomationRecord = z.infer<typeof recordSchema>;
export type TaskDetail = {
  task: AutomationTask;
  record?: AutomationRecord;
  logs: string;
  actions?: z.infer<typeof taskActionSchema>[];
};
export type PluginContext = {
  dataDirectory: string;
  outputDirectory: string;
  nodePath: string;
};
export interface AutomationPlugin {
  describe(): Promise<PluginDescriptor>;
  prepareCases?(request: PrepareCasesRequest): Promise<PrepareCasesResult>;
  setupAction?(request: SetupActionRequest): Promise<SetupActionResult>;
  taskAction?(taskId: string, request: TaskActionRequest): Promise<void>;
  preview(request: TaskRequest): Promise<TaskPreview>;
  start(previewId: string): Promise<AutomationTask>;
  list(): Promise<AutomationTask[]>;
  detail(taskId: string): Promise<TaskDetail>;
  stop(taskId: string): Promise<void>;
  shutdown(): Promise<void>;
}
export type PluginFactory = (
  context: PluginContext,
) => Promise<AutomationPlugin>;
