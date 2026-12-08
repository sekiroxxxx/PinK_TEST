import type {
  CaseDefinition,
  Collection,
  CollectionMember,
} from "@qa/automation-contracts";
import { displayValue } from "../structured/contract";

export function parameterValue(
  field: CaseDefinition["parameters"],
  value: unknown,
) {
  return field.enumLabels?.[String(value)] ?? displayValue(value);
}

export function memberValues(
  definition: CaseDefinition | undefined,
  parameters: Record<string, unknown>,
) {
  return (
    Object.entries(parameters)
      .map(([key, value]) => {
        const field = definition?.parameters.properties?.[key];
        return (
          (field?.title || key) + "：" + parameterValue(field ?? {}, value)
        );
      })
      .join(" · ") || "无选入参数"
  );
}

// Compare only the fields QA selected for instances of this exact definition.
export function comparisonKeys(members: CollectionMember[]) {
  const keys = new Map<string, Set<string>>();
  for (const member of members) {
    const id = JSON.stringify([member.caseId, member.caseRevision]);
    const fields = keys.get(id) ?? new Set<string>();
    for (const key of Object.keys(member.parameters)) fields.add(key);
    keys.set(id, fields);
  }
  return (member: CollectionMember) => [
    ...(keys.get(JSON.stringify([member.caseId, member.caseRevision])) ?? []),
  ];
}

export function SelectedValues({
  member,
  definition,
  keys,
}: {
  member: CollectionMember;
  definition?: CaseDefinition;
  keys: string[];
}) {
  if (!keys.length) return <span className="hint">无选入参数</span>;
  return (
    <dl className="run-selected-values" aria-label="本轮选值">
      {keys.map((key) => {
        const field = definition?.parameters.properties?.[key];
        const chosen = Object.hasOwn(member.parameters, key);
        return (
          <div key={key}>
            <dt>{field?.title || key}</dt>
            <dd className={chosen ? undefined : "hint"}>
              {chosen
                ? parameterValue(field ?? {}, member.parameters[key])
                : "未选"}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

export function CollectionSnapshot({
  collection,
  definitions,
}: {
  collection: Collection;
  definitions: CaseDefinition[];
}) {
  const memberRow = (m: Collection["cases"][number]) => {
    const definition = definitions.find((d) => d.id === m.caseId);
    return (
      <p key={m.instanceId}>
        {definition?.title || m.caseId} ·{" "}
        {memberValues(definition, m.parameters)}
      </p>
    );
  };
  return collection.groups ? (
    <>
      {collection.groups.map((group, index) => (
        <section key={group.groupId}>
          <h4>
            {index + 1}. {group.title}
          </h4>
          {group.members.map(memberRow)}
        </section>
      ))}
    </>
  ) : (
    <>{collection.cases.map(memberRow)}</>
  );
}
