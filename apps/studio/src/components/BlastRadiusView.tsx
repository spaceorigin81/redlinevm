import type { ReactElement } from "react";
import type { CompiledNode, GraphAuditReport } from "@redlinevm/core";
import type { DealKey } from "./DagCanvas";

interface BlastRadiusViewProps {
  deal: DealKey;
  nodes: CompiledNode[];
  report: GraphAuditReport;
  onInspectNode: (nodeId: string) => void;
}

function fmtVal(raw: string | undefined): string {
  if (!raw) return "—";
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const num = Number(raw);
  if (!Number.isFinite(num)) return raw;
  if (raw.includes(".")) {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(num);
  }
  if (num >= 10000) {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
      maximumFractionDigits: 0,
    }).format(num);
  }
  return num.toLocaleString("en-US");
}

interface ConstraintRow {
  nodeId: string;
  clause: string;
  constraint: string;
  owner: string;
  sectionRef: string;
}

const DEAL_CONSTRAINTS: Record<DealKey, ConstraintRow[]> = {
  itt: [
    {
      nodeId: "itt_v2_election_rule",
      clause: "Extension Election Cutoff",
      constraint:
        "Irrevocable written notice prior to 2:00 p.m. on January 8, 2027 AND written acceptance by Borrower Representative.",
      owner: "UNCONTROLLED_EXTERNAL",
      sectionRef: "Am. 1 Ex. A, §2.01(d)",
    },
    {
      nodeId: "itt_v2_prepay_rule",
      clause: "Directed Voluntary Prepayment",
      constraint:
        "Borrowers may direct voluntary prepayment to Non-Extended, Extended, or both Classes without ratable requirement (unspecified = ratable fallback).",
      owner: "COMPANY_DECISION",
      sectionRef: "Am. 1 Ex. A, §2.05(a)",
    },
    {
      nodeId: "itt_v2_non_ext_initial",
      clause: "Non-Extended Lender Concentration",
      constraint:
        "$220,000,000.00 Non-Extended Term Loans held solely by BNP Paribas maturing March 2, 2028.",
      owner: "CONTRACT_FACT",
      sectionRef: "Am. 1 Ex. A, Sch. 2.01",
    },
  ],
  autodesk: [
    {
      nodeId: "adsk_v2_certain_funds_sublimit",
      clause: "Matterhorn Certain Funds Sublimit",
      constraint:
        "$1,000,000,000 sublimit is part of — and NOT in addition to — the $2,000,000,000 aggregate Commitments.",
      owner: "CONTRACT_FACT",
      sectionRef: "Am. 1 Ex. A, §1.01",
    },
    {
      nodeId: "adsk_v2_immaterial_sub",
      clause: "Immaterial Subsidiary Definition Shift",
      constraint:
        "Deletes '$200,000,000 or less' book value test; replaces with 'that is not a Significant Subsidiary'.",
      owner: "CONTRACT_FACT",
      sectionRef: "Am. 1 Ex. A, §1.01",
    },
    {
      nodeId: "adsk_assumed_fee_rate",
      clause: "Facility Fee Rating Grid",
      constraint:
        "Accrues on full Commitment (used or unused) on actual/360 basis across Level 1 (0.050%) to Level 5 (0.125%).",
      owner: "ASSUMED_RATING",
      sectionRef: "Am. 1 Ex. A, §2.03(a) & §2.12(b)",
    },
  ],
};

