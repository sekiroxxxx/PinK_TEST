import { useRef, useState } from "react";
import { z } from "zod";
import type { SetupActionResult } from "@qa/automation-contracts";
import type { BuildTarget } from "./buildStudioModel";
import { message } from "./presentation";

const field = z.string().min(1);
const templateSchema = z.enum(["hello-world", "gi"]);
export const projectTemplateOptionSchema = z.object({
  template: templateSchema,
  status: z.enum(["available", "unavailable", "unknown"]),
  reason: z.string().optional(),
  creatorPath: field.optional(),
  version: field.optional(),
});
export type ProjectTemplate = z.infer<typeof templateSchema>;

const installationSchema = z.object({
  dashboardPath: field,
  creatorPath: field,
  version: field,
});
export type ProjectInstallation = z.infer<typeof installationSchema>;

const inputSchema = installationSchema.extend({
  requestId: field,
  targetItemId: field.optional(),
  template: templateSchema,
  parentDirectory: field,
  projectName: field,
});

const responseIdentity = z.object({
  requestId: field,
  targetItemId: field.optional(),
  expectedProjectPath: field.optional(),
});
const creationResultSchema = z.discriminatedUnion("status", [
  responseIdentity.extend({ status: z.literal("creating") }),
  responseIdentity.extend({
    status: z.literal("created"),
    creationReceiptId: field,
    projectPath: field,
    version: field,
  }),
  responseIdentity.extend({
    status: z.enum(["blocked", "unknown"]),
    reason: field,
    reasonCode: field.optional(),
  }),
]);
export type ProjectCreationResult = z.infer<typeof creationResultSchema>;
export type CreatedProject = Extract<
  ProjectCreationResult,
  { status: "created" }
>;

const operationSchema = z.object({
  roundId: field,
  input: inputSchema,
  originalProjectPath: z.string(),
  expectedProjectPath: field,
  result: creationResultSchema,
  superseded: z.boolean().optional(),
  applied: z.boolean().optional(),
});
const journalSchema = z.array(operationSchema);
export type ProjectCreationAttempt = z.infer<typeof operationSchema>;

export function projectInstallation(
  target: BuildTarget,
): ProjectInstallation | undefined {
  if (target.launchMode !== "dashboard") return undefined;
  const parsed = installationSchema.safeParse(target);
  return parsed.success ? parsed.data : undefined;
}

export function matchesCreationTarget(
  attempt: ProjectCreationAttempt,
  target: BuildTarget,
) {
  const installation = projectInstallation(target);
  return (
    installation?.dashboardPath === attempt.input.dashboardPath &&
    installation.creatorPath === attempt.input.creatorPath &&
    installation.version === attempt.input.version &&
    String(target.projectPath ?? "") === attempt.originalProjectPath
  );
}

export function projectCreationResult(
  response: SetupActionResult,
  attempt: ProjectCreationAttempt,
  checking: boolean,
): ProjectCreationResult {
  const parsed = creationResultSchema.safeParse(response.items?.[0]?.values);
  if (response.items?.length !== 1 || !parsed.success)
    throw new Error("执行器未返回可核对的建项结果。");
  const result = parsed.data;
  const { requestId, targetItemId, version } = attempt.input;
  if (
    result.requestId !== requestId ||
    (result.targetItemId !== targetItemId &&
      !(checking && result.status === "unknown" && !result.targetItemId))
  )
    throw new Error("回报与原建项请求不匹配。");
  if (result.status === "created" && result.version !== version)
    throw new Error("创建回报的 Creator 版本与原请求不一致。");
  return result;
}

export function creationNeedsReview(attempt: ProjectCreationAttempt) {
  return (
    attempt.result.status === "creating" ||
    attempt.result.status === "unknown" ||
    (attempt.result.status === "created" && !attempt.applied)
  );
}

function readJournal(key: string) {
  return journalSchema.parse(JSON.parse(localStorage.getItem(key) ?? "[]"));
}

// A request is recorded synchronously before native work starts. The native
// receipt is still authoritative, including after a renderer reload.
export function useProjectCreationJournal(storage: string) {
  const key = "qa.creator.project-creation.v1:" + storage;
  const supersededRequests = useRef(new Set<string>());
  const [state, setState] = useState(() => {
    try {
      return { attempts: readJournal(key), error: "" };
    } catch (error) {
      return { attempts: [], error: "建项记录无法读取：" + message(error) };
    }
  });

  function update(
    change: (attempts: ProjectCreationAttempt[]) => ProjectCreationAttempt[],
  ) {
    try {
      const previous = readJournal(key);
      const attempts = change(previous);
      if (attempts !== previous) {
        localStorage.setItem(key, JSON.stringify(attempts));
        setState({ attempts, error: "" });
      }
      return attempts;
    } catch (error) {
      const reason = "建项记录保存失败：" + message(error);
      setState((previous) => ({ ...previous, error: reason }));
      throw new Error(reason);
    }
  }

  function record(attempt: ProjectCreationAttempt) {
    const id = attempt.input.requestId;
    if (supersededRequests.current.has(id))
      attempt = { ...attempt, superseded: true };
    return update((previous) => {
      const stored = previous.find((entry) => entry.input.requestId === id);
      return stored
        ? previous.map((entry) =>
            entry.input.requestId === id
              ? {
                  ...attempt,
                  superseded: stored.superseded || attempt.superseded,
                  applied: stored.applied || attempt.applied,
                }
              : entry,
          )
        : [...previous, attempt];
    }).find((entry) => entry.input.requestId === id)!;
  }

  function supersede(isStale: (attempt: ProjectCreationAttempt) => boolean) {
    const stale = state.attempts.filter(
      (attempt) => !attempt.superseded && isStale(attempt),
    );
    if (!stale.length) return;
    for (const attempt of stale)
      supersededRequests.current.add(attempt.input.requestId);
    try {
      update((previous) =>
        previous.map((attempt) =>
          !attempt.superseded && isStale(attempt)
            ? { ...attempt, superseded: true }
            : attempt,
        ),
      );
    } catch {
      // The toolbar reports the storage failure and keeps the stale binding
      // unavailable in this renderer.
      setState((previous) => ({
        ...previous,
        attempts: previous.attempts.map((attempt) =>
          isStale(attempt) ? { ...attempt, superseded: true } : attempt,
        ),
      }));
    }
  }

  return { ...state, record, supersede };
}
