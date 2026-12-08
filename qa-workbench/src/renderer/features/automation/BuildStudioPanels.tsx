import { useState } from "react";
import type {
  CaseDefinition,
  CollectionMember,
  ParameterSchema,
} from "@qa/automation-contracts";
import type {
  BuildChain,
  BuildTarget,
  BuildOrigins,
  BuildUnit,
} from "./buildStudioModel";
import { Dialog } from "../../components/Dialog";
import { SchemaInput, initialParameter } from "../structured/SchemaInput";
import {
  memberValues,
  parameterValue,
  SelectedValues,
} from "./CollectionSnapshot";
export function BuildValue({
  label,
  schema,
  value,
  change,
}: {
  label: string;
  schema: ParameterSchema;
  value: unknown;
  change: (next: unknown) => void;
}) {
  if (
    schema.type === "boolean" &&
    !schema.oneOf &&
    !("const" in schema) &&
    (!schema.enum ||
      (schema.enum.length === 2 &&
        schema.enum.includes(true) &&
        schema.enum.includes(false)))
  ) {
    return (
      <div role="group" aria-label={label} className="studio-bool">
        {[false, true].map((v) => (
          <button
            type="button"
            key={String(v)}
            aria-pressed={value === v}
            onClick={() => change(v)}
          >
            {schema.enumLabels?.[String(v)] || (v ? "开" : "关")}
          </button>
        ))}
      </div>
    );
  }
  return (
    <SchemaInput label={label} schema={schema} value={value} change={change} />
  );
}
export function BuildFieldTable({
  definition: d,
  member: m,
  only,
  term,
  updateParam,
}: {
  definition: CaseDefinition;
  member?: CollectionMember;
  only: boolean;
  term: string;
  updateParam: (
    d: CaseDefinition,
    m: CollectionMember | undefined,
    key: string,
    v: unknown,
    enabled: boolean,
  ) => void;
}) {
  const props = d.parameters.properties ?? {},
    grouped = new Set(d.fieldGroups?.flatMap((g) => g.fieldIds));
  const sections = [
    ...(d.fieldGroups ?? []),
    {
      title: d.fieldGroups?.length ? "其他配置" : "配置项",
      fieldIds: Object.keys(props).filter((k) => !grouped.has(k)),
    },
  ];
  return sections.map((section, i) => {
    const keys = section.fieldIds.filter(
      (k) =>
        props[k] &&
        (!only || Object.hasOwn(m?.parameters ?? {}, k)) &&
        (!term ||
          [k, props[k].title ?? "", d.title].some((v) =>
            v.toLowerCase().includes(term),
          )),
    );
    return (
      keys.length > 0 && (
        <section className="studio-fields" key={i}>
          {d.fieldGroups?.length ? <h4>{section.title}</h4> : null}
          {keys.map((k) => {
            const schema = props[k],
              present = Object.hasOwn(m?.parameters ?? {}, k),
              label = schema.title || k;
            return (
              <div className="studio-field-row" key={k} data-field-key={k}>
                <label className="studio-check">
                  <input
                    type="checkbox"
                    checked={present}
                    aria-label={"选入" + label}
                    onChange={(e) =>
                      updateParam(
                        d,
                        m,
                        k,
                        Object.hasOwn(d.defaults, k)
                          ? d.defaults[k]
                          : initialParameter(schema),
                        e.target.checked,
                      )
                    }
                  />
                  <span className="studio-field-label">
                    {label}
                    <small>{k}</small>
                  </span>
                </label>
                {present ? (
                  <BuildValue
                    label={label}
                    schema={schema}
                    value={m!.parameters[k]}
                    change={(v) => updateParam(d, m, k, v, true)}
                  />
                ) : (
                  <small>未选入</small>
                )}
              </div>
            );
          })}
        </section>
      )
    );
  });
}

