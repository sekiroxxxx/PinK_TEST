import { z } from "zod";
import {
  collectionMembers,
  type AutomationTask,
  type TaskPreview,
  type TaskRequest,
} from "@qa/automation-contracts";

const expectationSchema = z.object({
  id: z.string(),
  title: z.string(),
  groupId: z.string().optional(),
  instanceId: z.string().optional(),
  caseId: z.string().optional(),
});
const scopeSchema = z.object({
  legacy: z.boolean(),
  items: z.array(expectationSchema),
  groups: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      memberIds: z.array(z.string()),
      scopeId: z.string().optional(),
    }),
  ),
});
export type ConfirmedScope = z.infer<typeof scopeSchema>;
export const receiptSchema = z.object({
  pluginId: z.string(),
  pluginVersion: z.string(),
  chainId: z.string(),
  collectionId: z.string(),
  taskId: z.string(),
  requestId: z.string(),
  previewId: z.string(),
  scope: scopeSchema,
});
export type ScopeReceipt = z.infer<typeof receiptSchema>;

/** A startable grouped preview must account for every selected group and member. */
export function validateGroupPlan(request: TaskRequest, preview: TaskPreview) {
  const groups = request.collection.groups;
  if (!preview.canStart) return;
  const expected = preview.expectedItems;
  if (expected && new Set(expected.map((i) => i.id)).size !== expected.length)
    throw new Error("预期执行项清单编号重复");
  if (!groups) return;
  const summaries = preview.groups ?? [];
  const byId = new Map(
    groups.map((g) => [g.groupId, new Set(g.members.map((m) => m.instanceId))]),
  );
  if (
    !groups.length ||
    summaries.length !== groups.length ||
    summaries.some(
      (g, i) =>
        g.groupId !== groups[i].groupId ||
        g.status !== "ready" ||
        (g.title !== undefined && g.title !== groups[i].title),
    )
  )
    throw new Error("可启动的预览必须按选择顺序确认每个执行组合");
  if (!expected) throw new Error("分组预览缺少唯一的预期执行项清单");
  const planned = new Set<string>();
  for (const item of expected) {
    if (
      !item.groupId ||
      !item.instanceId ||
      !byId.get(item.groupId)?.has(item.instanceId)
    )
      throw new Error("预期执行项与所选组合、成员归属不一致");
    planned.add(item.instanceId);
  }
  for (const g of groups)
    if (!g.members.length || g.members.some((m) => !planned.has(m.instanceId)))
      throw new Error("可启动的预览漏掉已选组合成员：" + g.title);
  const expectedIds = new Set(expected.map((i) => i.id));
  for (const row of preview.items) {
    if (
      row.groupId !== undefined &&
      (!byId.has(row.groupId) ||
        (row.instanceId !== undefined &&
          !byId.get(row.groupId)!.has(row.instanceId)))
    )
      throw new Error("预览分项的组合或成员归属不一致：" + row.id);
    if (
      row.status !== "ready" &&
      (row.groupId !== undefined ||
        planned.has(row.instanceId ?? row.id) ||
        expectedIds.has(row.id))
    )
      throw new Error("可启动的预览包含尚未就绪的必需项：" + row.title);
  }
}

export function confirmedScope(
  request: TaskRequest,
  preview: TaskPreview,
  isTargetQueue: boolean,
): ConfirmedScope | undefined {
  if (!preview.canStart) return;
  const members = collectionMembers(request.collection);
  const byId = new Map(members.map((m) => [m.instanceId, m]));
  const groups = (request.collection.groups ?? []).map((g) => ({
    id: g.groupId,
    title: g.title,
    memberIds: g.members.map((m) => m.instanceId),
    scopeId: g.scopeId,
  }));
  if (preview.expectedItems !== undefined) {
    return {
      legacy: false,
      groups,
      items: preview.expectedItems.map((item) => ({
        id: item.id,
        title: item.title ?? item.id,
        groupId: item.groupId,
        instanceId: item.instanceId,
        caseId: item.instanceId ? byId.get(item.instanceId)?.caseId : undefined,
      })),
    };
  }
  // Pre-manifest archives can only be reconciled when the preview unambiguously
  // enumerated the selected instances. Deferred expansion and count-only plans
  // do not promise a result per selected case.
  if (
    isTargetQueue ||
    !members.length ||
    preview.resolvedCount !== members.length ||
    preview.items.length !== members.length ||
    new Set(preview.items.map((i) => i.id)).size !== members.length ||
    !preview.items.every((i) => i.status === "ready" && byId.has(i.id))
  )
    return;
  return {
    legacy: true,
    groups,
    items: preview.items.map((i) => ({
      id: i.id,
      title: i.title,
      instanceId: i.id,
      caseId: byId.get(i.id)!.caseId,
    })),
  };
}

