import type { OutlineNode } from "../../components/ContentOutline";
import {
  completeParameterConstants,
  type ParameterReferences,
  type ParameterSchema,
} from "./SchemaInput";

export type Option = {
  value: string | number | boolean;
  label: string;
  disabled?: boolean;
  relatedNode?: string;
};
export type EditField = {
  key: string;
  label: string;
  value: unknown;
  display?: string;
  control:
    | "text"
    | "textarea"
    | "number"
    | "toggle"
    | "select"
    | "lines"
    | "reference"
    | "schema"
    | "readonly";
  schema?: ParameterSchema;
  labels?: Record<string, string>;
  references?: ParameterReferences;
  options?: Option[];
  section?: string;
  collapsed?: boolean;
  origin?: string;
  help?: string;
  disabled?: string;
  reset?: boolean;
  condition?: { field: string; equals: unknown; message: string };
};
export type EditAction = {
  secondary?: boolean;
  id: string;
  label: string;
  options?: Option[];
  help?: string;
  destructive?: boolean;
  creates?: boolean;
  schema?: ParameterSchema;
  initial?: unknown;
  labels?: Record<string, string>;
  references?: ParameterReferences;
};
export type EditNode = OutlineNode & {
  nameable?: boolean;
  orderGroup?: string;
  canHaveFolders?: boolean;
  children?: EditNode[];
  fields?: EditField[];
  actions?: EditAction[];
  note?: string;
  selectable?: boolean;
  definitionId?: string;
  associations?: {
    id: string;
    title: string;
    fields: { nodeId: string; field: EditField; source: string }[];
  }[];
};

export function flatten(nodes: EditNode[]): EditNode[] {
  return nodes.flatMap((n) => [n, ...flatten(n.children || [])]);
}
