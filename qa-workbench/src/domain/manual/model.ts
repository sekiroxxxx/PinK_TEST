import { z } from "zod";
import { savedCollectionSchema } from "../automation/collections.js";
import {
  detailSchema,
  mountSchema,
  contentSchema,
} from "../../shared/content.js";
import { projectSelectionSchema } from "../../shared/projectSelection.js";
import { memoSchema } from "../../shared/memo.js";
import { launchModeSchema } from "../../shared/launch.js";

const text = z.string().max(50000);
const id = z.string().min(1).max(300);
export const statusSchema = z.enum([
  "unchecked",
  "passed",
  "failed",
  "undecided",
  "blocked",
  "skipped",
]);
export type CheckStatus = z.infer<typeof statusSchema>;
export const statusNames: Record<CheckStatus, string> = {
  unchecked: "未检查",
  passed: "通过",
  failed: "失败",
  undecided: "待判断",
  blocked: "阻塞",
  skipped: "跳过",
};
const projectSchema = z.object({
  id,
  name: z.string().trim().min(1).max(300),
  description: text,
  location: projectSelectionSchema.optional(),
  lastOpenedAt: text.optional(),
  lastMountId: text.optional(),
});
const environmentSchema = z.object({
  id,
  projectId: id,
  name: z.string().trim().min(1).max(300),
  version: text,
  softwarePath: text,
  projectPath: text,
  materialsPath: text,
  notes: text,
  lastUsedAt: text.optional(),
  launchMode: launchModeSchema.optional(),
});
const stepSchema = z.object({
  id,
  title: z.string().trim().min(1).max(2000),
  action: text,
  expected: text,
  sourceId: text.optional(),
  group: text.optional(),
  details: detailSchema.optional(),
});
const attachmentSchema = z.object({ id, name: text, path: text });
const reviewSchema = z.object({
  id,
  at: text,
  status: statusSchema,
  note: text,
});
const runItemSchema = stepSchema.extend({
  status: statusSchema,
  reviews: z.array(reviewSchema),
  definitionHistory: z
    .array(z.object({ at: text, title: text, action: text, expected: text }))
    .optional(),
});
const issueSchema = z.object({
  id,
  itemId: text,
  title: z.string().trim().min(1).max(2000),
  detail: text,
  createdAt: text,
  state: z.enum(["open", "resolved", "follow-up"]),
  resolution: text,
  bugLink: text,
  attachments: z.array(attachmentSchema),
  history: z.array(
    z.object({
      at: text,
      state: z.enum(["open", "resolved", "follow-up"]),
      note: text,
      bugLink: text,
    }),
  ),
});
const runSchema = z.object({
  id,
  title: z.string().trim().min(1).max(2000),
  startedAt: text,
  finishedAt: text.optional(),
  conclusion: text,
  automationSource: z
    .object({
      pluginId: id,
      taskId: id,
      itemId: id,
      caseId: text,
      groupId: id.optional(),
      instanceId: id.optional(),
      outcome: text,
    })
    .optional(),
  project: projectSchema,
  environment: environmentSchema,
  source: z.object({ name: text, revision: text, hash: text, moduleId: text }),
  items: z.array(runItemSchema),
  issues: z.array(issueSchema),
});
export const stateSchema = z.object({
  schemaVersion: z.literal(2),
  revision: z.number().int().nonnegative(),
  projects: z.array(projectSchema),
  environments: z.array(environmentSchema),
  selectedProjectId: text,
  selectedEnvironmentId: text,
  runs: z.array(runSchema),
  memo: memoSchema,
  automationCollections: z.array(savedCollectionSchema),
  mounts: z.array(mountSchema).default([]),
});
export const routeFileSchema = z.object({
  kind: z.literal("qa-personal-route"),
  schemaVersion: z.literal(1),
  name: z.string().trim().min(1).max(2000),
  items: z.array(stepSchema),
});
export type State = z.infer<typeof stateSchema>;
export type Project = z.infer<typeof projectSchema>;
export type Environment = z.infer<typeof environmentSchema>;
export type Step = z.infer<typeof stepSchema>;
export type Run = z.infer<typeof runSchema>;
export type Issue = z.infer<typeof issueSchema>;
export type Attachment = z.infer<typeof attachmentSchema>;
export type Route = { id: string; name: string; items: Step[] };

export function emptyState(): State {
  return {
    schemaVersion: 2,
    revision: 0,
    projects: [],
    environments: [],
    selectedProjectId: "",
    selectedEnvironmentId: "",
    runs: [],
    memo: [],
    automationCollections: [],
    mounts: [],
  };
}

export function validateState(input: unknown): State {
  const state = stateSchema.parse(input);
  const unique = (ids: string[]) => {
    if (new Set(ids).size !== ids.length) throw new Error("文件中存在重复 ID");
  };
  unique(state.projects.map((p) => p.id));
  unique(state.environments.map((e) => e.id));
  unique(state.runs.map((r) => r.id));
  unique(state.mounts.map((m) => m.id));
  if (
    state.environments.some(
      (e) => !state.projects.some((p) => p.id === e.projectId),
    )
  )
    throw new Error("环境关联的项目不存在");
  if (
    state.selectedProjectId &&
    !state.projects.some((p) => p.id === state.selectedProjectId)
  )
    throw new Error("所选项目不存在");
  if (
    state.selectedEnvironmentId &&
    !state.environments.some(
      (e) =>
        e.id === state.selectedEnvironmentId &&
        e.projectId === state.selectedProjectId,
    )
  )
    throw new Error("所选环境不属于当前项目");
  for (const run of state.runs) {
    unique(run.items.map((i) => i.id));
    unique(run.issues.map((i) => i.id));
    if (run.environment.projectId !== run.project.id)
      throw new Error("运行快照项目与环境不一致");
    if (
      run.issues.some(
        (i) => i.itemId && !run.items.some((s) => s.id === i.itemId),
      )
    )
      throw new Error("问题关联的检查项不存在");
  }
  return state;
}

export interface Bootstrap {
  state: State;
  dataPath: string;
}
