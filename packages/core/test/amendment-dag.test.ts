import path from "node:path";
import { describe, expect, it } from "vitest";
import { evaluateAmendmentGraph } from "../src/amendment-dag.js";
import {
  AUTODESK_DEAL_ID,
  buildAutodeskDealNodes,
  createInjectedDeletedSpanTrap,
} from "../src/deals/autodesk.js";
import { buildIttDealNodes, ITT_DEAL_ID } from "../src/deals/itt.js";
import { AUTODESK_LEGEND, PLAIN_CONFORMED_LEGEND } from "../src/legends.js";
import { readFilingHtml } from "../src/node-io.js";
import { parseRedlineHtml } from "../src/redline-parser.js";
import type { CompiledNode } from "../src/types.js";

const ROOT = process.cwd();

describe("amendment-dag (cycles, overrides, stale propagation, real deals)", () => {
  it("rejects 2-node and 3-node cycles across DEPENDS_ON and OVERRIDES", () => {
    const cycle2: CompiledNode[] = [
      { id: "a", version: 1, kind: "AMOUNT", label: "A", literalValue: "1", edges: [{ kind: "DEPENDS_ON", targetId: "b" }] },
      { id: "b", version: 1, kind: "AMOUNT", label: "B", literalValue: "2", edges: [{ kind: "DEPENDS_ON", targetId: "a" }] },
    ];
    const r2 = evaluateAmendmentGraph({ dealId: "c2", nodes: cycle2, docs: {}, activeVersion: 1 });
    expect(r2.cycleError).toBeDefined();
    expect(r2.cycleError?.length).toBeGreaterThanOrEqual(3);

    const cycle3: CompiledNode[] = [
      { id: "x", version: 1, kind: "AMOUNT", label: "X", literalValue: "1", edges: [{ kind: "DEPENDS_ON", targetId: "y" }] },
      { id: "y", version: 2, kind: "AMOUNT", label: "Y", literalValue: "2", edges: [{ kind: "OVERRIDES", targetId: "z" }] },
      { id: "z", version: 1, kind: "AMOUNT", label: "Z", literalValue: "3", edges: [{ kind: "DEPENDS_ON", targetId: "x" }] },
    ];
    const r3 = evaluateAmendmentGraph({ dealId: "c3", nodes: cycle3, docs: {}, activeVersion: 2 });
    expect(r3.cycleError).toBeDefined();
    expect(r3.cycleError?.length).toBe(4);
  });

  it("propagates SUPERSEDED and cascading STALE status, and blocks invalid overrides", () => {
    const nodes: CompiledNode[] = [
      { id: "v1_base", version: 1, kind: "AMOUNT", label: "Base", literalValue: "100", edges: [] },
      {
        id: "v1_derived",
        version: 1,
        kind: "FORMULA",
        label: "Derived",
        formula: "v1_base * 2",
        edges: [{ kind: "DEPENDS_ON", targetId: "v1_base" }],
      },
      {
        id: "v1_downstream",
        version: 1,
        kind: "FORMULA",
        label: "Downstream",
        formula: "v1_derived + 5",
        edges: [{ kind: "DEPENDS_ON", targetId: "v1_derived" }],
      },
      {
        id: "v2_override",
        version: 2,
        kind: "AMOUNT",
        label: "Amended",
        literalValue: "200",
        edges: [{ kind: "OVERRIDES", targetId: "v1_base" }],
      },
    ];

    const v1 = evaluateAmendmentGraph({ dealId: "t", nodes, docs: {}, activeVersion: 1 });
    expect(v1.nodes["v1_downstream"]?.status).toBe("ACTIVE");
    expect(v1.nodes["v1_downstream"]?.computedValue).toBe("205");

    const v2 = evaluateAmendmentGraph({ dealId: "t", nodes, docs: {}, activeVersion: 2 });
    expect(v2.nodes["v1_base"]?.status).toBe("SUPERSEDED");
    expect(v2.nodes["v1_derived"]?.status).toBe("STALE");
    expect(v2.nodes["v1_downstream"]?.status).toBe("STALE");
    expect(v2.supersededIds).toContain("v1_base");
    expect(v2.staleIds).toContain("v1_derived");
    expect(v2.staleIds).toContain("v1_downstream");

    // Failed provenance override must NOT supersede v1_base
    const badOverrideNodes: CompiledNode[] = [
      { id: "v1_base", version: 1, kind: "AMOUNT", label: "Base", literalValue: "100", edges: [] },
      {
        id: "v2_bad",
        version: 2,
        kind: "AMOUNT",
        label: "Bad",
        literalValue: "999",
        span: {
          docId: "missing_doc",
          docSha256: "0".repeat(64),
          sectionRef: "fake",
          view: "amended",
          expectedMarkup: "INSERTED",
          charStart: 0,
          charEnd: 3,
          htmlByteStart: 0,
          htmlByteEnd: 3,
          rawHtmlSpanSha256: "0".repeat(64),
          verbatimQuote: "999",
        },
        edges: [{ kind: "OVERRIDES", targetId: "v1_base" }],
      },
    ];
    const badRes = evaluateAmendmentGraph({
      dealId: "t2",
      nodes: badOverrideNodes,
      docs: {},
      activeVersion: 2,
    });
    expect(badRes.failedProvenanceIds).toEqual(["v2_bad"]);
    expect(badRes.nodes["v1_base"]?.status).toBe("ACTIVE");
    expect(badRes.supersededIds).toEqual([]);
  });

  it("compiles the real ITT Inc. filings end-to-end across v1 and v2 scenarios", async () => {
    const baseFile = await readFilingHtml(path.join(ROOT, "filings/itt/base_20260218.htm"));
    const am1File = await readFilingHtml(path.join(ROOT, "filings/itt/amendment1_20261203.htm"));
    const baseDoc = parseRedlineHtml("itt_base", baseFile.html, baseFile.rawBytes, PLAIN_CONFORMED_LEGEND);
    const am1Doc = parseRedlineHtml("itt_amendment1", am1File.html, am1File.rawBytes, PLAIN_CONFORMED_LEGEND);

    const nodes = buildIttDealNodes({
      ittBaseDoc: baseDoc,
      ittBaseRawBytes: baseFile.rawBytes,
      ittAmendment1Doc: am1Doc,
      ittAmendment1RawBytes: am1File.rawBytes,
    });
    const docs = { itt_base: baseDoc, itt_amendment1: am1Doc };
    const opts = {
      rawBytesByDoc: { itt_base: baseFile.rawBytes, itt_amendment1: am1File.rawBytes },
    };

    const v1 = evaluateAmendmentGraph({
      dealId: ITT_DEAL_ID,
      nodes,
      docs,
      activeVersion: 1,
      spanGateOptions: opts,
    });
    expect(v1.cycleError).toBeUndefined();
    expect(v1.failedProvenanceIds).toEqual([]);
    expect(v1.nodes["itt_v1_base_2028_wall"]?.computedValue).toBe("2790000000");

    const v2 = evaluateAmendmentGraph({
      dealId: ITT_DEAL_ID,
      nodes,
      docs,
      activeVersion: 2,
      scenarioOverrides: {
        itt_lender_elections: "100000000",
        itt_directed_prepayment: "120000000",
      },
      spanGateOptions: opts,
    });
    expect(v2.cycleError).toBeUndefined();
    expect(v2.failedProvenanceIds).toEqual([]);
    expect(v2.nodes["itt_v1_base_2028_wall"]?.status).toBe("SUPERSEDED");
    expect(v2.nodes["itt_v2_total_outstanding"]?.computedValue).toBe("2790000000");
    expect(v2.nodes["itt_v2_post_election_stub"]?.computedValue).toBe("120000000");
    expect(v2.nodes["itt_v2_amended_2028_wall"]?.computedValue).toBe("0");
    expect(v2.nodes["itt_v2_final_2030_tranche"]?.computedValue).toBe("2670000000");
    expect(v2.nodes["itt_v2_runway_days_gained"]?.computedValue).toBe("880");
  });

  it("compiles real Autodesk Amendment No. 1 and rejects the injected deleted-citation trap", async () => {
    const adskFile = await readFilingHtml(
      path.join(ROOT, "filings/autodesk/amendment1_redline_20260615.htm"),
    );
    const adskDoc = parseRedlineHtml(
      "autodesk_amendment1",
      adskFile.html,
      adskFile.rawBytes,
      AUTODESK_LEGEND,
    );
    const nodes = buildAutodeskDealNodes({
      autodeskDoc: adskDoc,
      autodeskRawBytes: adskFile.rawBytes,
    });
    const docs = { autodesk_amendment1: adskDoc };
    const opts = { rawBytesByDoc: { autodesk_amendment1: adskFile.rawBytes } };

    const v1 = evaluateAmendmentGraph({
      dealId: AUTODESK_DEAL_ID,
      nodes,
      docs,
      activeVersion: 1,
      spanGateOptions: opts,
    });
    expect(v1.failedProvenanceIds).toEqual([]);
    expect(v1.nodes["adsk_v1_facility_fee_365"]?.computedValue).toBe("1520833.33");

    const v2 = evaluateAmendmentGraph({
      dealId: AUTODESK_DEAL_ID,
      nodes,
      docs,
      activeVersion: 2,
      scenarioOverrides: { adsk_assumed_fee_rate: "0.00100" },
      spanGateOptions: opts,
    });
    expect(v2.failedProvenanceIds).toEqual([]);
    expect(v2.nodes["adsk_v1_commitment"]?.status).toBe("SUPERSEDED");
    expect(v2.nodes["adsk_v1_immaterial_sub"]?.status).toBe("SUPERSEDED");
    expect(v2.nodes["adsk_v1_facility_fee_365"]?.status).toBe("STALE");
    expect(v2.nodes["adsk_v2_facility_fee_365"]?.computedValue).toBe("2027777.78");
    expect(v2.nodes["adsk_v2_nominal_annual_lift"]?.computedValue).toBe("500000");

    const trapNode = createInjectedDeletedSpanTrap(adskDoc, adskFile.rawBytes);
    const v2Trap = evaluateAmendmentGraph({
      dealId: AUTODESK_DEAL_ID,
      nodes: [...nodes, trapNode],
      docs,
      activeVersion: 2,
      spanGateOptions: opts,
    });
    expect(v2Trap.failedProvenanceIds).toEqual(["adsk_trap_deleted_citation"]);
    expect(v2Trap.nodes["adsk_trap_deleted_citation"]?.provenancePassed).toBe(false);
  });
});
