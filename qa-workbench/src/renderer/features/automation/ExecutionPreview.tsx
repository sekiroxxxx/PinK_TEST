import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import {
  collectionMembers,
  type CaseDefinition,
  type Collection,
  type TaskPreview,
} from "@qa/automation-contracts";
import { comparisonKeys, SelectedValues } from "./CollectionSnapshot";
import { statusLabels } from "./presentation";
import type { BuildOrigins } from "./buildStudioModel";
import { memberValues } from "./CollectionSnapshot";

export function ExecutionPreview({
  plan,
  collection,
  definitions,
  totalGroups,
  byTarget,
  adjust,
  previewReady,
  start,
  origins,
  actionHost,
}: {
  plan: TaskPreview;
  collection: Collection;
  definitions: CaseDefinition[];
  totalGroups: number;
  byTarget: boolean;
  adjust: (group?: string, member?: string) => void;
  previewReady: (subset: Collection) => void;
  start: () => void;
  origins?: BuildOrigins;
  actionHost?: HTMLElement | null;
}) {
  const region = useRef<HTMLElement>(null);
  useEffect(() => {
    region.current?.focus({ preventScroll: true });
    region.current?.scrollIntoView({ block: "start" });
  }, [plan]);
  const groups = collection.groups;
  const keys = comparisonKeys(collectionMembers(collection));
  const ready = new Set(
    plan.groups?.filter((g) => g.status === "ready").map((g) => g.groupId),
  );
  function itemRow(item: TaskPreview["items"][number]) {
    const member = groups
      ?.find((g) => g.groupId === item.groupId)
      ?.members.find((m) => m.instanceId === item.instanceId);
    return (
      <p
        key={item.id}
        className={item.status === "blocked" ? "error-text" : undefined}
      >
        {item.title} ·{" "}
        {item.status === "ready" ? "就绪" : statusLabels[item.status]}{" "}
        {item.reason}
        {member && item.status === "blocked" && (
          <button onClick={() => adjust(item.groupId, member.instanceId)}>
            定位受阻成员
          </button>
        )}
      </p>
    );
  }
  const actions = (
    <footer className="toolbar review-actions">
      <button onClick={() => adjust()}>返回调整</button>
      {groups && ready.size > 0 && ready.size < groups.length && (
        <button
          onClick={() =>
            previewReady({
              ...collection,
              groups: groups.filter((g) => ready.has(g.groupId)),
            })
          }
        >
          仅预览就绪组
        </button>
      )}
      <button className="primary" disabled={!plan.canStart} onClick={start}>
        开始执行
      </button>
    </footer>
  );
  return (
    <section
      ref={region}
      tabIndex={-1}
      className="execution-preview review-panel"
      aria-label="执行器确认的计划"
    >
      <header className="review-heading">
        <div>
          <h3>执行器确认的计划</h3>
          <p>
            {byTarget ? "按目标选择范围" : "所选成员 " + plan.selectedCount} ·
            实际展开 {plan.resolvedCount ?? "待确认"} · 计划提交{" "}
            {plan.plannedSubmissions ?? "待确认"}
          </p>
        </div>
        {groups && (
          <small>
            本次预览 {groups.length} / {totalGroups} 个组合
          </small>
        )}
      </header>
      {plan.reason && (
        <p className={plan.canStart ? "hint" : "operation-problem"}>
          {plan.reason}
        </p>
      )}
      {groups?.map((g, index) => {
        const verdict = plan.groups?.find((x) => x.groupId === g.groupId);
        const items = plan.items.filter((item) => item.groupId === g.groupId);
        const status = verdict?.status ?? "pending";
        return (
          <section
            className="execution-group-result review-group"
            key={g.groupId}
            aria-label={g.title + " · 组合预览"}
          >
            <div className="review-group-head">
              <h4>
                <span className="group-position">{index + 1}.</span> {g.title}
              </h4>
              <span className={"review-state " + status}>
                {status === "ready" ? "就绪" : statusLabels[status]}
              </span>
              <strong className="group-submissions">
                计划提交 {verdict?.plannedSubmissions ?? "待确认"}
                {verdict?.plannedSubmissions != null && <small> 次</small>}
              </strong>
            </div>
            {verdict?.reason && (
              <p
                className={status === "blocked" ? "operation-problem" : "hint"}
              >
                {verdict.reason}
              </p>
            )}
            {g.members.map((member) => {
              const definition = definitions.find(
                (d) => d.id === member.caseId,
              );
              return (
                <div className="review-member-values" key={member.instanceId}>
                  <strong>{definition?.title || member.caseId}</strong>
                  {origins && (
                    <small className="studio-origin">
                      {origins[member.instanceId]
                        ? "来自 " +
                          origins[member.instanceId].label +
                          (JSON.stringify(
                            origins[member.instanceId].parameters,
                          ) !== JSON.stringify(member.parameters)
                            ? " · 保存值 " +
                              memberValues(
                                definition,
                                origins[member.instanceId].parameters,
                              )
                            : "")
                        : "本轮临时"}
                    </small>
                  )}
                  <SelectedValues
                    member={member}
                    definition={definition}
                    keys={keys(member)}
                  />
                </div>
              );
            })}
            {items.length > 0 && (
              <details
                className="review-secondary"
                open={items.some((i) => i.status !== "ready")}
              >
                <summary>逐项预检（{items.length}）</summary>
                {items.map(itemRow)}
              </details>
            )}
            <button onClick={() => adjust(g.groupId)}>调整此组</button>
          </section>
        );
      })}
      {plan.items
        .filter((i) => !groups?.some((g) => g.groupId === i.groupId))
        .map(itemRow)}
      {actionHost ? createPortal(actions, actionHost) : actions}
    </section>
  );
}
