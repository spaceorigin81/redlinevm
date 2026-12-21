export type RedlineMarkup = "UNCHANGED" | "INSERTED" | "DELETED";
export type DocumentView = "base" | "amended" | "raw";
export type NodeStatus = "ACTIVE" | "SUPERSEDED" | "STALE" | "CONTESTED";
export type EdgeKind = "DEPENDS_ON" | "OVERRIDES";
export type NodeKind = "AMOUNT" | "DATE" | "RULE" | "FORMULA" | "SCENARIO_INPUT";
export type ScenarioOwner =
  | "UNCONTROLLED_EXTERNAL"
  | "COMPANY_DECISION"
  | "ASSUMED_RATING";

export interface RedlineLegendConfig {
  id: string;
  description: string;
  deletedTags: string[];
  deletedStylePattern: RegExp;
  insertedTags: string[];
  insertedStylePattern: RegExp;
  /**
   * Optional per-document matcher verified against real SEC filing bytes.
   * Returning "DELETED" or "INSERTED" activates that state for the element subtree;
   * returning null defers to the default tag/style rules.
   */
  customMatch?: (
    tag: string,
    attrs: Record<string, string>,
    ancestorTags: string[],
  ) => RedlineMarkup | null;
}

export interface RedlineSegment {
  text: string;
  markup: RedlineMarkup;
  rawStart: number;
  rawEnd: number;
  baseStart?: number;
  baseEnd?: number;
  amendedStart?: number;
  amendedEnd?: number;
  htmlByteStart: number;
  htmlByteEnd: number;
  rawHtmlSpanSha256: string;
  htmlEvidence: string;
}

export interface ParsedRedlineDocument {
  docId: string;
  legendId: string;
  charset: string;
  replacementCharCount: number;
  docSha256: string;
  rawText: string;
  baseText: string;
  amendedText: string;
  segments: RedlineSegment[];
}

export interface SourceSpan {
  docId: string;
  docSha256: string;
  sectionRef: string;
  view: DocumentView;
  expectedMarkup: RedlineMarkup;
  charStart: number;
  charEnd: number;
  htmlByteStart: number;
  htmlByteEnd: number;
  rawHtmlSpanSha256: string;
  verbatimQuote: string;
}

export interface ScenarioConfig {
  owner: ScenarioOwner;
  defaultValue: string;
  min?: string;
  max?: string;
  step?: string;
  options?: Array<{ label: string; value: string }>;
}

export interface CompiledEdge {
  kind: EdgeKind;
  targetId: string;
}

export interface CompiledNode {
  id: string;
  version: 1 | 2;
  kind: NodeKind;
  label: string;
  span?: SourceSpan;
  literalValue?: string;
  formula?: string;
  scenario?: ScenarioConfig;
  edges: CompiledEdge[];
}

export interface EvaluatedNode {
  id: string;
  status: NodeStatus;
  computedValue?: string;
  provenancePassed: boolean;
  rejectionReason?: string;
}

export interface GraphAuditReport {
  dealId: string;
  activeVersion: 1 | 2;
  cycleError?: string[];
  nodes: Record<string, EvaluatedNode>;
  failedProvenanceIds: string[];
  supersededIds: string[];
  staleIds: string[];
}

export interface SpanGateResult {
  passed: boolean;
  reason?: string;
}

export interface SpanGateOptions {
  /**
   * Optional raw original HTML bytes keyed by docId. When supplied, SpanGate
   * hashes rawBytes.subarray(htmlByteStart, htmlByteEnd) directly and asserts
   * exact SHA-256 equality with span.rawHtmlSpanSha256.
   */
  rawBytesByDoc?: Record<string, Uint8Array>;
  /**
   * Optional per-span raw HTML byte excerpts keyed by `${docId}:${htmlByteStart}:${htmlByteEnd}`
   * for compact browser bundles where full multi-MB SEC files are not shipped.
   */
  rawByteSlices?: Record<string, Uint8Array>;
}
