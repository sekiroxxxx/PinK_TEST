import { z } from "zod";
import { collectionSchema, caseSchema } from "@qa/automation-contracts";
export const savedCollectionSchema = z.object({
  collection: collectionSchema,
  pluginName: z.string(),
  definitions: z.array(caseSchema),
  target: z.record(z.string(), z.unknown()),
});
export type SavedCollection = z.infer<typeof savedCollectionSchema>;
