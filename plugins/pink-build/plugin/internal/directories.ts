import { resolve } from "node:path";
export const distinctDirectories = (paths: string[]) => [
  ...new Map(
    paths.map((p) => {
      const full = resolve(p);
      return [process.platform === "win32" ? full.toLowerCase() : full, full];
    }),
  ).values(),
];