/** Order matters for QA's groups and chosen members, not for receipt arrival. */
export function sameConfirmedScope(
  a: ConfirmedScope,
  b: ConfirmedScope | undefined,
) {
  if (
    !b ||
    a.legacy !== b.legacy ||
    a.groups.length !== b.groups.length ||
    a.items.length !== b.items.length
  )
    return false;
  const actual = new Map(b.items.map((i) => [i.id, i]));
  return (
    a.groups.every((g, i) => {
      const other = b.groups[i];
      return (
        g.id === other.id &&
        g.title === other.title &&
        g.scopeId === other.scopeId &&
        g.memberIds.length === other.memberIds.length &&
        g.memberIds.every((id, j) => id === other.memberIds[j])
      );
    }) &&
    actual.size === a.items.length &&
    a.items.every((i) => {
      const other = actual.get(i.id);
      return (
        other &&
        i.groupId === other.groupId &&
        i.instanceId === other.instanceId &&
        i.caseId === other.caseId
      );
    })
  );
}

function terminal(status: string) {
  return status !== "pending" && status !== "running";
}

/** Project a display verdict from the frozen scope; the backend record stays intact. */
export function accountResults(
  task: AutomationTask,
  scope?: ConfirmedScope,
  issue?: string,
): AutomationTask {
  if (task.lifecycle !== "finished") return task;
  const problems = issue ? [issue] : [];
  const affected = new Set<string>();
  if (scope) {
    const groupTitles = new Map(scope.groups.map((g) => [g.id, g.title]));
    for (const [index, group] of scope.groups.entries()) {
      const rows = (task.groups ?? []).filter((g) => g.groupId === group.id);
      if (rows.length !== 1 || !terminal(rows[0].status)) {
        affected.add(group.id);
        problems.push(
          "组合「" + group.title + "」缺少唯一终态结果（" + group.id + "）",
        );
      } else if (
        rows[0].title !== group.title ||
        task.groups?.[index]?.groupId !== group.id
      ) {
        affected.add(group.id);
        problems.push(
          "组合「" +
            group.title +
            "」结果的名称或顺序与确认计划不一致（" +
            group.id +
            "）",
        );
      }
    }
    const expectedIds = new Set(scope.items.map((i) => i.id));
    if (!scope.legacy)
      for (const group of task.groups ?? []) {
        if (!groupTitles.has(group.groupId)) {
          affected.add(group.groupId);
          problems.push(
            "回报了未在确认清单中的组合：" +
              group.title +
              "（" +
              group.groupId +
              "）",
          );
        }
      }
    const byItem = new Map<string, AutomationTask["items"]>();
    const byInstance = new Map<string, AutomationTask["items"]>();
    for (const row of task.items) {
      if (!scope.legacy && !expectedIds.has(row.id)) {
        if (row.groupId) affected.add(row.groupId);
        problems.push(
          "回报了未在确认清单中的执行项：" + row.title + "（" + row.id + "）",
        );
      }
      const same = byItem.get(row.id) ?? [];
      same.push(row);
      byItem.set(row.id, same);
      if (row.instanceId) {
        const sameInstance = byInstance.get(row.instanceId) ?? [];
        sameInstance.push(row);
        byInstance.set(row.instanceId, sameInstance);
      }
    }
    // Older plugins sometimes assigned unrelated result IDs without recording
    // member identity. Those archives do not establish a one-to-one mapping.
    const identitiesUsable =
      !scope.legacy ||
      !task.items.length ||
      scope.items.some((i) => byItem.has(i.id) || byInstance.has(i.id));
    if (identitiesUsable)
      for (const item of scope.items) {
        const rows =
          byItem.get(item.id) ??
          (scope.legacy ? byInstance.get(item.id) : undefined) ??
          [];
        const row = rows[0];
        if (
          rows.length === 1 &&
          terminal(row.status) &&
          (item.groupId === undefined || row.groupId === item.groupId) &&
          (item.instanceId === undefined ||
            row.instanceId === item.instanceId ||
            (scope.legacy &&
              row.instanceId === undefined &&
              row.id === item.id)) &&
          (item.caseId === undefined || row.caseId === item.caseId)
        )
          continue;
        if (item.groupId) affected.add(item.groupId);
        const context = item.groupId
          ? "组合「" + (groupTitles.get(item.groupId) ?? item.groupId) + "」 · "
          : "";
        const problem = !rows.length
          ? "缺少结果"
          : rows.length > 1
            ? "存在重复结果"
            : !terminal(row.status)
              ? "缺少终态结果"
              : "结果归属不一致";
        problems.push(context + item.title + "（" + item.id + "）" + problem);
      }
  }
  if (!problems.length) return task;
  return {
    ...task,
    phase: { id: "incomplete-results", label: "结果不完整" },
    outcome: task.outcome === "passed" ? "unknown" : task.outcome,
    errors: [...task.errors, ...problems],
    ...(task.groups && {
      groups: task.groups.map((g) =>
        affected.has(g.groupId) && g.status === "passed"
          ? { ...g, status: "unknown" as const, reason: "结果不完整" }
          : g,
      ),
    }),
  };
}