export function BuildUnitList({
  units,
  defs,
  origins,
  excluded,
  preview,
  select,
  exclude,
  move,
  remove,
}: {
  units: BuildUnit[];
  defs: CaseDefinition[];
  origins: BuildOrigins;
  excluded: Set<string>;
  preview: boolean;
  select: (u: BuildUnit) => void;
  exclude: (ids: string[], off: boolean) => void;
  move: (id: string) => void;
  remove?: (unit: BuildUnit) => void;
}) {
  return units.map((u, i) => {
    const off = excluded.has(u.id);
    return (
      <section className={"studio-unit" + (off ? " excluded" : "")} key={u.id}>
        <div className="studio-unit-line">
          <span className="studio-index">{i + 1}</span>
          <div>
            <button className="text-button" onClick={() => select(u)}>
              {u.title}
            </button>
            <small>
              {u.members
                .map((m) =>
                  memberValues(
                    defs.find((d) => d.id === m.caseId),
                    m.parameters,
                  ),
                )
                .join(" · ") || "尚未选入字段"}
            </small>
          </div>
          <input
            aria-label={"本轮选入第 " + (i + 1) + " 组 " + u.title}
            type="checkbox"
            disabled={preview}
            checked={!off}
            onChange={() => exclude([u.id], !off)}
          />
        </div>
        <details className="studio-unit-detail">
          <summary
            aria-label={"第 " + (i + 1) + " 组详情与操作"}
            title="组合详情与操作"
          >
            •••
          </summary>
          {u.members.map((m) => {
            const d = defs.find((d) => d.id === m.caseId),
              origin = origins[m.instanceId];
            return (
              <div className="studio-unit-member" key={m.instanceId}>
                <small>
                  {origin ? "来自 " + origin.label : "本轮临时"} ·{" "}
                  {d?.title ?? m.caseId}
                </small>
                <SelectedValues
                  member={m}
                  definition={d}
                  keys={Object.keys(m.parameters)}
                />
                <SelectedValues
                  member={m}
                  definition={d}
                  keys={Object.keys(m.parameters)}
                />
                {origin &&
                  [
                    ...new Set([
                      ...Object.keys(origin.parameters),
                      ...Object.keys(m.parameters),
                    ]),
                  ]
                    .filter(
                      (k) =>
                        JSON.stringify(origin.parameters[k]) !==
                        JSON.stringify(m.parameters[k]),
                    )
                    .map((k) => (
                      <small key={k}>
                        保存值{" "}
                        {Object.hasOwn(origin.parameters, k)
                          ? memberValues(d, { [k]: origin.parameters[k] })
                          : "未选"}{" "}
                        → 本轮{" "}
                        {Object.hasOwn(m.parameters, k)
                          ? memberValues(d, { [k]: m.parameters[k] })
                          : "未选"}
                      </small>
                    ))}
              </div>
            );
          })}
          {remove && (
            <button className="text-button" onClick={() => remove(u)}>
              从集合移除
            </button>
          )}
          {i > 0 && !preview && (
            <button className="text-button" onClick={() => move(u.id)}>
              上移此组
            </button>
          )}
        </details>
      </section>
    );
  });
}

export function TargetFields({
  title,
  keys,
  chain,
  target,
  apply,
  close,
}: {
  title: string;
  keys: string[];
  chain: BuildChain;
  target: BuildTarget;
  apply: (v: BuildTarget) => void;
  close: () => void;
}) {
  const [value, setValue] = useState(target);
  return (
    <Dialog
      title={title}
      onClose={close}
      footer={
        <>
          <button onClick={close}>取消</button>
          <button
            className="primary"
            onClick={() => {
              apply(value);
              close();
            }}
          >
            用于本轮
          </button>
        </>
      }
    >
      <div className="studio-form">
        {keys.map((key) => {
          const schema = chain.targetSchema.properties?.[key];
          if (!schema) return null;
          return (
            <SchemaInput
              key={key}
              label={schema.title || key}
              schema={{
                ...schema,
                ...(key === "projectPath" && { format: "directory" }),
              }}
              value={value[key]}
              change={(v) => setValue({ ...value, [key]: v })}
            />
          );
        })}
      </div>
    </Dialog>
  );
}

type ComparisonColumn = {
  unit: BuildUnit;
  position: number;
  members: CollectionMember[];
};

