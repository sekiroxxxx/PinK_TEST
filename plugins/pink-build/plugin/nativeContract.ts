import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
export const executorIdentitySchema = z.object({
  kind: z.literal("pink-build-executor-identity"),
  schemaVersion: z.literal(1),
  capabilityVersion: z.string().min(1),
  implementationSha256: z.string().regex(/^[a-f0-9]{64}$/),
  files: z.array(z.tuple([z.string().min(1), z.string().regex(/^[a-f0-9]{64}$/)])).min(1),
});
export type ExecutorIdentity = z.infer<typeof executorIdentitySchema>;

type NativeContract = {
  getExecutorIdentity(): Promise<ExecutorIdentity>;
  verifyExecutorIdentity(expected: unknown): Promise<ExecutorIdentity>;
  identifyNativeDocument(value: unknown): { format: "steps" | "catalog"; schemaVersion: number };
  validateNativeDocument(value: unknown): { document: Record<string, unknown> };
};
export async function nativeContract(root: string): Promise<NativeContract> {
  const module = await import(
    pathToFileURL(join(root, "dist/executor/native-case-contract.js")).href
  );
  if (
    ![
      "getExecutorIdentity",
      "verifyExecutorIdentity",
      "identifyNativeDocument",
      "validateNativeDocument",
    ].every((key) => typeof module[key] === "function")
  )
    throw new Error("执行后端缺少原生运行合同");
  executorIdentitySchema.parse(await module.getExecutorIdentity());
  return module;
}
