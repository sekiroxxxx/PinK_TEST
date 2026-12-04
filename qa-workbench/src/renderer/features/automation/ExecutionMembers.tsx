import { useState } from "react";
import type {
  CaseDefinition,
  CollectionMember,
  ExecutionGroup,
} from "@qa/automation-contracts";
import { SchemaInput } from "../structured/SchemaInput";
import { memberValues } from "./CollectionSnapshot";

export function newMember(
  definition: CaseDefinition,
  prepared: boolean,
  useDefaults: boolean,
): CollectionMember {
  return {
    instanceId: crypto.randomUUID(),
    caseId: definition.id,
    ...(prepared && { caseRevision: definition.revision }),
    parameters: useDefaults ? structuredClone(definition.defaults) : {},
  };
}

export function ExecutionMembers({
  definitions,
  members,
  dynamic,
  activeGroup,
  disabled,
  change,
}: {
  definitions: CaseDefinition[];
  members: CollectionMember[];
  dynamic: boolean;
  activeGroup?: ExecutionGroup;
  disabled: boolean;
  change: (value: CollectionMember[]) => void;
}) {
  const [query, setQuery] = useState("");
  const shown = definitions.filter((c) =>
    [
      c.title,
      c.id,
      ...Object.entries(c.parameters.properties ?? {}).flatMap(
        ([key, field]) => [key, field.title],
      ),
    ].some((text) => text?.toLowerCase().includes(query.trim().toLowerCase())),
  );
  const inScope = (c: CaseDefinition) =>
    !activeGroup?.scopeId ||
    !c.groupScopes ||
    c.groupScopes.some((s) => s.id === activeGroup.scopeId);
  function update(id: string, parameters: CollectionMember["parameters"]) {
    change(
      members.map((m) => (m.instanceId === id ? { ...m, parameters } : m)),
    );
  }
  function move(index: number, offset: number) {
    const next = members.slice();
    [next[index], next[index + offset]] = [next[index + offset], next[index]];
    change(next);
  }
  return (
    <div className="collection-columns">
      <section aria-label="基础用例库">
        <h3>基础用例库</h3>
        <input
          aria-label="查找基础用例"
          placeholder="按名称或字段查找"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="toolbar">
          <button
            disabled={disabled}
            onClick={() =>
              change([
                ...members,
                ...shown
                  .filter(
                    (c) =>
                      inScope(c) && !members.some((m) => m.caseId === c.id),
                  )
                  .map((c) => newMember(c, dynamic, !dynamic)),
              ])
            }
          >
            全选
          </button>
          <button disabled={disabled} onClick={() => change([])}>
            {activeGroup ? "清空本组成员" : "清空"}
          </button>
        </div>
        {shown.map((c) => {
          const included = members.some((m) => m.caseId === c.id);
          return (
            <div className="execution-catalog-row" key={c.id}>
              <input
                type="checkbox"
                aria-label={c.title}
                checked={included}
                disabled={disabled || (!included && !inScope(c))}
                onChange={(e) =>
                  change(
                    e.target.checked
                      ? [...members, newMember(c, dynamic, !dynamic)]
                      : members.filter((m) => m.caseId !== c.id),
                  )
                }
              />
              <details>
                <summary>{c.title}</summary>
                <p>{c.summary}</p>
                {c.platforms && <p>适用平台：{c.platforms.join("、")}</p>}
                {c.groupScopes && (
                  <p>
                    组合范围：{c.groupScopes.map((s) => s.title).join("、")}
                  </p>
                )}
                {c.steps.map((s, i) => (
                  <div key={i}>
                    <strong>{s.title}</strong>
                    <p>操作：{s.action}</p>
                    <p>预期：{s.expected}</p>
                  </div>
                ))}
              </details>
            </div>
          );
        })}
      </section>
      <section aria-label="所选成员">
        <h3>
          {activeGroup?.title || "本轮集合"} · {members.length} 项
        </h3>
        {members.map((m, index) => {
          const def = definitions.find((c) => c.id === m.caseId);
          return (
            <section
              key={m.instanceId}
              data-member-id={m.instanceId}
              tabIndex={-1}
            >
              <h4>{def?.title || m.caseId}</h4>
              {dynamic && def && (
                <details>
                  <summary>建议测试输入</summary>
                  <p>
                    {Object.keys(def.defaults).length
                      ? memberValues(def, def.defaults)
                      : "无建议值"}
                  </p>
                </details>
              )}
              {dynamic && def && Object.keys(m.parameters).length > 0 && (
                <button
                  disabled={disabled}
                  onClick={() => update(m.instanceId, {})}
                >
                  清空本项取值
                </button>
              )}
              {def ? (
                <SchemaInput
                  label="本轮取值"
                  schema={def.parameters}
                  fieldGroups={def.fieldGroups}
                  value={m.parameters}
                  disabled={disabled}
                  change={(v) =>
                    update(m.instanceId, v as CollectionMember["parameters"])
                  }
                />
              ) : (
                <p role="alert">当前插件未提供该用例，预览前需要核对。</p>
              )}
              <div className="toolbar">
                <button
                  disabled={disabled || index === 0}
                  onClick={() => move(index, -1)}
                >
                  上移
                </button>
                <button
                  disabled={disabled || index === members.length - 1}
                  onClick={() => move(index, 1)}
                >
                  下移
                </button>
                <button
                  disabled={disabled}
                  onClick={() =>
                    change(members.filter((x) => x.instanceId !== m.instanceId))
                  }
                >
                  移除
                </button>
              </div>
            </section>
          );
        })}
      </section>
    </div>
  );
}
