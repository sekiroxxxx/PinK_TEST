import { useEffect, useState } from "react";
import type { AutomationTask, TaskRef } from "@qa/automation-contracts";
export function useTasks() {
  const [tasks, setTasks] = useState<AutomationTask[]>([]),
    [errors, setErrors] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const result = await window.qa.listTasks();
        if (live) {
          setTasks(result.tasks);
          setErrors(result.errors);
        }
      } catch (e) {
        if (live) setErrors([e instanceof Error ? e.message : String(e)]);
      }
      if (live) timer = setTimeout(read, 1500);
    }
    void read();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, []);
  return { tasks, errors };
}
