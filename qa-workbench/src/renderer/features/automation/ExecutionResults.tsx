import type {
  AutomationRecord,
  AutomationTask,
  TaskDetail,
} from "@qa/automation-contracts";
import { collectionMembers } from "@qa/automation-contracts";
import { displayValue } from "../structured/contract";
import { statusLabels } from "./presentation";
import { comparisonKeys, SelectedValues } from "./CollectionSnapshot";

type Item = AutomationTask["items"][number];
type ResultGroup = NonNullable<AutomationTask["groups"]>[number];
type Artifact = AutomationRecord["artifacts"][number];
type EvidenceAccess = {
  artifacts?: Artifact[];
  openArtifact: (a: Artifact) => void;
  busy: boolean;
};
const needsAttention = (status: string) =>
  ["failed", "blocked", "unknown"].includes(status);

function ResultFacts({
  checks = [],
  nativeTasks = [],
  evidence = [],
  artifacts,
  openArtifact,
  busy,
  shared,
}: Pick<ResultGroup, "checks" | "nativeTasks" | "evidence"> &
  EvidenceAccess & { shared?: boolean }) {
  const checkList = (
    <div className="review-checks">
      {checks.map((c) => (
        <div
          key={c.id}
          className={
            needsAttention(c.status) ? "review-check attention" : "review-check"
          }
        >
          <strong>
            {c.title} · {statusLabels[c.status]}
          </strong>
          {c.expected !== undefined && (
            <span>预期：{displayValue(c.expected)}</span>
          )}
          {(c.actual !== undefined || c.status === "unknown") && (
            <span>
              实际：{c.actual === undefined ? "未上报" : displayValue(c.actual)}
            </span>
          )}
          {c.reason && <p>{c.reason}</p>}
        </div>
      ))}
    </div>
  );
  return (
    <>
      {!shared && checks.length > 0 && checkList}
      <div className="review-native-evidence">
        {nativeTasks.map((t) => (
          <p className="review-native" key={t.id}>
            原生任务 {t.id} · {t.state}
            {t.progress !== undefined && t.progress < 1 && (
              <progress
                aria-label={"原生任务进度 " + t.id}
                max={1}
                value={t.progress}
              />
            )}
          </p>
        ))}
        {evidence.map((e, i) => {
          const matches = e.path
            ? artifacts?.filter((a) => a.path === e.path)
            : undefined;
          const artifact = matches?.length === 1 ? matches[0] : undefined;
          return (
            <div key={i} className="review-evidence">
              {(!artifact || e.error || artifact.error) && (
                <p>
                  {e.title}：{e.path || e.error || "未提供文件"}
                </p>
              )}
              {e.path && e.error && <p className="error-text">{e.error}</p>}
              {artifact?.error && (
                <p className="error-text">{artifact.error}</p>
              )}
              {artifact && !e.error && !artifact.error && (
                <button
                  className="text-button"
                  disabled={busy}
                  onClick={() => openArtifact(artifact)}
                >
                  查看{e.title}
                </button>
              )}
            </div>
          );
        })}
      </div>
      {shared && checks.length > 0 && (
        <details
          className="review-secondary"
          open={checks.some((c) => needsAttention(c.status))}
        >
          <summary>组合核验（{checks.length} 项）</summary>
          {checkList}
        </details>
      )}
    </>
  );
}