function comparableColumns(units: BuildUnit[], definition: CaseDefinition) {
  return units
    .map((unit, index) => ({
      unit,
      position: index + 1,
      members: unit.members.filter(
        (member) =>
          member.caseId === definition.id &&
          (!member.caseRevision || member.caseRevision === definition.revision),
      ),
    }))
    .filter((column) => column.members.length > 0);
}

function comparisonValue(value: unknown) {
  return JSON.stringify(value, (_key, entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry))
      return entry;
    return Object.fromEntries(
      Object.keys(entry)
        .sort()
        .map((key) => [key, entry[key]]),
    );
  });
}

function columnValues(column: ComparisonColumn, key: string) {
  const values = column.members
    .filter((member) => Object.hasOwn(member.parameters, key))
    .map((member) => member.parameters[key]);
  return new Map(values.map((value) => [comparisonValue(value), value]));
}

function ComparisonTable({
  definition,
  available,
}: {
  definition: CaseDefinition;
  available: ComparisonColumn[];
}) {
  const [included, setIncluded] = useState<string[]>();
  const [baseline, setBaseline] = useState("");
  const [query, setQuery] = useState("");
  const [section, setSection] = useState("");
  const [differencesOnly, setDifferencesOnly] = useState(true);
  const [choices, setChoices] = useState<string[]>();
  const chosen = available.filter(
    ({ unit }) => !included || included.includes(unit.id),
  );
  const participating = chosen.length >= 2 ? chosen : available;
  const reference =
    participating.find(({ unit }) => unit.id === baseline) ?? participating[0];
  const columns = [
    reference,
    ...participating.filter((column) => column !== reference),
  ];
  const properties = definition.parameters.properties ?? {};
  const keys = [
    ...new Set([
      ...Object.keys(properties),
      ...available.flatMap((column) =>
        column.members.flatMap((member) => Object.keys(member.parameters)),
      ),
    ]),
  ];
  const assigned = new Set(
    definition.fieldGroups?.flatMap((group) => group.fieldIds),
  );
  const sections = [
    ...(definition.fieldGroups ?? []),
    {
      title: definition.fieldGroups?.length ? "其他配置" : "配置项",
      fieldIds: keys.filter((key) => !assigned.has(key)),
    },
  ].map((group, index) => ({ ...group, id: String(index + 1) }));
  const term = query.trim().toLowerCase();
  const rows = sections.flatMap((group) =>
    group.fieldIds
      .filter((key) => keys.includes(key))
      .map((key) => {
        const cells = columns.map((column) => columnValues(column, key));
        const signatures = cells.map((cell) =>
          JSON.stringify([...cell.keys()].sort()),
        );
        return {
          group: group.id,
          key,
          label: properties[key]?.title || key,
          cells,
          different: signatures.map((value) => value !== signatures[0]),
        };
      }),
  );
  const differences = rows.filter((row) => row.different.some(Boolean)).length;
  const visible = rows.filter(
    (row) =>
      (!section || row.group === section) &&
      (!differencesOnly || row.different.some(Boolean)) &&
      (!term ||
        [row.key, row.label].some((value) =>
          value.toLowerCase().includes(term),
        )),
  );
  const columnLabel = ({ unit, position }: ComparisonColumn) =>
    position + ". " + unit.title;
  return (
    <section
      className="studio-comparison"
      aria-label={definition.title + "组合对照"}
    >
      <div className="studio-compare-controls">
        <button
          onClick={() => setChoices(participating.map(({ unit }) => unit.id))}
        >
          参与对照 {participating.length} / {available.length} 组
        </button>
        <label>
          基线组合
          <select
            aria-label="基线组合"
            value={reference.unit.id}
            onChange={(e) => setBaseline(e.target.value)}
          >
            {participating.map((column) => (
              <option key={column.unit.id} value={column.unit.id}>
                {columnLabel(column)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="studio-compare-controls">
        <input
          type="search"
          aria-label="查找字段名称或标识"
          placeholder="查找字段名称或标识"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {sections.filter((group) => group.fieldIds.length).length > 1 && (
          <select
            aria-label="字段分组"
            value={section}
            onChange={(e) => setSection(e.target.value)}
          >
            <option value="">所有字段组</option>
            {sections
              .filter((group) => group.fieldIds.length)
              .map((group) => (
                <option key={group.id} value={group.id}>
                  {group.title}
                </option>
              ))}
          </select>
        )}
        <label>
          <input
            type="checkbox"
            checked={differencesOnly}
            onChange={(e) => setDifferencesOnly(e.target.checked)}
          />
          只看差异
        </label>
      </div>
      <p className="hint" role="status">
        显示 {visible.length} / {rows.length} 个字段 · {differences}{" "}
        个字段有差异
      </p>
      {visible.length > 0 ? (
        <>
          <small>◆ 与基线不同 · 未选表示此组合未指定该字段</small>
          <div
            className="studio-compare-scroll"
            role="region"
            aria-label="组合字段差异表，可横向滚动"
            tabIndex={0}
          >
            <table
              className="studio-compare-matrix"
              aria-label={definition.title + "字段对照"}
            >
              <thead>
                <tr>
                  <th scope="col">字段</th>
                  {columns.map((column, index) => (
                    <th scope="col" key={column.unit.id}>
                      {columnLabel(column)}
                      {index === 0 && <small>基线</small>}
                    </th>
                  ))}
                </tr>
              </thead>
              {sections.map((group) => {
                const fields = visible.filter((row) => row.group === group.id);
                if (!fields.length) return null;
                return (
                  <tbody key={group.id}>
                    {definition.fieldGroups?.length ? (
                      <tr className="studio-compare-section">
                        <th scope="rowgroup">{group.title}</th>
                        <td colSpan={columns.length} />
                      </tr>
                    ) : null}
                    {fields.map(({ key, label, cells, different }) => (
                      <tr key={key}>
                        <th scope="row">
                          {label}
                          {label !== key && <small title={key}>{key}</small>}
                        </th>
                        {cells.map((values, index) => (
                          <td
                            key={columns[index].unit.id}
                            data-difference={different[index]}
                          >
                            {different[index] && (
                              <span aria-label="与基线不同">◆ </span>
                            )}
                            {values.size
                              ? [...values.values()]
                                  .map((value) =>
                                    parameterValue(
                                      properties[key] ?? {},
                                      value,
                                    ),
                                  )
                                  .join(" / ")
                              : "未选"}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                );
              })}
            </table>
          </div>
        </>
      ) : (
        <p className="hint">
          {differencesOnly
            ? "当前筛选没有差异。可查看全部字段。"
            : "当前筛选没有匹配字段。"}
        </p>
      )}
      {choices && (
        <Dialog
          title="选择参与对照的组合"
          onClose={() => setChoices(undefined)}
          footer={
            <>
              <button onClick={() => setChoices(undefined)}>取消</button>
              <button
                className="primary"
                disabled={choices.length < 2}
                onClick={() => {
                  setIncluded(choices);
                  setChoices(undefined);
                }}
              >
                应用
              </button>
            </>
          }
        >
          <fieldset className="plain-fieldset studio-compare-choices">
            <legend>至少选择两个组合</legend>
            {available.map((column) => (
              <label key={column.unit.id}>
                <input
                  type="checkbox"
                  checked={choices.includes(column.unit.id)}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setChoices((previous) =>
                      checked
                        ? [...(previous ?? []), column.unit.id]
                        : previous?.filter((id) => id !== column.unit.id),
                    );
                  }}
                />
                {columnLabel(column)}
              </label>
            ))}
          </fieldset>
        </Dialog>
      )}
    </section>
  );
}

export function BuildComparison({
  units,
  definitions,
}: {
  units: BuildUnit[];
  definitions: CaseDefinition[];
}) {
  const tables = definitions.flatMap((definition) => {
    const columns = comparableColumns(units, definition);
    return columns.length >= 2
      ? [
          <ComparisonTable
            key={definition.id + ":" + definition.revision}
            definition={definition}
            available={columns}
          />,
        ]
      : [];
  });
  return tables.length > 0 ? (
    tables
  ) : (
    <p className="hint">此平台需要至少两个使用同一用例定义的组合。</p>
  );
}
