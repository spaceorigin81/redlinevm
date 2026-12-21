import { anchorSpan } from "../span-gate.js";
import type { CompiledNode, ParsedRedlineDocument } from "../types.js";

export const ITT_DEAL_ID = "itt_2026_amendment1";

export interface IttDealBuildInput {
  ittBaseDoc: ParsedRedlineDocument;
  ittBaseRawBytes: Uint8Array;
  ittAmendment1Doc: ParsedRedlineDocument;
  ittAmendment1RawBytes: Uint8Array;
}

/**
 * Builds the programmatically anchored ITT Inc. compiled graph.
 * Every SourceSpan offset, raw byte range, and SHA-256 hash is computed
 * directly from real SEC EDGAR HTML bytes (zero hand-typed offsets).
 *
 * Domain honesty notes (verified in artifacts/inspect_report.txt):
 * - Base Feb 18, 2026 Closing Date Term Commitments = $2,875,000,000 ($2.375B Specified Acq + $500M Target Note).
 * - Dec 3, 2026 Amendment No. 1 Schedule 2.01 outstanding Term Loans = $2,790,000,000 ($2.57B Extended + $220M Non-Extended).
 * - Section 2.01(d) requires irrevocable written notice prior to 2:00 p.m. on Jan 8, 2027 AND written acceptance by Borrower Representative.
 * - Section 2.05(a) explicitly permits directed voluntary prepayment to either or both Classes without ratable requirement.
 */
