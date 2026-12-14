import type { AutomationTask, TaskDetail } from "@qa/automation-contracts";
import type { Progress } from "./BuildProgress";
import {
  versionTaskStatus,
  versionValue,
  versionWindowStatus,
  type BuildTaskVersion,
} from "./BuildVersionTargets";

export const automaticBuildStages = {
  plan: "确认计划",
  connect: "创建工程",
  readiness: "启动与核验",
  cases: "发现平台",
  build: "执行构建",
  archive: "收尾与归档",
};
const selectedBuildStages = {
  plan: "确认计划",
  connect: "启动与接入",
  readiness: "核验版本和工程",
  build: "执行构建",
  archive: "收尾与归档",
};

export function automaticVersionStatus(
  version: BuildTaskVersion,
  task: AutomationTask,
) {
  const status = version.actual?.status;
  if (status === "pending") return "等待派发";
  if (status === "skipped") return "未执行";
  if (status === "unknown") return "现场待核对";
  if (
    status === "blocked" &&
    task.discoveries?.find((row) => row.targetItemId === version.id)?.status ===
      "pending"
  )
    return "未构建";
  return versionTaskStatus(version, task.lifecycle);
}

export function creatorVersionProgress(
  { task, record }: Pick<TaskDetail, "task" | "record">,
  version: BuildTaskVersion,
  readError: string,
): Progress {
  const { actual, target } = version;
  const automatic = task.requestedTarget.buildMode === "automatic";
  const discovery = task.discoveries?.find(
    (row) => row.targetItemId === version.id,
  );
  const groups =
    task.groups?.filter((row) => row.targetItemId === version.id) ?? [];
  const active = groups.find((row) => row.status === "running");
  const native = active?.nativeTasks?.find((row) => row.progress !== undefined);
  const actualVersion = versionValue(
    actual?.actualVersion ?? actual?.creatorVersion,
  );
  const project = versionValue(actual?.projectPath);
  const state = versionValue(actual?.state);
  const status =
    versionValue(actual?.status) ||
    (state === "finished" ? versionValue(actual?.outcome) || state : state);
  const reason = versionValue(actual?.reason) || discovery?.reason;
  const window = versionWindowStatus(actual);
  const milestones: Progress["milestones"] = {
    plan: {
      state: "done",
      detail: automatic
        ? "已确认本轮版本、工程和全平台规则"
        : "已确认此版本的 " + groups.length + " 个执行组合",
    },
  };
  if (automatic) {
    if (target.projectPath)
      milestones.connect = { state: "done", detail: "使用已有工程" };
    else if (actual?.creationReceiptId && project)
      milestones.connect = { state: "done", detail: project };
  } else if (actualVersion && project) {
    milestones.connect = {
      state: "done",
      detail: "执行器已回报实际版本和工程",
    };
  }
  if (
    actualVersion &&
    (actual?.verified === true ||
      discovery?.status === "complete" ||
      discovery?.status === "interrupted")
  )
    milestones.readiness = {
      state: "done",
      detail: "实际 Creator " + actualVersion,
    };
  if (discovery?.status === "complete")
    milestones.cases = {
      state: "done",
      detail: "已发现 " + discovery.platforms.length + " 个平台",
    };
  if (discovery?.status === "interrupted")
    milestones.cases = {
      state: "partial",
      detail: reason || "平台清单读取中断",
    };
  if (window === "窗口已关闭" || actual?.cleanupState === "closed")
    milestones.archive = { state: "done", detail: "Creator 窗口已关闭" };

  const base = {
    labels: automatic ? automaticBuildStages : selectedBuildStages,
    milestones,
  };
  if (status === "stopped")
    return {
      ...base,
      stage: "archive",
      tone: "stopped",
      current: "此版本已停止",
      confirmed: window,
      next: "查看已回报的平台结果",
    };

  let stage: Progress["stage"] = "readiness";
  if (!milestones.connect && !(automatic && target.projectPath))
    stage = "connect";
  if (automatic && milestones.readiness) stage = "cases";
  if (
    discovery?.status === "complete" ||
    (!automatic && (active || status === "running"))
  )
    stage = "build";
  if (
    actual?.state === "finished" ||
    actual?.cleanupState === "closing" ||
    actual?.cleanupState === "unconfirmed"
  )
    stage = "archive";
  if (
    readError ||
    status === "unknown" ||
    (task.lifecycle === "unknown" && status !== "skipped" && !actual?.outcome)
  )
    return {
      ...base,
      stage,
      tone: "unknown",
      current: readError ? "进度回报中断" : "此版本现场待核对",
      confirmed: window,
      next: readError ? "等待工作台重新读取执行器状态" : "查看最后回报与诊断",
    };
  if (!status || status === "pending" || status === "skipped")
    return {
      ...base,
      stage,
      tone: status === "skipped" ? "skipped" : "pending",
      current: status === "skipped" ? "此版本未执行" : "等待派发此版本",
      confirmed: reason,
      next: status === "skipped" ? "查看派发结束原因" : "等待执行器回报",
    };
  if (["opening", "preparing", "connecting", "running"].includes(status)) {
    if (task.lifecycle === "stopping")
      return {
        ...base,
        stage: "archive",
        tone: "active",
        current: "正在停止后续派发，等待当前版本收尾",
        next: "等待执行器确认收尾",
      };
    const stepText = {
      plan: "等待派发",
      connect: automatic ? "等待 Dashboard 建项回报" : "正在接入 Creator",
      readiness: "正在启动并核验 Creator",
      cases: "正在读取 Builder 平台",
      build: active
        ? "正在构建 " + active.title
        : automatic
          ? "已取得平台清单，等待构建回报"
          : "等待此版本构建回报",
      archive:
        actual?.cleanupState === "closing"
          ? "正在关闭 Creator，等待确认收尾"
          : "等待执行器回报收尾",
    };
    return {
      ...base,
      stage,
      tone: "active",
      current: stepText[stage],
      confirmed:
        stage === "build" && native ? "原生任务 #" + native.id : reason,
      next: "等待执行器回报",
      fraction: stage === "build" ? native?.progress : undefined,
    };
  }
  if (
    discovery?.status === "pending" ||
    (!automatic && status === "blocked" && !milestones.readiness)
  )
    return {
      ...base,
      stage,
      tone: "blocked",
      current: "此版本未构建",
      confirmed: reason,
      next: "查看其他版本或本轮诊断",
    };

  if (groups.length)
    milestones.build = {
      state: status === "passed" ? "done" : "blocked",
      detail: "已登记 " + groups.length + " 个构建组合",
    };
  const stillRunning =
    task.lifecycle === "running" || task.lifecycle === "preparing";
  return {
    ...base,
    stage: "archive",
    tone: record || milestones.archive ? "done" : "unreported",
    current: record
      ? "此版本记录可查看"
      : stillRunning
        ? "此版本已结束"
        : "此版本已结束，等待归档回报",
    confirmed: [automaticVersionStatus(version, task), window]
      .filter(Boolean)
      .join(" · "),
    next: "查看各平台结论与产物",
  };
}
