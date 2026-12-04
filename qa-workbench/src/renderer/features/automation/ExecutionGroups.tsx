import { useState } from "react";
import type {
  CaseDefinition,
  Collection,
  ExecutionGroup,
} from "@qa/automation-contracts";

export function copyGroup(group: ExecutionGroup): ExecutionGroup {
  return {
    ...group,
    groupId: crypto.randomUUID(),
    members: group.members.map((member) => ({
      ...structuredClone(member),
      instanceId: crypto.randomUUID(),
    })),
  };
}

export function commonScopes(
  members: Collection["cases"],
  definitions: CaseDefinition[],
) {
  const restrictions = members
    .map((m) => definitions.find((d) => d.id === m.caseId)?.groupScopes)
    .filter((scopes) => scopes !== undefined);
  return restrictions[0]?.filter((scope) =>
    restrictions.every((list) => list.some((s) => s.id === scope.id)),
  );
}

function GroupTitle({
  title,
  rename,
}: {
  title: string;
  rename: (value: string) => void;
}) {
  const [blank, setBlank] = useState(false);
  return (
    <label>
      组合名称
      <input
        value={blank ? "" : title}
        onBlur={() => setBlank(false)}
        onChange={(e) => {
          const name = e.target.value;
          setBlank(!name.trim());
          if (name.trim()) rename(name);
        }}
      />
    </label>
  );
}

export function ExecutionGroups({
  collection,
  active,
  definitions,
  select,
  change,
}: {
  collection: Collection;
  active?: ExecutionGroup;
  definitions: CaseDefinition[];
  select: (id: string) => void;
  change: (value: Collection) => void;
}) {
  const groups = collection.groups ?? [];
  const scopes = new Map(
    definitions.flatMap((d) =>
      (d.groupScopes ?? []).map((s) => [s.id, s.title] as const),
    ),
  );
  const allowed = active && commonScopes(active.members, definitions);
  const index = active ? groups.indexOf(active) : -1;
  const setGroups = (next: ExecutionGroup[]) =>
    change({ ...collection, cases: [], groups: next });
  function update(group: ExecutionGroup) {
    setGroups(groups.map((g) => (g.groupId === group.groupId ? group : g)));
  }
  function add(copy: boolean) {
    const group: ExecutionGroup =
      copy && active
        ? { ...copyGroup(active), title: active.title + " · 副本" }
        : {
            groupId: crypto.randomUUID(),
            title: "组合 " + (groups.length + 1),
            members: collection.cases,
          };
    const compatible = commonScopes(group.members, definitions);
    if (!group.scopeId && compatible?.length === 1)
      group.scopeId = compatible[0].id;
    const next = groups.slice();
    next.splice(copy ? index + 1 : groups.length, 0, group);
    setGroups(next);
    select(group.groupId);
  }
  function move(offset: number) {
    const next = groups.slice();
    [next[index], next[index + offset]] = [next[index + offset], next[index]];
    setGroups(next);
  }
  return (
    <section className="execution-groups" aria-label="执行组合">
      <div className="toolbar">
        <h3>执行组合</h3>
        <button onClick={() => add(false)}>
          {collection.cases.length ? "将当前成员编为一组" : "新建执行组合"}
        </button>
      </div>
      {groups.length > 0 && (
        <div className="toolbar" aria-label="选择要编辑的组合">
          {groups.map((g, i) => (
            <button
              key={g.groupId}
              aria-pressed={active?.groupId === g.groupId}
              onClick={() => select(g.groupId)}
            >
              {i + 1}. {g.title}（{g.members.length} 项）
            </button>
          ))}
        </div>
      )}
      {active && (
        <>
          <div className="toolbar">
            <GroupTitle
              key={active.groupId}
              title={active.title}
              rename={(title) => update({ ...active, title })}
            />
            {(scopes.size > 0 || active.scopeId) && (
              <label>
                组合范围
                <select
                  value={active.scopeId ?? ""}
                  onChange={(e) => {
                    const next = { ...active };
                    if (e.target.value) next.scopeId = e.target.value;
                    else delete next.scopeId;
                    update(next);
                  }}
                >
                  <option value="">未指定</option>
                  {active.scopeId && !scopes.has(active.scopeId) && (
                    <option value={active.scopeId}>
                      {active.scopeId}（原范围）
                    </option>
                  )}
                  {[...scopes].map(([id, title]) => (
                    <option
                      key={id}
                      value={id}
                      disabled={!!allowed && !allowed.some((s) => s.id === id)}
                    >
                      {title}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          <div className="toolbar">
            <button onClick={() => add(true)}>复制组合</button>
            <button disabled={index === 0} onClick={() => move(-1)}>
              上移组合
            </button>
            <button
              disabled={index === groups.length - 1}
              onClick={() => move(1)}
            >
              下移组合
            </button>
            <button
              onClick={() => {
                const next = groups.filter((g) => g.groupId !== active.groupId);
                setGroups(next);
                select(next[Math.min(index, next.length - 1)]?.groupId ?? "");
              }}
            >
              移除组合
            </button>
          </div>
        </>
      )}
    </section>
  );
}
