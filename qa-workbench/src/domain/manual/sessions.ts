import type {
  AutomationRecord,
  AutomationTask,
} from "@qa/automation-contracts";
import type { Environment, Project, Run, State, Step } from "./model.js";
import type { TestContent } from "../../shared/content.js";
import { orderedContentGroups } from "../../shared/content.js";
import { flattenRoute } from "../../shared/routeTree.js";

export function createManualRun(input: {
  title: string;
  content: TestContent;
  ids: string[];
  project: Project;
  environment: Environment;
  version: string;
  blank?: boolean;
  snapshotItems?: Step[];
  sourceId?: string;
}): Run {
  const selected = new Set(input.ids);
  const steps = input.blank
    ? []
    : input.snapshotItems ||
      orderedContentGroups(input.content).flatMap((group) =>
        group.units
          .filter((u) => selected.has(u.id))
          .flatMap((unit) => {
            const sequence = unit.outline
              ? flattenRoute(unit.outline).map((s) => ({
                  ...s,
                  group: s.path.join(" / "),
                }))
              : unit.steps;
            return sequence.map((step) => ({
              ...step,
              sourceId: input.content.id + ":" + unit.id + ":" + step.id,
              group: [group.title, unit.title, step.group]
                .filter(Boolean)
                .join(" / "),
              details: [
                ...unit.details,
                ...(step.target
                  ? [
                      {
                        title: "测试对象",
                        fields: [{ label: "本步骤对象", value: step.target }],
                      },
                    ]
                  : []),
              ],
            }));
          }),
      );
  return {
    id: crypto.randomUUID(),
    title: input.title,
    project: structuredClone(input.project),
    environment: {
      ...structuredClone(input.environment),
      version: input.version,
    },
    startedAt: new Date().toISOString(),
    conclusion: "",
    source: {
      name: input.title,
      revision: "本轮内容快照",
      hash: "",
      moduleId: input.sourceId || "manual",
    },
    items: structuredClone(steps).map((step) => ({
      ...step,
      id: crypto.randomUUID(),
      status: "unchecked",
      reviews: [],
    })),
    issues: [],
  };
}
export function createAutomationFollowUp(
  record: AutomationRecord,
  item: AutomationTask["items"][number],
): Run {
  const group = record.request.collection.groups?.find(
    (g) =>
      g.groupId === item.groupId &&
      g.members.some(
        (m) => m.instanceId === item.instanceId && m.caseId === item.caseId,
      ),
  );
  const groupResult =
    group && record.task.groups?.find((g) => g.groupId === group.groupId);
  const project = {
    id: crypto.randomUUID(),
    name: record.task.title,
    description: "自动化当轮目标快照",
  };
  const environment = {
    id: crypto.randomUUID(),
    projectId: project.id,
    name: "自动化原目标",
    version: "",
    softwarePath: "",
    projectPath: "",
    materialsPath: "",
    notes: JSON.stringify(
      record.task.actualTarget || record.task.requestedTarget,
    ),
  };
  return {
    id: crypto.randomUUID(),
    title: [group?.title, item.title, item.target, "人工补查"]
      .filter(Boolean)
      .join(" · "),
    startedAt: new Date().toISOString(),
    project,
    environment,
    source: {
      name: record.task.title,
      revision: record.task.id,
      hash: item.caseId,
      moduleId: record.task.pluginId,
    },
    automationSource: {
      pluginId: record.task.pluginId,
      taskId: record.task.id,
      itemId: item.id,
      caseId: item.caseId,
      ...(group && { groupId: group.groupId, instanceId: item.instanceId }),
      outcome: item.status,
    },
    conclusion: "",
    issues: [],
    items: [
      {
        id: crypto.randomUUID(),
        title: item.title,
        action: item.reason || "依据原记录核对实际情况",
        expected: "记录人工复查结论，保留自动化原判定",
        status: "unchecked",
        reviews: [],
        details: [
          {
            title: "自动化原记录",
            fields: [
              { label: "原始状态", value: item.status },
              { label: "执行器", value: record.plugin.name },
              { label: "本轮任务", value: record.task.id },
              { label: "执行实例", value: item.id },
              { label: "测试目标", value: item.target },
              ...(group ? [{ label: "执行组合", value: group.title }] : []),
              ...(groupResult?.evidence ?? []).map((e) => ({
                label: "组合证据 · " + e.title,
                value: e.path || e.error || "未提供",
              })),
              ...item.evidence.map((e) => ({
                label: e.title,
                value: e.path || e.error || "未提供",
              })),
            ],
          },
        ],
      },
    ],
  };
}