export function ExecutionResults({
  focusKey,
  detail,
  follow,
  openArtifact,
  busy,
}: {
  focusKey?: string;
  detail: TaskDetail;
  follow: (record: AutomationRecord, item: Item) => void;
  openArtifact: (a: Artifact) => void;
  busy: boolean;
}) {
  const { task, record } = detail;
  const frozen = record?.request.collection.groups;
  const members = record ? collectionMembers(record.request.collection) : [];
  const keys = comparisonKeys(members);
  const evidenceAccess = { artifacts: record?.artifacts, openArtifact, busy };
  const selectedMembers = new Map(
    members.map((m) => [m.instanceId, m] as const),
  );
  const memberRow = (item: Item) => {
    const member = item.instanceId && selectedMembers.get(item.instanceId);
    const linked =
      member &&
      member.caseId === item.caseId &&
      (!frozen ||
        frozen.some(
          (g) =>
            g.groupId === item.groupId &&
            g.members.some((m) => m.instanceId === item.instanceId),
        ));
    return (
      <details
        key={item.id}
        className="record-case-row"
        open={
          needsAttention(item.status) ||
          item.checks.some((c) => needsAttention(c.status))
        }
      >
        <summary>
          {linked &&
          frozen?.some(
            (g) => g.groupId === item.groupId && g.members.length === 1,
          )
            ? "成员核验（" + item.checks.length + " 项）"
            : item.title}{" "}
          · {item.target} · {statusLabels[item.status]}
        </summary>
        {item.reason && <p>{item.reason}</p>}
        {linked && !frozen && (
          <SelectedValues
            member={member}
            definition={record?.cases.find((c) => c.id === member.caseId)}
            keys={keys(member)}
          />
        )}
        {detail.record?.cases
          .filter((c) => c.id === item.caseId)
          .map((definition) => (
            <details key={definition.id}>
              <summary>当轮用例说明</summary>
              <p>{definition.summary}</p>
              <ol>
                {definition.steps.map((step, index) => (
                  <li key={index}>
                    <strong>{step.title}</strong>
                    <p>操作：{step.action}</p>
                    <p>预期：{step.expected}</p>
                  </li>
                ))}
              </ol>
            </details>
          ))}
        <ResultFacts
          checks={item.checks}
          nativeTasks={item.nativeTasks}
          evidence={item.evidence}
          {...evidenceAccess}
        />
        {detail.record && (
          <button onClick={() => follow(detail.record!, item)}>
            转人工补查
          </button>
        )}
      </details>
    );
  };
  // The archive supplies the original order even if a group result is missing.
  // Live group titles and order come from the running task.
  const groups = frozen
    ? [
        ...frozen,
        ...(task.groups ?? []).filter(
          (g) => !frozen.some((f) => f.groupId === g.groupId),
        ),
      ]
    : task.groups;
  if (!groups)
    return (
      <>
        {task.items
          .filter((i) => !focusKey || focusKey === "item:" + i.id)
          .map(memberRow)}
      </>
    );
  const groupIds = new Set(groups.map((g) => g.groupId));
  return (
    <>
      {groups.map((g, i) => {
        if (focusKey && focusKey !== "group:" + g.groupId) return null;
        const result = task.groups?.find((x) => x.groupId === g.groupId);
        const original = frozen?.find((x) => x.groupId === g.groupId);
        const plan = record?.preview.groups?.find(
          (x) => x.groupId === g.groupId,
        );
        const missing =
          task.lifecycle === "finished"
            ? record?.preview.expectedItems?.filter(
                (e) =>
                  e.groupId === g.groupId &&
                  !task.items.some(
                    (item) =>
                      item.id === e.id &&
                      item.groupId === e.groupId &&
                      item.instanceId === e.instanceId,
                  ),
              )
            : undefined;
        return (
          <section
            key={g.groupId}
            className="execution-group-result review-group"
            aria-label={g.title + " · 组合结果"}
          >
            <header className="review-group-head">
              <h3>
                <span className="group-position">{i + 1}.</span> {g.title}
              </h3>
              <span className={"review-state " + (result?.status ?? "unknown")}>
                {result ? statusLabels[result.status] : "未上报组合结果"}
              </span>
              {plan && (
                <span className="group-submissions">
                  计划提交 {plan.plannedSubmissions ?? "待确认"}
                  {plan.plannedSubmissions != null && <small> 次</small>}
                </span>
              )}
            </header>
            {frozen && !original && (
              <p className="operation-problem">此上报组合未列入当轮计划。</p>
            )}
            {result?.reason && (
              <p className="operation-problem">{result.reason}</p>
            )}
            {missing?.map((e) => (
              <p key={e.id} className="operation-problem">
                归档缺少计划执行项：{e.title || e.id}
              </p>
            ))}
            {original?.members.map((m) => {
              const def = record?.cases.find(
                (c) =>
                  c.id === m.caseId &&
                  (!m.caseRevision || c.revision === m.caseRevision),
              );
              return (
                <div className="review-member-values" key={m.instanceId}>
                  <strong>{def?.title || m.caseId}</strong>
                  <SelectedValues member={m} definition={def} keys={keys(m)} />
                </div>
              );
            })}
            {result && (
              <ResultFacts
                checks={result.checks}
                nativeTasks={result.nativeTasks}
                evidence={result.evidence}
                shared
                {...evidenceAccess}
              />
            )}
            {task.items
              .filter((item) => item.groupId === g.groupId)
              .map(memberRow)}
          </section>
        );
      })}
      {task.items
        .filter(
          (item) =>
            (!item.groupId || !groupIds.has(item.groupId)) &&
            (!focusKey || focusKey === "item:" + item.id),
        )
        .map(memberRow)}
    </>
  );
}
