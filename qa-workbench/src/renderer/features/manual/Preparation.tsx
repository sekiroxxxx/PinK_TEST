import { useState } from "react";
import type { State, Project, Environment } from "../../../shared/model";
import type { Preparation } from "../navigation";
import { Dialog } from "../../components/Dialog";
import { useDraft } from "../../components/useDraft";
import { z } from "zod";
export type PreparedSelection = {
  ids: string[];
  version: string;
  project: Project;
  environment: Environment;
};
export function ManualPreparation({
  context,
  state,
  suspended,
  close,
  target,
  start,
}: {
  context: Preparation;
  state: State;
  suspended: boolean;
  close: () => void;
  target: () => void;
  start: (selection: PreparedSelection) => Promise<boolean>;
}) {
  const project =
    context.target?.project ||
    state.projects.find((p) => p.id === state.selectedProjectId);
  const environment =
    context.target?.environment ||
    state.environments.find((e) => e.id === state.selectedEnvironmentId);
  const form = useDraft(
    "manual-preparation:" +
      (context.mount?.id || (context.blank ? "blank" : context.content.id)) +
      ":" +
      context.candidates.join(",") +
      ":" +
      (environment?.id || "unselected"),
    { version: environment?.version || "", ids: context.candidates },
    z.object({ version: z.string(), ids: z.array(z.string()) }),
  );
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  if (suspended) return null;
  return (
    <Dialog title="准备本轮测试" onClose={close} wide>
      <h2>{context.title}</h2>
      <p>
        {project?.name || "尚未选择项目"} ·{" "}
        {environment?.name || "尚未选择环境"}{" "}
        <button onClick={target}>选择测试目标</button>
      </p>
      <label className="field">
        本轮版本
        <input
          value={form.draft.version}
          onChange={(e) =>
            form.setDraft((d) => ({ ...d, version: e.target.value }))
          }
        />
      </label>
      {context.blank ? (
        <p>空白开始，测试中可以随时补充检查项。</p>
      ) : (
        context.content.groups.map((g) => (
          <section key={g.id}>
            <h3>{g.title}</h3>
            {g.units.map((u) => (
              <label className="check" key={u.id}>
                <input
                  type="checkbox"
                  checked={form.draft.ids.includes(u.id)}
                  onChange={(e) =>
                    form.setDraft((d) => ({
                      ...d,
                      ids: e.target.checked
                        ? [...d.ids, u.id]
                        : d.ids.filter((id) => id !== u.id),
                    }))
                  }
                />
                {u.title}
              </label>
            ))}
          </section>
        ))
      )}
      {error && <p role="alert">{error}</p>}
      <footer className="dialog-actions">
        <button
          className="primary"
          disabled={
            busy ||
            !project ||
            !environment ||
            (!context.blank && !form.draft.ids.length)
          }
          onClick={async () => {
            if (!project || !environment) return;
            setBusy(true);
            setError("");
            try {
              if (await start({ ...form.draft, project, environment })) {
                form.clearDraft();
                close();
              }
            } catch (e) {
              setError(String(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          开始测试
        </button>
      </footer>
    </Dialog>
  );
}
