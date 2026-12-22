import { useState, type ReactElement } from "react";
import { STUDIO_BUNDLE } from "../data/studio-bundle";

type ProofKey =
  | "ittPartial100mUnsat"
  | "ittZeroExtSat"
  | "ittFull220mSat"
  | "draftingBugScan";

const PROOF_BUTTONS: Array<{ id: ProofKey; label: string; sub: string }> = [
  { id: "ittPartial100mUnsat", label: "ITT-19: Extend $100M", sub: "BNP Paribas partial → UNSAT" },
  { id: "ittZeroExtSat", label: "ITT: Extend $0 + Prepay $220M", sub: "Valid endpoint → SAT" },
  { id: "ittFull220mSat", label: "ITT: Extend $220M", sub: "All-or-nothing → SAT" },
  { id: "draftingBugScan", label: "Drafting Bug Scanner", sub: "Sublimit > Cap → UNSAT" },
];

export function Z3ProverView(): ReactElement {
  const snap = STUDIO_BUNDLE.engineSnapshots;
  const [selectedProof, setSelectedProof] = useState<ProofKey>("ittPartial100mUnsat");
  const [amended, setAmended] = useState<boolean>(true);

  if (!snap) {
    return (
      <div className="p-4 text-xs" style={{ color: "rgba(245,244,247,0.65)" }}>
        Pre-computed Z3 snapshots not bundled. Run <code>services/engine/scripts/export_snapshots.py</code> and rebuild.
      </div>
    );
  }

  const proof = snap.z3Proofs[selectedProof];
  const bb = snap.blackboardTrace;
  const activeSnap = amended ? bb.afterSnapshot : bb.beforeSnapshot;
  const entries = Object.values(activeSnap);

  return (
    <div className="space-y-3 text-xs">
      {/* Z3 Formal Prover */}
      <section
        className="p-3.5 space-y-2.5"
        style={{ backgroundColor: "#1c1713", border: "1px solid rgba(231,189,100,0.24)" }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[13px] font-medium" style={{ color: "#f5f4f7" }}>
              Z3 SMT Formal Prover &amp; MaxSMT Counterfactual Repair
            </h3>
            <p className="text-[10.5px] mt-0.5" style={{ color: "rgba(245,244,247,0.56)" }}>
              Compiled from real clauses with <code className="font-mono-tabular">z3-solver</code> (<code className="font-mono-tabular">unsat_core()</code> + <code className="font-mono-tabular">z3.Optimize()</code>). Closes the <code className="font-mono-tabular">ITT-19</code> all-or-nothing gap flagged by Irys Web &amp; Claude.
            </p>
          </div>
          <span
            className="text-[11px] font-mono-tabular font-semibold px-2.5 py-0.5"
            style={
              proof.status === "SAT"
                ? { backgroundColor: "rgba(231,189,100,0.16)", color: "#f7e6c4", border: "1px solid rgba(231,189,100,0.45)" }
                : { backgroundColor: "rgba(239,68,68,0.18)", color: "#fecaca", border: "1px solid #ef4444" }
            }
          >
            Z3: {proof.status}
          </span>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {PROOF_BUTTONS.map((btn) => {
            const active = selectedProof === btn.id;
            return (
              <button
                key={btn.id}
                type="button"
                onClick={() => setSelectedProof(btn.id)}
                className="text-left px-2.5 py-1.5 cursor-pointer transition"
                style={
                  active
                    ? { background: "linear-gradient(135deg, #e7bd64, #a56e36)", color: "#0e0904" }
                    : { backgroundColor: "#110e0b", color: "rgba(245,244,247,0.78)", border: "1px solid rgba(231,189,100,0.18)" }
                }
              >
                <div className="text-[10.5px] font-semibold">{btn.label}</div>
                <div className="text-[9.5px] font-mono-tabular" style={{ color: active ? "rgba(14,9,4,0.7)" : "rgba(245,244,247,0.46)" }}>
                  {btn.sub}
                </div>
              </button>
            );
          })}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5 text-[10.5px]">
          {proof.status === "UNSAT" ? (
            <div
              className="p-3 space-y-1.5"
              style={{ backgroundColor: "rgba(239,68,68,0.06)", border: "1px solid rgba(239,68,68,0.32)" }}
            >
              <div className="font-mono-tabular uppercase text-[9.5px] font-semibold" style={{ color: "#ef4444" }}>
                Minimal Conflict Core (solver.unsat_core)
              </div>
              {proof.unsat_core.map((c) => (
                <div key={c.constraint_id} className="p-2" style={{ backgroundColor: "#110e0b" }}>
                  <div className="font-mono-tabular font-semibold" style={{ color: "#fecaca" }}>
                    {c.constraint_id} · {c.section_ref}
                  </div>
                  <div style={{ color: "rgba(245,244,247,0.72)" }}>{c.label}</div>
                  <div className="font-mono-tabular text-[9.5px] mt-0.5 italic" style={{ color: "rgba(245,244,247,0.5)" }}>
                    “{c.verbatim_quote}”
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div
              className="p-3 space-y-1.5"
              style={{ backgroundColor: "rgba(231,189,100,0.06)", border: "1px solid rgba(231,189,100,0.28)" }}
            >
              <div className="font-mono-tabular uppercase text-[9.5px] font-semibold" style={{ color: "#e7bd64" }}>
                SAT Mathematical Witness
              </div>
              <div className="grid grid-cols-2 gap-1.5 font-mono-tabular text-[10px]">
                {Object.entries(proof.witness).map(([k, v]) => (
                  <div key={k} className="px-2 py-1" style={{ backgroundColor: "#110e0b" }}>
                    <span style={{ color: "rgba(245,244,247,0.48)" }}>{k}:</span>{" "}
                    <span style={{ color: "#f7e6c4" }}>
                      {typeof v === "number" ? v.toLocaleString("en-US") : String(v)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="space-y-2">
            {proof.counterfactual_repairs.length > 0 && (
              <div
                className="p-3 space-y-1.5"
                style={{ backgroundColor: "#110e0b", border: "1px solid rgba(231,189,100,0.28)" }}
              >
                <div className="font-mono-tabular uppercase text-[9.5px] font-semibold" style={{ color: "#e7bd64" }}>
                  Automated Counterfactual Repair (z3.Optimize)
                </div>
                {Object.entries(proof.counterfactual_repairs[0]!.adjustments).map(([k, adj]) => (
                  <div key={k} className="font-mono-tabular text-[10px]" style={{ color: "#f5f4f7" }}>
                    <span style={{ color: "#fca5a5" }}>{k}</span>: {Number(adj.requested).toLocaleString("en-US")} →{" "}
                    <span style={{ color: "#f7e6c4", fontWeight: 600 }}>
                      {Number(adj.nearest_valid).toLocaleString("en-US")}
                    </span>{" "}
                    <span style={{ color: "rgba(245,244,247,0.48)" }}>
                      (Δ {adj.delta > 0 ? "+" : ""}{adj.delta.toLocaleString("en-US")})
                    </span>
                  </div>
                ))}
              </div>
            )}

            {proof.non_formalizable.length > 0 && (
              <div
                className="p-3 space-y-1"
                style={{ backgroundColor: "rgba(245,158,11,0.06)", border: "1px solid rgba(245,158,11,0.3)" }}
              >
                <div className="font-mono-tabular uppercase text-[9.5px] font-semibold" style={{ color: "#fde68a" }}>
                  NON_FORMALIZABLE Boundary (Never Faked as Math)
                </div>
                {proof.non_formalizable.map((nf) => (
                  <div key={nf.constraint_id} className="text-[10px]" style={{ color: "rgba(245,244,247,0.72)" }}>
                    <strong style={{ color: "#f7e6c4" }}>{nf.label}</strong> ({nf.section_ref}): “{nf.verbatim_quote}”
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Stateful Blackboard Tombstoner */}
      <section
        className="p-3.5 space-y-2.5"
        style={{ backgroundColor: "#1c1713", border: "1px solid rgba(231,189,100,0.18)" }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[13px] font-medium" style={{ color: "#f5f4f7" }}>
              Stateful Blackboard Tombstoner (Autodesk v1 → v2)
            </h3>
            <p className="text-[10.5px] mt-0.5" style={{ color: "rgba(245,244,247,0.56)" }}>
              Invalidates only mutated clauses and cascades <code className="font-mono-tabular">STALE</code> flags — preserving untouched memory warm without re-reading the entire contract.
            </p>
          </div>
          <div className="flex items-center gap-2 font-mono-tabular">
            <span
              className="px-2 py-0.5 text-[10px] font-semibold"
              style={{ backgroundColor: "rgba(231,189,100,0.16)", color: "#f7e6c4", border: "1px solid rgba(231,189,100,0.38)" }}
            >
              {amended ? `${bb.recomputeSavingsPct}% RECOMPUTE SAVED` : "0% INVALIDATED"}
            </span>
            <button
              type="button"
              onClick={() => setAmended((p) => !p)}
              className="px-2.5 py-1 text-[10.5px] font-semibold cursor-pointer"
              style={{
                background: amended ? "#110e0b" : "linear-gradient(135deg, #e7bd64, #a56e36)",
                color: amended ? "#f7e6c4" : "#0e0904",
                border: "1px solid rgba(231,189,100,0.3)",
              }}
            >
              {amended ? "Reset to v1 All-Warm" : "Apply v2 Amendment →"}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2 text-[10px] font-mono-tabular">
          {entries.map((entry) => {
            const color =
              entry.status === "TOMBSTONED"
                ? { bg: "rgba(239,68,68,0.12)", border: "#ef4444", text: "#fecaca" }
                : entry.status === "STALE"
                  ? { bg: "rgba(245,158,11,0.12)", border: "#f59e0b", text: "#fde68a" }
                  : { bg: "#110e0b", border: "rgba(231,189,100,0.22)", text: "#f7e6c4" };
            return (
              <div
                key={entry.clause_id}
                className="p-2 space-y-0.5"
                style={{ backgroundColor: color.bg, border: `1px solid ${color.border}` }}
              >
                <div className="text-[9px] font-semibold" style={{ color: color.text }}>
                  {entry.status}
                </div>
                <div className="truncate font-medium" style={{ color: "#f5f4f7" }}>
                  {entry.clause_id}
                </div>
                <div className="text-[9.5px] truncate" style={{ color: "rgba(245,244,247,0.52)" }}>
                  {String(entry.value)}
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
