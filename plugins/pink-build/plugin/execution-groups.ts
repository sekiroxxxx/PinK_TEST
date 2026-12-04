import { createHash } from "node:crypto";
import type {
  AutomationTask,
  CaseDefinition,
  TaskPreview,
  TaskRequest,
} from "@qa/automation-contracts";
import type { BuildStepCase } from "../executor/build-steps-contract.js";
import type { CatalogDocument, InputValues } from "../executor/case-contract.js";
import type { ConfigurationStepCaseResult } from "../executor/configuration-steps.js";
import { hiddenCondition } from "../executor/configuration-step-values.js";
import { compileFieldCollection } from "../executor/field-collection.js";
import { assertSupportedValues } from "../executor/field-capabilities.js";
import { validateNativeDocument } from "../executor/native-case-contract.js";
import type { CaseProgress } from "../executor/run-progress.js";
import type { ExecutionPreview } from "./internal/execution.js";

type Status = AutomationTask["items"][number]["status"];
type Checks = AutomationTask["items"][number]["checks"];
type Member = NonNullable<TaskRequest["collection"]["groups"]>[number]["members"][number];
type Group = NonNullable<TaskRequest["collection"]["groups"]>[number];
type TargetUnit = { caseId: string; platform: string; group: Group };

function units(request: TaskRequest, platforms: string[]): TargetUnit[] {
  return request.collection.groups!.flatMap((group, index) =>
    platforms.map((platform) => ({
      caseId: `execution-group.${index + 1}.${platform}`,
      platform,
      group,
    })),
  );
}

function itemIdentity(unit: TargetUnit, member: Member, definition?: CaseDefinition) {
  const { group, platform } = unit;
  const key = JSON.stringify([group.groupId, member.instanceId, platform]);
  return {
    id: "member." + createHash("sha256").update(key).digest("hex"),
    groupId: group.groupId,
    instanceId: member.instanceId,
    title: (definition?.title ?? member.caseId) + " · " + platform,
  };
}

const fieldKey = (id: string) => id.slice("field.".length);

export function compileExecutionGroups(
  request: TaskRequest,
  platforms: string[],
  definitions: Map<string, CaseDefinition>,
  targets: CatalogDocument["targets"],
  mode: "build" | "configuration",
) {
  const memberReasons = new Map<string, string>();
  const cases = units(request, platforms).map((unit): BuildStepCase => {
    const { caseId, group, platform } = unit;
    const values: InputValues = {};
    const seen = new Map<string, Member>();
    const errors = new Map<Member, string>();
    const reasons: string[] = [];
    if (!group.members.length) reasons.push("组合没有成员");
    if (group.scopeId !== undefined) reasons.push("PinK 构建当前只支持字段组合，未声明该组合范围");

    for (const member of group.members) {
      const definition = definitions.get(member.caseId);
      const key = fieldKey(member.caseId);
      let reason: string | undefined;
      if (!definition) reason = "基础字段用例不存在";
      else if (member.caseRevision !== undefined && member.caseRevision !== definition.revision)
        reason = "用例修订已变化，请根据新版用例重新确认";
      else if (definition.platforms && !definition.platforms.includes(platform))
        reason = "字段不适用于所选平台";
      else if (
        !Object.hasOwn(member.parameters, "value") ||
        Object.keys(member.parameters).length !== 1
      )
        reason = "基础字段用例需要且只接受声明的测试值参数";
      else if (seen.has(key)) {
        reason = "同一个执行组不能重复设置字段：" + key;
        errors.set(seen.get(key)!, reason);
      } else {
        const value = member.parameters.value as InputValues[string];
        try {
          assertSupportedValues({ [key]: value }, "parameters", targets);
          values[key] = value;
          seen.set(key, member);
        } catch (error) {
          reason = error instanceof Error ? error.message : String(error);
        }
      }
      if (reason) errors.set(member, reason);
    }
    for (const [member, reason] of errors) {
      const definition = definitions.get(member.caseId);
      memberReasons.set(itemIdentity(unit, member).id, reason);
      reasons.push((definition?.title ?? member.caseId) + "：" + reason);
    }

    if (!reasons.length) {
      try {
        const [compiled] = compileFieldCollection({
          title: group.title,
          revision: request.collection.revision,
          platform,
          mode,
          values,
          targets,
          restoreAfterBuild: true,
        }).cases;
        const nativeCase = { ...compiled, caseId, executionGroupId: group.groupId };
        // A malformed or contradictory combination must become this group's diagnostic,
        // without losing the previews of other selected groups.
        for (const [field, member] of seen) {
          const condition = hiddenCondition(field);
          if (!condition || values[condition.field] !== condition.value) continue;
          const observedBeforeHiding = nativeCase.steps.some(
            (step) =>
              step.op === "assert" &&
              step.check === "hidden" &&
              step.field === field &&
              !!step.observed,
          );
          if (observedBeforeHiding) continue;
          const reason = "组合中的 " + condition.field + " 取值使此字段隐藏，无法完成设置与回读";
          memberReasons.set(itemIdentity(unit, member).id, reason);
          reasons.push((definitions.get(member.caseId)?.title ?? field) + "：" + reason);
        }
        if (!reasons.length) {
          validateNativeDocument({
            kind: "pink-configuration-steps",
            schemaVersion: 2,
            targets,
            cases: [nativeCase],
          });
          return nativeCase;
        }
      } catch (error) {
        reasons.push(error instanceof Error ? error.message : String(error));
      }
    }
    return {
      caseId,
      executionGroupId: group.groupId,
      platform,
      title: group.title,
      group: "collection",
      precondition: {
        status: "blocked",
        gaps: reasons.map((reason) => ({ kind: "selection", reason })),
      },
      steps: [],
      finally: [],
    };
  });
  return { cases, memberReasons };
}

