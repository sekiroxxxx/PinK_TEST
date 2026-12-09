import { z } from "zod";
import {
  collectionSchema,
  caseSchema,
  queueDescriptorSchema,
} from "@qa/automation-contracts";
import { targetCaseDraftSchema } from "./targetDrafts.js";
export const savedCollectionSchema = z.object({
  collection: collectionSchema,
  pluginName: z.string(),
  definitions: z.array(caseSchema),
  caseTargets: queueDescriptorSchema.optional(),
  targetDrafts: z.array(targetCaseDraftSchema).optional(),
  target: z.record(z.string(), z.unknown()),
});
export type SavedCollection = z.infer<typeof savedCollectionSchema>;
