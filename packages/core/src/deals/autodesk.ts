import { anchorSpan } from "../span-gate.js";
import type { CompiledNode, ParsedRedlineDocument, SourceSpan } from "../types.js";

export const AUTODESK_DEAL_ID = "autodesk_2026_amendment1";

export const AUTODESK_RATING_TIERS: Array<{ label: string; value: string }> = [
  { label: "Level 1 — A+ / A1 / A+ or above (0.050%)", value: "0.00050" },
  { label: "Level 2 — A / A2 / A (0.065%)", value: "0.00065" },
  { label: "Level 3 — A- / A3 / A- (0.075%)", value: "0.00075" },
  { label: "Level 4 — BBB+ / Baa1 / BBB+ (0.100%)", value: "0.00100" },
  { label: "Level 5 — BBB / Baa2 / BBB or below (0.125%)", value: "0.00125" },
];

export interface AutodeskDealBuildInput {
  autodeskDoc: ParsedRedlineDocument;
  autodeskRawBytes: Uint8Array;
}

/**
 * Builds the programmatically anchored Autodesk Amendment No. 1 compiled graph.
 * Uses real inline redline HTML separation (base drops INSERTED; amended drops DELETED).
 */
export function buildAutodeskDealNodes(input: AutodeskDealBuildInput): CompiledNode[] {
  const { autodeskDoc, autodeskRawBytes } = input;

  // In both views, occurrence 0 is the Amendment No. 1 recital (UNCHANGED);
  // occurrence 1 is the Exhibit A cover (DELETED $1.5B in base, INSERTED $2.0B in amended).
  const v1CommitmentSpan = anchorSpan({
    doc: autodeskDoc,
    rawBytes: autodeskRawBytes,
    sectionRef: "Exhibit A Cover (Stricken Base Commitment)",
    view: "base",
    expectedMarkup: "DELETED",
    needle: "1,500,000,000",
    occurrence: 1,
  });

  const v2CommitmentSpan = anchorSpan({
    doc: autodeskDoc,
    rawBytes: autodeskRawBytes,
    sectionRef: "Exhibit A Cover (Double-Underlined Amended Commitment)",
    view: "amended",
    expectedMarkup: "INSERTED",
    needle: "2,000,000,000",
    occurrence: 1,
  });

  const v2CommitmentLiftSpan = anchorSpan({
    doc: autodeskDoc,
    rawBytes: autodeskRawBytes,
    sectionRef: "Amendment No. 1 Recitals (New Commitments)",
    view: "amended",
    expectedMarkup: "UNCHANGED",
    needle: "$500,000,000 in new Commitments",
  });

  const v1ImmaterialSpan = anchorSpan({
    doc: autodeskDoc,
    rawBytes: autodeskRawBytes,
    sectionRef: "§1.01 (\"Immaterial Subsidiary\" — Stricken Base Text)",
    view: "base",
    expectedMarkup: "DELETED",
    needle: "of the Borrower having assets with a book value of $200,000,000\nor less",
  });

  const v2ImmaterialSpan = anchorSpan({
    doc: autodeskDoc,
    rawBytes: autodeskRawBytes,
    sectionRef: "§1.01 (\"Immaterial Subsidiary\" — Inserted Amended Text)",
    view: "amended",
    expectedMarkup: "INSERTED",
    needle: "that is not a Significant Subsidiary",
  });

  const v2CertainFundsSpan = anchorSpan({
    doc: autodeskDoc,
    rawBytes: autodeskRawBytes,
    sectionRef: "§1.01 (\"Matterhorn Certain Funds Sublimit\")",
    view: "amended",
    expectedMarkup: "INSERTED",
    needle: "$1,000,000,000",
  });

  const facilityFeeRuleSpan = anchorSpan({
    doc: autodeskDoc,
    rawBytes: autodeskRawBytes,
    sectionRef: "§2.03(a) (Facility Fee — Full Commitment, Used or Unused)",
    view: "amended",
    expectedMarkup: "UNCHANGED",
    needle: "on the aggregate amount of such Lender\u2019s Commitment (whether used or unused)",
  });

  const actual360RuleSpan = anchorSpan({
    doc: autodeskDoc,
    rawBytes: autodeskRawBytes,
    sectionRef: "§2.12(b) (Facility Fee Day-Count Basis — Actual/360)",
    view: "amended",
    expectedMarkup: "UNCHANGED",
    needle:
      "and of Facility Fees shall be made by the Agent on the basis of a year of 360 days",
  });

  const ratingGridSpan = anchorSpan({
    doc: autodeskDoc,
    rawBytes: autodeskRawBytes,
    sectionRef: "§1.01 (\"Applicable Percentage\" Rating Grid — 0.050%–0.125%)",
    view: "amended",
    expectedMarkup: "UNCHANGED",
    needle: "0.050",
  });

  return [
    // v1 Base Revolving Credit Agreement (May 8, 2025)
    {
      id: "adsk_v1_commitment",
      version: 1,
      kind: "AMOUNT",
      label: "Base Aggregate Commitments (May 8, 2025)",
      span: v1CommitmentSpan,
      literalValue: "1500000000",
      edges: [],
    },
    {
      id: "adsk_v1_immaterial_sub",
      version: 1,
      kind: "RULE",
      label: "Base Immaterial Subsidiary ($200M book value)",
      span: v1ImmaterialSpan,
      edges: [],
    },
    {
      id: "adsk_facility_fee_rule",
      version: 1,
      kind: "RULE",
      label: "§2.03(a) Facility Fee (Full Commitment, Used or Unused)",
      span: facilityFeeRuleSpan,
      edges: [],
    },
    {
      id: "adsk_actual_360_rule",
      version: 1,
      kind: "RULE",
      label: "§2.12(b) Actual/360 Day-Count Basis",
      span: actual360RuleSpan,
      edges: [],
    },
    {
      id: "adsk_assumed_fee_rate",
      version: 1,
      kind: "SCENARIO_INPUT",
      label: "Assumed Facility Fee Rate (§1.01 Applicable Percentage Grid)",
      span: ratingGridSpan,
      scenario: {
        owner: "ASSUMED_RATING",
        defaultValue: "0.00100",
        options: AUTODESK_RATING_TIERS,
      },
      edges: [],
    },
    {
      id: "adsk_v1_facility_fee_365",
      version: 1,
      kind: "FORMULA",
      label: "Base Facility Fee (365-Day Actual/360)",
      formula: "round(adsk_v1_commitment * adsk_assumed_fee_rate * 365 / 360, 2)",
      edges: [
        { kind: "DEPENDS_ON", targetId: "adsk_v1_commitment" },
        { kind: "DEPENDS_ON", targetId: "adsk_assumed_fee_rate" },
        { kind: "DEPENDS_ON", targetId: "adsk_facility_fee_rule" },
        { kind: "DEPENDS_ON", targetId: "adsk_actual_360_rule" },
      ],
    },

    // v2 Amendment No. 1 (June 15, 2026)
    {
      id: "adsk_v2_commitment",
      version: 2,
      kind: "AMOUNT",
      label: "Amended Aggregate Commitments (June 15, 2026)",
      span: v2CommitmentSpan,
      literalValue: "2000000000",
      edges: [{ kind: "OVERRIDES", targetId: "adsk_v1_commitment" }],
    },
    {
      id: "adsk_v2_commitment_lift",
      version: 2,
      kind: "AMOUNT",
      label: "Incremental New Commitments (+$500M)",
      span: v2CommitmentLiftSpan,
      literalValue: "500000000",
      edges: [{ kind: "DEPENDS_ON", targetId: "adsk_v2_commitment" }],
    },
    {
      id: "adsk_v2_certain_funds_sublimit",
      version: 2,
      kind: "AMOUNT",
      label: "Matterhorn Certain Funds Sublimit (Part of Commitments)",
      span: v2CertainFundsSpan,
      literalValue: "1000000000",
      edges: [{ kind: "DEPENDS_ON", targetId: "adsk_v2_commitment" }],
    },
    {
      id: "adsk_v2_immaterial_sub",
      version: 2,
      kind: "RULE",
      label: "Amended Immaterial Subsidiary (Not a Significant Subsidiary)",
      span: v2ImmaterialSpan,
      edges: [{ kind: "OVERRIDES", targetId: "adsk_v1_immaterial_sub" }],
    },
    {
      id: "adsk_v2_facility_fee_365",
      version: 2,
      kind: "FORMULA",
      label: "Amended Facility Fee (365-Day Actual/360)",
      formula: "round(adsk_v2_commitment * adsk_assumed_fee_rate * 365 / 360, 2)",
      edges: [
        { kind: "DEPENDS_ON", targetId: "adsk_v2_commitment" },
        { kind: "DEPENDS_ON", targetId: "adsk_assumed_fee_rate" },
        { kind: "DEPENDS_ON", targetId: "adsk_facility_fee_rule" },
        { kind: "DEPENDS_ON", targetId: "adsk_actual_360_rule" },
      ],
    },
    {
      id: "adsk_v2_nominal_annual_lift",
      version: 2,
      kind: "FORMULA",
      label: "Annualized Nominal Fee Lift on +$500M (360/360)",
      formula: "round(adsk_v2_commitment_lift * adsk_assumed_fee_rate, 2)",
      edges: [
        { kind: "DEPENDS_ON", targetId: "adsk_v2_commitment_lift" },
        { kind: "DEPENDS_ON", targetId: "adsk_assumed_fee_rate" },
      ],
    },
  ];
}

/**
 * Deliberately constructs a hallucinated/invalid citation claiming the stricken
 * `$1,500,000,000` commitment is active in `view: "amended"` to prove live SpanGate rejection.
 */
export function createInjectedDeletedSpanTrap(
  autodeskDoc: ParsedRedlineDocument,
  autodeskRawBytes: Uint8Array,
): CompiledNode {
  const baseDeletedSpan: SourceSpan = anchorSpan({
    doc: autodeskDoc,
    rawBytes: autodeskRawBytes,
    sectionRef: "Exhibit A Cover (TRAP: Stricken $1.5B Cited in Amended View)",
    view: "base",
    expectedMarkup: "DELETED",
    needle: "1,500,000,000",
    occurrence: 1,
  });

  const trappedSpan: SourceSpan = {
    ...baseDeletedSpan,
    view: "amended",
    expectedMarkup: "DELETED",
  };

  return {
    id: "adsk_trap_deleted_citation",
    version: 2,
    kind: "AMOUNT",
    label: "Hallucination Trap: Stricken $1.5B Cited as Amended",
    span: trappedSpan,
    literalValue: "1500000000",
    edges: [],
  };
}