export function BlastRadiusView({
  deal,
  nodes,
  report,
  onInspectNode,
}: BlastRadiusViewProps): ReactElement {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));

  const overrideRows: Array<{
    oldNode: CompiledNode;
    newNode: CompiledNode;
    oldVal: string;
    newVal: string;
  }> = [];

  for (const n of nodes) {
    if (n.version !== 2) continue;
    for (const e of n.edges) {
      if (e.kind !== "OVERRIDES") continue;
      const target = nodeMap.get(e.targetId);
      if (!target) continue;
      overrideRows.push({
        oldNode: target,
        newNode: n,
        oldVal: fmtVal(report.nodes[target.id]?.computedValue ?? target.literalValue),
        newVal: fmtVal(report.nodes[n.id]?.computedValue ?? n.literalValue),
      });
    }
  }

  const staleNodes = nodes.filter(
    (n) => report.nodes[n.id]?.status === "STALE",
  );
  const constraints = DEAL_CONSTRAINTS[deal];

  return (
    <div className="space-y-3 text-xs">
      {/* Header strip */}
      <div
        className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2"
        style={{
          backgroundColor: "#110e0b",
          border: "1px solid rgba(231,189,100,0.16)",
        }}
      >
        <div>
          <div className="text-[11px] font-mono-tabular uppercase tracking-[0.14em]" style={{ color: "#e7bd64" }}>
            Amendment Blast-Radius Diff · {deal === "itt" ? "ITT Inc. (v1 → v2)" : "Autodesk, Inc. (v1 → v2)"}
          </div>
          <div className="text-[11px] mt-0.5" style={{ color: "rgba(245,244,247,0.58)" }}>
            Deterministic ripple audit across <code className="font-mono-tabular">OVERRIDES</code> and <code className="font-mono-tabular">DEPENDS_ON</code> edges. Click any row to open its Cryptographic Span Inspector.
          </div>
        </div>
        <div className="flex items-center gap-2 text-[10px] font-mono-tabular">
          <span className="px-2 py-0.5" style={{ border: "1px solid rgba(239,68,68,0.4)", color: "#fca5a5" }}>
            {overrideRows.length} OVERRIDDEN
          </span>
          <span className="px-2 py-0.5" style={{ border: "1px solid rgba(245,158,11,0.4)", color: "#fde68a" }}>
            {staleNodes.length} STALE
          </span>
          <span className="px-2 py-0.5" style={{ border: "1px solid rgba(231,189,100,0.35)", color: "#f7e6c4" }}>
            {constraints.length} NEW RULES
          </span>
        </div>
      </div>

      {/* 1. OVERRIDDEN CLAUSES */}
      <section style={{ border: "1px solid rgba(231,189,100,0.16)", backgroundColor: "#1c1713" }}>
        <div
          className="px-3 py-2 text-[10px] font-mono-tabular uppercase tracking-[0.16em]"
          style={{ borderBottom: "1px solid rgba(231,189,100,0.14)", color: "#fca5a5", backgroundColor: "#14100d" }}
        >
          1 · Overridden Clauses (v1 Struck / Superseded → v2 Active)
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead className="text-[10px] font-mono-tabular uppercase" style={{ color: "rgba(245,244,247,0.48)", borderBottom: "1px solid rgba(231,189,100,0.1)" }}>
              <tr>
                <th className="py-2 px-3 font-medium">v1 Prior Clause</th>
                <th className="py-2 px-3 font-medium">v1 Value / Quote</th>
                <th className="py-2 px-3 font-medium">v2 Replacement Clause</th>
                <th className="py-2 px-3 font-medium">v2 Active Value / Quote</th>
              </tr>
            </thead>
            <tbody>
              {overrideRows.map(({ oldNode, newNode, oldVal, newVal }) => (
                <tr
                  key={`${oldNode.id}-${newNode.id}`}
                  onClick={() => onInspectNode(newNode.id)}
                  className="cursor-pointer transition-colors hover:bg-[rgba(231,189,100,0.06)]"
                  style={{ borderBottom: "1px solid rgba(231,189,100,0.08)" }}
                >
                  <td className="py-2.5 px-3 align-top">
                    <div className="font-medium line-through" style={{ color: "#fca5a5" }}>
                      {oldNode.label}
                    </div>
                    <div className="text-[9.5px] font-mono-tabular mt-0.5" style={{ color: "rgba(245,244,247,0.42)" }}>
                      {oldNode.id}
                    </div>
                  </td>
                  <td className="py-2.5 px-3 align-top font-mono-tabular text-[10.5px]" style={{ color: "#ef4444" }}>
                    <span className="line-through">
                      {oldVal !== "—" ? oldVal : oldNode.span?.verbatimQuote.slice(0, 56) ?? "—"}
                    </span>
                  </td>
                  <td className="py-2.5 px-3 align-top">
                    <div className="font-medium" style={{ color: "#f7e6c4" }}>
                      {newNode.label}
                    </div>
                    <div className="text-[9.5px] font-mono-tabular mt-0.5" style={{ color: "#e7bd64" }}>
                      {newNode.span?.sectionRef ?? newNode.id}
                    </div>
                  </td>
                  <td
                    className="py-2.5 px-3 align-top font-mono-tabular text-[10.5px]"
                    style={{
                      color: "#f7e6c4",
                      textDecorationLine: "underline",
                      textDecorationStyle: "double",
                      textDecorationColor: "#e7bd64",
                      textUnderlineOffset: "3px",
                    }}
                  >
                    {newVal !== "—" ? newVal : newNode.span?.verbatimQuote.slice(0, 56) ?? "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* 2. INVALIDATED (STALE) DOWNSTREAM FORMULAS */}
      <section style={{ border: "1px solid rgba(231,189,100,0.16)", backgroundColor: "#1c1713" }}>
        <div
          className="px-3 py-2 text-[10px] font-mono-tabular uppercase tracking-[0.16em]"
          style={{ borderBottom: "1px solid rgba(231,189,100,0.14)", color: "#fde68a", backgroundColor: "#14100d" }}
        >
          2 · Invalidated (STALE) Downstream Formulas
        </div>
        {staleNodes.length === 0 ? (
          <div className="px-3 py-3 text-[11px] font-mono-tabular" style={{ color: "rgba(245,244,247,0.55)" }}>
            Switch contract version to <strong>v2 Amended</strong> in the sidebar to see live stale-premise propagation (on {deal === "itt" ? "ITT v1 baseline formulas are directly SUPERSEDED; on Autodesk the v1 Facility Fee turns STALE" : "Autodesk v1 Facility Fee turns STALE"}).
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead className="text-[10px] font-mono-tabular uppercase" style={{ color: "rgba(245,244,247,0.48)", borderBottom: "1px solid rgba(231,189,100,0.1)" }}>
                <tr>
                  <th className="py-2 px-3 font-medium">Node</th>
                  <th className="py-2 px-3 font-medium">Status</th>
                  <th className="py-2 px-3 font-medium">Formula</th>
                  <th className="py-2 px-3 font-medium">Propagation Reason</th>
                </tr>
              </thead>
              <tbody>
                {staleNodes.map((sn) => {
                  const ev = report.nodes[sn.id];
                  return (
                    <tr
                      key={sn.id}
                      onClick={() => onInspectNode(sn.id)}
                      className="cursor-pointer hover:bg-[rgba(245,158,11,0.06)]"
                      style={{ borderBottom: "1px solid rgba(231,189,100,0.08)" }}
                    >
                      <td className="py-2.5 px-3 font-medium" style={{ color: "#f5f4f7" }}>
                        {sn.label}
                        <div className="text-[9.5px] font-mono-tabular" style={{ color: "rgba(245,244,247,0.42)" }}>
                          {sn.id}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 font-mono-tabular text-[10px]" style={{ color: "#f59e0b" }}>
                        STALE
                      </td>
                      <td className="py-2.5 px-3 font-mono-tabular text-[10px]" style={{ color: "rgba(245,244,247,0.72)" }}>
                        {sn.formula ?? "—"}
                      </td>
                      <td className="py-2.5 px-3 text-[10.5px]" style={{ color: "#fde68a" }}>
                        {ev?.rejectionReason ?? "Upstream premise superseded or failed provenance."}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 3. NEW CONSTRAINTS / DEADLINES */}
      <section style={{ border: "1px solid rgba(231,189,100,0.16)", backgroundColor: "#1c1713" }}>
        <div
          className="px-3 py-2 text-[10px] font-mono-tabular uppercase tracking-[0.16em]"
          style={{ borderBottom: "1px solid rgba(231,189,100,0.14)", color: "#e7bd64", backgroundColor: "#14100d" }}
        >
          3 · New Constraints, Deadlines &amp; Ownership
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead className="text-[10px] font-mono-tabular uppercase" style={{ color: "rgba(245,244,247,0.48)", borderBottom: "1px solid rgba(231,189,100,0.1)" }}>
              <tr>
                <th className="py-2 px-3 font-medium">Constraint / Deadline</th>
                <th className="py-2 px-3 font-medium">Rule Summary</th>
                <th className="py-2 px-3 font-medium">Owner</th>
                <th className="py-2 px-3 font-medium">Section</th>
              </tr>
            </thead>
            <tbody>
              {constraints.map((c) => (
                <tr
                  key={c.nodeId}
                  onClick={() => onInspectNode(c.nodeId)}
                  className="cursor-pointer hover:bg-[rgba(231,189,100,0.06)]"
                  style={{ borderBottom: "1px solid rgba(231,189,100,0.08)" }}
                >
                  <td className="py-2.5 px-3 font-medium align-top" style={{ color: "#f7e6c4" }}>
                    {c.clause}
                  </td>
                  <td className="py-2.5 px-3 align-top leading-snug" style={{ color: "rgba(245,244,247,0.74)" }}>
                    {c.constraint}
                  </td>
                  <td className="py-2.5 px-3 align-top font-mono-tabular text-[9.5px] whitespace-nowrap" style={{ color: "#e7bd64" }}>
                    {c.owner}
                  </td>
                  <td className="py-2.5 px-3 align-top font-mono-tabular text-[10px] whitespace-nowrap" style={{ color: "rgba(245,244,247,0.52)" }}>
                    {c.sectionRef}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