export function previewExecutionGroups(
  request: TaskRequest,
  platforms: string[],
  definitions: Map<string, CaseDefinition>,
  native: Pick<ExecutionPreview, "canStart" | "cases">,
  memberReasons: Map<string, string>,
) {
  const byCase = new Map(native.cases.map((item) => [item.caseId, item]));
  const targets = units(request, platforms);
  const groups: NonNullable<TaskPreview["groups"]> = request.collection.groups!.map((group) => {
    const selections = targets.filter((unit) => unit.group === group);
    const rows = selections.map((unit) => byCase.get(unit.caseId));
    const status = rows.some((row) => row?.status === "blocked")
      ? "blocked"
      : rows.every((row) => row?.status === "ready")
        ? "ready"
        : rows.every((row) => row?.status === "not-applicable")
          ? "not-applicable"
          : rows.some((row) => row?.status === "not-applicable")
            ? "blocked"
            : "pending";
    const reasons = selections.flatMap((unit) => {
      const row = byCase.get(unit.caseId);
      return row?.gaps?.map((gap) => `${unit.platform}：${gap.reason}`) ?? [];
    });
    return {
      groupId: group.groupId,
      title: group.title,
      status,
      ...(reasons.length ? { reason: reasons.join("；") } : {}),
      plannedSubmissions:
        status === "ready"
          ? rows.reduce(
              (count, row) =>
                count + (row?.operations.filter((op) => op === "build.submit").length ?? 0),
              0,
            )
          : status === "pending"
            ? null
            : 0,
    };
  });
  const byGroup = new Map(groups.map((group) => [group.groupId, group]));
  const items: TaskPreview["items"] = targets.flatMap((unit) =>
    unit.group.members.map((member) => {
      const item = itemIdentity(unit, member, definitions.get(member.caseId));
      const group = byGroup.get(unit.group.groupId)!;
      const row = byCase.get(unit.caseId);
      const reason =
        memberReasons.get(item.id) ||
        row?.gaps?.map((gap) => gap.reason).join("；") ||
        (group.status !== "ready" ? group.reason : undefined);
      return {
        ...item,
        status: group.status === "ready" ? (row?.status ?? "pending") : group.status,
        ...(reason ? { reason } : {}),
      };
    }),
  );
  const canStart = native.canStart && groups.every((group) => group.status === "ready");
  return {
    groups,
    items,
    canStart,
    expectedItems: targets.flatMap((unit) =>
      byGroup.get(unit.group.groupId)?.status === "ready"
        ? unit.group.members.map((member) =>
            itemIdentity(unit, member, definitions.get(member.caseId)),
          )
        : [],
    ),
    selectedCount: request.collection.groups!.reduce(
      (count, group) => count + group.members.length,
      0,
    ),
    resolvedCount: items.length,
    plannedSubmissions: groups.some((group) => group.plannedSubmissions === null)
      ? null
      : groups.reduce((count, group) => count + (group.plannedSubmissions ?? 0), 0),
  };
}

function memberChecks(raw: ConfigurationStepCaseResult | undefined, field: string): Checks {
  const checks: Checks = [];
  for (const step of raw?.steps ?? []) {
    if (Array.isArray(step.output)) {
      for (const row of step.output) {
        if (row?.field === field && typeof row.passed === "boolean")
          checks.push({
            id: step.stepId + "." + checks.length,
            title: row.phase === "readback" ? "配置回读" : String(row.phase),
            status: row.passed ? "passed" : "failed",
            expected: row.expected,
            actual: row.actual,
          });
      }
    }
    for (const receipt of step.taskParameterChecks ?? []) {
      if (receipt.field === field)
        checks.push({
          id: "task-" + receipt.phase,
          title: receipt.phase === "submission" ? "入队参数" : "终态参数",
          status: receipt.passed ? "passed" : "failed",
        });
    }
    if (step.field === field && step.error) {
      checks.push({
        id: step.stepId,
        title: "字段操作",
        status: step.outcome,
        reason: step.error.reason,
      });
    }
  }
  return checks;
}