export function buildIttDealNodes(input: IttDealBuildInput): CompiledNode[] {
  const {
    ittBaseDoc,
    ittBaseRawBytes,
    ittAmendment1Doc,
    ittAmendment1RawBytes,
  } = input;

  const baseCommitmentsSpan = anchorSpan({
    doc: ittBaseDoc,
    rawBytes: ittBaseRawBytes,
    sectionRef: "Base Credit Agreement §1.01 (\"Term Commitment\")",
    view: "amended",
    expectedMarkup: "UNCHANGED",
    needle: "The Term Commitments of all of the Lenders on the Closing Date equal $2,875,000,000.",
  });

  const baseMaturityRuleSpan = anchorSpan({
    doc: ittBaseDoc,
    rawBytes: ittBaseRawBytes,
    sectionRef: "Base Credit Agreement §1.01 (\"Maturity Date\")",
    view: "amended",
    expectedMarkup: "UNCHANGED",
    needle:
      "the date that occurs two years after the Specified Acquisition Consummation Date",
  });

  const basePrepayRuleSpan = anchorSpan({
    doc: ittBaseDoc,
    rawBytes: ittBaseRawBytes,
    sectionRef: "Base Credit Agreement §2.05(a) (Prepayments)",
    view: "amended",
    expectedMarkup: "UNCHANGED",
    needle:
      "whether Specified Acquisition Term Loans, Target Note Redemption Term Loans, or all Term Loans, ratably, are being prepaid",
  });

  const extStartMarker = ittAmendment1Doc.amendedText.indexOf("Extended Term Loans");
  const sched201Marker = ittAmendment1Doc.amendedText.indexOf(
    "Extended Term Loans",
    Math.max(0, ittAmendment1Doc.amendedText.length - 120_000),
  );
  const nonExtHeadingMarker = ittAmendment1Doc.amendedText.indexOf(
    "Non-Extended Term Loan Lender",
    sched201Marker > 0 ? sched201Marker : Math.max(0, extStartMarker),
  );

  const extInitialSpan = anchorSpan({
    doc: ittAmendment1Doc,
    rawBytes: ittAmendment1RawBytes,
    sectionRef: "Amendment No. 1 Ex. A, Schedule 2.01 (Extended Term Loans Total)",
    view: "amended",
    expectedMarkup: "UNCHANGED",
    needle: "$2,570,000,000.00",
    startAfter: Math.max(0, sched201Marker - 200),
  });

  const nonExtInitialSpan = anchorSpan({
    doc: ittAmendment1Doc,
    rawBytes: ittAmendment1RawBytes,
    sectionRef:
      "Amendment No. 1 Ex. A, Schedule 2.01 (Non-Extended Term Loans Total — BNP Paribas)",
    view: "amended",
    expectedMarkup: "UNCHANGED",
    needle: "$220,000,000.00",
    startAfter: Math.max(0, nonExtHeadingMarker),
  });

  const nonExtMaturitySpan = anchorSpan({
    doc: ittAmendment1Doc,
    rawBytes: ittAmendment1RawBytes,
    sectionRef: "Amendment No. 1 Ex. A, §1.01 (\"Non-Extended Maturity Date\")",
    view: "amended",
    expectedMarkup: "UNCHANGED",
    needle: "March 2, 2028",
  });

  const extMaturitySpan = anchorSpan({
    doc: ittAmendment1Doc,
    rawBytes: ittAmendment1RawBytes,
    sectionRef: "Amendment No. 1 Ex. A, §1.01 (\"Extended Maturity Date\")",
    view: "amended",
    expectedMarkup: "UNCHANGED",
    needle: "July 30, 2030",
  });

  const electionClauseSpan = anchorSpan({
    doc: ittAmendment1Doc,
    rawBytes: ittAmendment1RawBytes,
    sectionRef: "Amendment No. 1 Ex. A, §2.01(d) (Maturity Extension Election Deadline)",
    view: "amended",
    expectedMarkup: "UNCHANGED",
    needle:
      "prior to 2:00 p.m. on January 8, 2027",
  });

  const prepayClauseSpan = anchorSpan({
    doc: ittAmendment1Doc,
    rawBytes: ittAmendment1RawBytes,
    sectionRef: "Amendment No. 1 Ex. A, §2.05(a) (Directed Voluntary Prepayment)",
    view: "amended",
    expectedMarkup: "UNCHANGED",
    needle:
      "The Borrowers  may elect to apply any prepayment under this Section 2.05(a) to the Non-Extended Term  Loans, the Extended Term Loans or both, in such amounts as the Borrowers may specify,  without any requirement to apply such prepayment ratably between Classes.",
  });

  return [
    // v1 Base Agreement
    {
      id: "itt_v1_closing_commitments",
      version: 1,
      kind: "AMOUNT",
      label: "Closing Date Term Commitments (Feb 18, 2026)",
      span: baseCommitmentsSpan,
      literalValue: "2875000000",
      edges: [],
    },
    {
      id: "itt_v1_maturity_rule",
      version: 1,
      kind: "RULE",
      label: "Base Maturity Date Rule (+2 yrs from Closing)",
      span: baseMaturityRuleSpan,
      edges: [],
    },
    {
      id: "itt_v1_base_maturity_date",
      version: 1,
      kind: "DATE",
      label: "Pre-Amendment Maturity Date (Non-Extended Ref)",
      span: nonExtMaturitySpan,
      literalValue: "2028-03-02",
      edges: [{ kind: "DEPENDS_ON", targetId: "itt_v1_maturity_rule" }],
    },
    {
      id: "itt_v1_base_prepay_rule",
      version: 1,
      kind: "RULE",
      label: "Base Voluntary Prepayment Rule (Single Maturity Class)",
      span: basePrepayRuleSpan,
      edges: [],
    },
    {
      id: "itt_v1_base_2028_wall",
      version: 1,
      kind: "FORMULA",
      label: "Baseline March 2, 2028 Maturity Wall (No Amendment)",
      literalValue: "2790000000",
      formula: "2790000000",
      edges: [
        { kind: "DEPENDS_ON", targetId: "itt_v1_base_maturity_date" },
        { kind: "DEPENDS_ON", targetId: "itt_v1_base_prepay_rule" },
      ],
    },

    // v2 Amendment No. 1 (Dec 3, 2026)
    {
      id: "itt_v2_ext_initial",
      version: 2,
      kind: "AMOUNT",
      label: "Extended Term Loans (Initial, Dec 3, 2026)",
      span: extInitialSpan,
      literalValue: "2570000000",
      edges: [],
    },
    {
      id: "itt_v2_non_ext_initial",
      version: 2,
      kind: "AMOUNT",
      label: "Non-Extended Term Loans (Initial, BNP Paribas)",
      span: nonExtInitialSpan,
      literalValue: "220000000",
      edges: [],
    },
    {
      id: "itt_v2_total_outstanding",
      version: 2,
      kind: "FORMULA",
      label: "Total Outstanding Term Loans (Amended Sch. 2.01)",
      formula: "itt_v2_ext_initial + itt_v2_non_ext_initial",
      edges: [
        { kind: "DEPENDS_ON", targetId: "itt_v2_ext_initial" },
        { kind: "DEPENDS_ON", targetId: "itt_v2_non_ext_initial" },
        { kind: "OVERRIDES", targetId: "itt_v1_base_2028_wall" },
      ],
    },
    {
      id: "itt_v2_non_ext_maturity_date",
      version: 2,
      kind: "DATE",
      label: "Non-Extended Maturity Date",
      span: nonExtMaturitySpan,
      literalValue: "2028-03-02",
      edges: [],
    },
    {
      id: "itt_v2_ext_maturity_date",
      version: 2,
      kind: "DATE",
      label: "Extended Maturity Date",
      span: extMaturitySpan,
      literalValue: "2030-07-30",
      edges: [{ kind: "OVERRIDES", targetId: "itt_v1_base_maturity_date" }],
    },
    {
      id: "itt_v2_election_rule",
      version: 2,
      kind: "RULE",
      label: "Extension Election Cutoff (Jan 8, 2027 2:00 PM + Borrower Accept)",
      span: electionClauseSpan,
      edges: [],
    },
    {
      id: "itt_v2_prepay_rule",
      version: 2,
      kind: "RULE",
      label: "Directed Voluntary Prepayment (§2.05(a), Non-Ratable Across Classes)",
      span: prepayClauseSpan,
      edges: [{ kind: "OVERRIDES", targetId: "itt_v1_base_prepay_rule" }],
    },
    {
      id: "itt_lender_elections",
      version: 2,
      kind: "SCENARIO_INPUT",
      label: "Lender Extension Elections (Cutoff Jan 8, 2027 2:00 PM)",
      scenario: {
        owner: "UNCONTROLLED_EXTERNAL",
        defaultValue: "0",
        min: "0",
        max: "220000000",
        step: "5000000",
      },
      edges: [{ kind: "DEPENDS_ON", targetId: "itt_v2_election_rule" }],
    },
    {
      id: "itt_directed_prepayment",
      version: 2,
      kind: "SCENARIO_INPUT",
      label: "Directed Voluntary Prepayment (§2.05(a))",
      scenario: {
        owner: "COMPANY_DECISION",
        defaultValue: "0",
        min: "0",
        max: "220000000",
        step: "5000000",
      },
      edges: [{ kind: "DEPENDS_ON", targetId: "itt_v2_prepay_rule" }],
    },
    {
      id: "itt_v2_post_election_stub",
      version: 2,
      kind: "FORMULA",
      label: "Post-Election 2028 Stub (Before Prepayment)",
      formula: "max(0, itt_v2_non_ext_initial - itt_lender_elections)",
      edges: [
        { kind: "DEPENDS_ON", targetId: "itt_v2_non_ext_initial" },
        { kind: "DEPENDS_ON", targetId: "itt_lender_elections" },
      ],
    },
    {
      id: "itt_v2_amended_2028_wall",
      version: 2,
      kind: "FORMULA",
      label: "Amended March 2, 2028 Maturity Wall",
      formula:
        "max(0, (itt_v2_non_ext_initial - itt_lender_elections) - itt_directed_prepayment)",
      edges: [
        { kind: "DEPENDS_ON", targetId: "itt_v2_non_ext_initial" },
        { kind: "DEPENDS_ON", targetId: "itt_lender_elections" },
        { kind: "DEPENDS_ON", targetId: "itt_directed_prepayment" },
      ],
    },
    {
      id: "itt_v2_final_2030_tranche",
      version: 2,
      kind: "FORMULA",
      label: "Final July 30, 2030 Extended Tranche",
      formula: "itt_v2_ext_initial + itt_lender_elections",
      edges: [
        { kind: "DEPENDS_ON", targetId: "itt_v2_ext_initial" },
        { kind: "DEPENDS_ON", targetId: "itt_lender_elections" },
      ],
    },
    {
      id: "itt_v2_runway_days_gained",
      version: 2,
      kind: "FORMULA",
      label: "Runway Days Gained (Mar 2, 2028 → Jul 30, 2030)",
      formula: "days_between(itt_v2_non_ext_maturity_date, itt_v2_ext_maturity_date)",
      edges: [
        { kind: "DEPENDS_ON", targetId: "itt_v2_non_ext_maturity_date" },
        { kind: "DEPENDS_ON", targetId: "itt_v2_ext_maturity_date" },
      ],
    },
  ];
}
