import { useId } from "react";
import type { CaseDefinition } from "@qa/automation-contracts";
import { StudioIcon } from "./StudioIcon";
import type { BuildUnit } from "./buildStudioModel";

const categories = [
  { id: "native", title: "终端" },
  { id: "game", title: "应用" },
  { id: "gi", title: "场景" },
  { id: "other", title: "其他平台" },
] as const;

export function creatorPlatformCategory(definition: CaseDefinition) {
  const platform = definition.source?.context.platform;
  const id =
    platform && typeof platform === "object" && "categoryId" in platform
      ? platform.categoryId
      : undefined;
  return categories.find((category) => category.id === id)?.id ?? "other";
}

type PlatformRow = {
  id: string;
  title: string;
  category: (typeof categories)[number]["id"];
  groups: BuildUnit[];
  selected: boolean;
  matches: boolean;
  hits: { key: string; title: string }[];
};

export function BuildPlatformTree({
  rows,
  query,
  onQuery,
  current,
  currentGroup,
  grouped,
  preparing,
  reviewing,
  foldedCategories,
  foldedPlatforms,
  setCategoryFolded,
  setPlatformFolded,
  choosePlatform,
  includePlatform,
  chooseGroup,
  chooseField,
}: {
  rows: PlatformRow[];
  query: string;
  onQuery: (value: string) => void;
  current?: string;
  currentGroup?: string;
  grouped: boolean;
  preparing: boolean;
  reviewing: boolean;
  foldedCategories?: Record<string, boolean>;
  foldedPlatforms?: string[];
  setCategoryFolded: (id: string, folded: boolean) => void;
  setPlatformFolded: (id: string, folded: boolean) => void;
  choosePlatform: (id: string) => void;
  includePlatform: (id: string, included: boolean) => void;
  chooseGroup: (unit: BuildUnit, platform: string) => void;
  chooseField: (key: string, platform: string) => void;
}) {
  const treeId = useId();
  const term = query.trim().toLowerCase();
  const matches = rows.filter(
    (row) =>
      row.matches ||
      (grouped &&
        categories.some(
          (category) =>
            category.id === row.category &&
            category.title.toLowerCase().includes(term),
        )),
  );

  function platformRow(row: PlatformRow) {
    const folded = !!foldedPlatforms?.includes(row.id);
    const expanded = !!term || !folded;
    const groupsId = treeId + "-platform-" + encodeURIComponent(row.id);
    return (
      <div key={row.id}>
        <div className="studio-platform" data-current={row.id === current}>
          {row.groups.length > 0 ? (
            <button
              type="button"
              className="studio-platform-chevron"
              aria-label={row.title + "的组合"}
              aria-expanded={expanded}
              aria-controls={groupsId}
              disabled={reviewing || !!term}
              onClick={() => setPlatformFolded(row.id, expanded)}
            >
              <span aria-hidden="true">{expanded ? "⌄" : "›"}</span>
            </button>
          ) : (
            <span className="studio-platform-chevron" aria-hidden="true" />
          )}
          <button
            type="button"
            className="studio-platform-open"
            aria-current={row.id === current ? true : undefined}
            disabled={reviewing}
            onClick={() => choosePlatform(row.id)}
          >
            <StudioIcon
              name={/android|mobile|ios/i.test(row.id) ? "phone" : "device"}
            />
            <span className="studio-platform-name">{row.title}</span>
            <small>{row.groups.length} 组</small>
          </button>
          <label className="studio-platform-check">
            <input
              aria-label={"选入" + row.title}
              type="checkbox"
              disabled={reviewing}
              checked={row.selected}
              onChange={(event) =>
                includePlatform(row.id, event.target.checked)
              }
            />
          </label>
        </div>
        {row.groups.length > 0 && (
          <div id={groupsId} className="studio-tree-groups" hidden={!expanded}>
            {row.groups.map((group) => (
              <button
                key={group.id}
                type="button"
                aria-pressed={row.id === current && group.id === currentGroup}
                disabled={reviewing}
                onClick={() => chooseGroup(group, row.id)}
              >
                <StudioIcon name="materials" />
                {group.title}
              </button>
            ))}
          </div>
        )}
        {!!term &&
          row.hits.map((hit) => (
            <button
              type="button"
              className="studio-hit text-button"
              key={hit.key}
              disabled={reviewing}
              onClick={() => chooseField(hit.key, row.id)}
            >
              ↳ {hit.title}
            </button>
          ))}
      </div>
    );
  }

  return (
    <>
      <div className="studio-tree-title">
        <h3>平台与组合</h3>
        <small role={term ? "status" : undefined}>
          {preparing && !rows.length
            ? "正在读取平台"
            : term
              ? matches.length + " / " + rows.length + " 个平台"
              : rows.length + " 个平台"}
        </small>
      </div>
      <label className="studio-tree-search">
        <StudioIcon name="search" />
        <input
          aria-label="查找平台、组合或字段"
          placeholder="查找平台、组合或字段"
          value={query}
          onChange={(event) => onQuery(event.target.value)}
        />
      </label>
      {grouped
        ? categories.map((category) => {
            const platforms = matches.filter(
              (row) => row.category === category.id,
            );
            if (!platforms.length) return null;
            const folded =
              foldedCategories?.[category.id] ??
              !platforms.some((row) => row.id === current);
            const expanded = !!term || !folded;
            const contentId = treeId + "-" + category.id;
            return (
              <section
                key={category.id}
                className="studio-platform-category"
                aria-label={category.title}
              >
                <button
                  type="button"
                  className="studio-rail-disclosure"
                  aria-expanded={expanded}
                  aria-controls={contentId}
                  disabled={!!term}
                  onClick={() => setCategoryFolded(category.id, expanded)}
                >
                  <span aria-hidden="true">{expanded ? "⌄" : "›"}</span>
                  <strong>{category.title}</strong>
                  <small>{platforms.length} 个平台</small>
                </button>
                <div id={contentId} hidden={!expanded}>
                  {expanded && platforms.map(platformRow)}
                </div>
              </section>
            );
          })
        : matches.map(platformRow)}
      {term && !matches.length ? (
        <small className="hint" role="status">
          未找到匹配项
        </small>
      ) : !rows.length && !preparing ? (
        <small>获取用例后显示平台</small>
      ) : null}
    </>
  );
}