function groupStatus(statuses: Status[]): Status {
  for (const status of [
    "running",
    "stopped",
    "failed",
    "blocked",
    "unknown",
    "pending",
    "skipped",
  ] as const)
    if (statuses.includes(status)) return status;
  return statuses.includes("passed") ? "passed" : "not-applicable";
}

export function projectExecutionGroups(
  request: TaskRequest,
  preview: Pick<TaskPreview, "expectedItems">,
  definitions: Map<string, CaseDefinition>,
  progress: readonly Pick<CaseProgress, "caseId" | "status" | "failure" | "tasks" | "evidence">[],
  rawResults: readonly ConfigurationStepCaseResult[],
  pending: Status,
) {
  const targets = units(request, request.target.platforms as string[]);
  const byCase = new Map(progress.map((row) => [row.caseId, row]));
  const rawByCase = new Map(rawResults.map((row) => [row.caseId, row]));
  const expectedIds = new Set(preview.expectedItems!.map((item) => item.id));
  const items: AutomationTask["items"] = targets.flatMap((unit) => {
    const row = byCase.get(unit.caseId);
    return unit.group.members.flatMap((member) => {
      const item = itemIdentity(unit, member, definitions.get(member.caseId));
      if (!expectedIds.has(item.id)) return [];
      const checks = memberChecks(rawByCase.get(unit.caseId), fieldKey(member.caseId));
      const nativeStatus = row?.status ?? pending;
      const failed = checks.find(
        (check) => check.status === "failed" || check.status === "blocked",
      );
      const verified =
        checks.some((check) => check.title === "配置回读" && check.status === "passed") &&
        (request.target.mode !== "build" ||
          ["task-submission", "task-terminal"].every((id) =>
            checks.some((check) => check.id === id && check.status === "passed"),
          ));
      const status =
        failed?.status ??
        (nativeStatus === "passed" || nativeStatus === "failed"
          ? verified
            ? "passed"
            : "unknown"
          : nativeStatus);
      return [
        {
          ...item,
          caseId: member.caseId,
          target: unit.platform,
          status,
          reason:
            failed?.reason ??
            (status === "passed" ? undefined : row?.failure?.reason) ??
            (status === "unknown" ? "缺少该字段的执行或核验凭据" : undefined),
          checks,
          nativeTasks: [],
          evidence: [],
        },
      ];
    });
  });
  const groups: NonNullable<AutomationTask["groups"]> = request.collection.groups!.map((group) => {
    const selections = targets.filter((unit) => unit.group === group);
    const rows = selections.map((unit) => byCase.get(unit.caseId));
    const members = items.filter((item) => item.groupId === group.groupId);
    const checks: Checks = selections.flatMap((unit) => {
      const raw = rawByCase.get(unit.caseId);
      const row = byCase.get(unit.caseId);
      if (!row || ["pending", "running"].includes(row.status)) return [];
      return [
        {
          id: unit.caseId,
          title: unit.platform + " · 执行结果",
          status: row.status,
          reason: row.failure?.reason,
        },
        ...(raw?.restoration && raw.restoration !== "not-required"
          ? [
              {
                id: unit.caseId + ".restoration",
                title: unit.platform + " · 恢复",
                status:
                  raw.restoration === "passed"
                    ? ("passed" as const)
                    : raw.restoration === "failed"
                      ? ("failed" as const)
                      : ("unknown" as const),
              },
            ]
          : []),
      ];
    });
    return {
      groupId: group.groupId,
      title: group.title,
      status: groupStatus([
        ...rows.map((row) => row?.status ?? pending),
        ...members.map((item) => item.status),
      ]),
      reason: rows.find((row) => row?.failure)?.failure?.reason,
      checks,
      nativeTasks: rows
        .flatMap((row) => row?.tasks ?? [])
        .map((task) => ({
          id: task.taskId,
          state: task.state || "未上报",
          progress: task.progress,
        })),
      evidence: rows
        .flatMap((row) => row?.evidence ?? [])
        .map((item) => ({
          title: item.stepId,
          path: item.screenshot || item.scene,
          error: item.unavailable,
        })),
    };
  });
  return { groups, items };
}
