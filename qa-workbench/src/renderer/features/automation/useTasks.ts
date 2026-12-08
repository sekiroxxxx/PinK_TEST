import { useEffect, useState } from "react";
import type { AutomationTask } from "@qa/automation-contracts";
export function useTasks(visible = true) {
  const [tasks, setTasks] = useState<AutomationTask[]>([]),
    [errors, setErrors] = useState<string[]>([]),
    [loading, setLoading] = useState(true);
  useEffect(() => {
    if (!visible) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function read(source?: "archive") {
      try {
        const result = source
          ? await window.qa.listTasks(source)
          : await window.qa.listTasks();
        if (live) {
          setTasks(result.tasks);
          setErrors(result.errors);
        }
      } catch (e) {
        if (live) setErrors([e instanceof Error ? e.message : String(e)]);
      }
      if (!live) return;
      if (source === "archive") {
        void read();
      } else {
        setLoading(false);
        timer = setTimeout(read, 1500);
      }
    }
    void read("archive");
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [visible]);
  return { tasks, errors, loading };
}
