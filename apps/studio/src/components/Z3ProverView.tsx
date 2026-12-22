import { useState, type ReactElement } from "react";
import { STUDIO_BUNDLE } from "../data/studio-bundle";
import type { EngineStatus } from "./UniversalCompilerView";

type ProofKey =
  | "ittPartial100mUnsat"
  | "ittZeroExtSat"
  | "ittFull220mSat"
  | "saasMsaBug"
  | "leaseRate18Unsat";

interface Z3ProverViewProps {
  engineStatus: EngineStatus;
  engineUrl: string;
}

const PROOF_BUTTONS: Array<{ id: ProofKey; label: string; sub: string }> = [
  { id: "ittPartial100mUnsat", label: "ITT-19: Extend $100M", sub: "BNP partial → UNSAT" },
  { id: "ittZeroExtSat", label: "ITT: $0 Ext + $220M Prepay", sub: "Valid → SAT" },
  { id: "ittFull220mSat", label: "ITT: Extend $220M", sub: "All-or-nothing → SAT" },
  { id: "saasMsaBug", label: "SaaS MSA (.docx)", sub: "$1M sublimit > $500K cap" },
  { id: "leaseRate18Unsat", label: "Lease Fee (18% vs 12%)", sub: "Dynamic cap → UNSAT" },
];

export function Z3ProverView({
  engineStatus,
  engineUrl,
}: Z3ProverViewProps): ReactElement {
  const snap = STUDIO_BUNDLE.engineSnapshots;
  const [selectedProof, setSelectedProof] = useState<ProofKey>("ittPartial100mUnsat");
  const [customRate, setCustomRate] = useState<number>(18);
  const [liveLeaseStatus, setLiveLeaseStatus] = useState<{ status: string; summary: string } | null>(null);
  const [mutated, setMutated] = useState<boolean>(true);
  const [customBb, setCustomBb] = useState<typeof snap extends null ? never : NonNullable<NonNullable<typeof snap>["iqidisBlackboard"]>["after"] | null>(null);
  const [customBbMetrics, setCustomBbMetrics] = useState<{ entries_total: number; superseded: number; cascaded_stale: number; preserved_warm: number; emitted_signals: number; recompute_saved_pct: number; elapsed_ms: number } | null>(null);
  const [bbError, setBbError] = useState<string>("");

  if (!snap) {
    return (
      <div className="p-4 text-xs" style={{ color: "rgba(245,244,247,0.65)" }}>
        Pre-computed Z3 snapshots not bundled. Run <code>services/engine/scripts/export_snapshots.py</code> and rebuild.
      </div>
    );
  }

  const iq = snap.iqidisBlackboard;
  const activeProof =
    selectedProof === "saasMsaBug" && snap.v1Presets?.saasMsa
      ? {
          status: snap.v1Presets.saasMsa.z3Audit.audit.status,
          summary: snap.v1Presets.saasMsa.z3Audit.audit.summary,
          unsat_core: snap.v1Presets.saasMsa.z3Audit.audit.unsat_core,
          counterfactual_repairs: snap.v1Presets.saasMsa.z3Audit.audit.counterfactual_repairs,
          witness: {} as Record<string, string | number | boolean>,
          non_formalizable: snap.v1Presets.saasMsa.z3Audit.non_formalizable_clauses.map((n, i) => ({
            constraint_id: `nf_${i}`,
            label: n.term,
            section_ref: n.section_ref,
            verbatim_quote: n.verbatim_quote,
          })),
        }
      : selectedProof === "leaseRate18Unsat" && snap.v1Presets?.leaseFee?.rate18Unsat
        ? {
            ...snap.v1Presets.leaseFee.rate18Unsat,
            witness: {} as Record<string, string | number | boolean>,
            non_formalizable: snap.v1Presets.leaseFee.z3Audit.non_formalizable_clauses.map((n, i) => ({
              constraint_id: `nf_${i}`,
              label: n.term,
              section_ref: n.section_ref,
              verbatim_quote: n.verbatim_quote,
            })),
          }
        : snap.z3Proofs[
            selectedProof === "saasMsaBug" || selectedProof === "leaseRate18Unsat"
              ? "draftingBugScan"
              : selectedProof
          ];

  async function testCustomRate(): Promise<void> {
    if (engineStatus !== "online" || !snap?.v1Presets?.leaseFee) return;
    const res = await fetch(`${engineUrl}/prove/dynamic`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ir: snap.v1Presets.leaseFee.z3Audit.ir,
        proposed_values: { billed_rate_bps: customRate },
      }),
    });
    if (res.ok) {
      const data = (await res.json()) as { status: string; summary: string };
      setLiveLeaseStatus({ status: data.status, summary: data.summary });
    }
  }

  async function handleUploadBlackboard(file: File): Promise<void> {
    setBbError("");
    try {
      const parsed = JSON.parse(await file.text()) as { entries?: unknown[] };
      if (!Array.isArray(parsed.entries)) {
        throw new Error("Expected @iqidis/blackboard-mcp JSON with entries[] array.");
      }
      if (engineStatus !== "online") {
        throw new Error("Cloud engine is waking up — wait until 'Cloud Engine Ready' to mutate uploaded blackboards live.");
      }
      const res = await fetch(`${engineUrl}/blackboard/mutate-json`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          blackboard: parsed,
          doc_id: "autodesk_amendment1_20260615",
          deleted_texts: ["1,500,000,000", "200,000,000 or less"],
          inserted_texts: ["2,000,000,000", "that is not a Significant Subsidiary"],
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as {
        blackboard: NonNullable<typeof iq>["after"];
        metrics: NonNullable<typeof customBbMetrics>;
      };
      setCustomBb(data.blackboard);
      setCustomBbMetrics(data.metrics);
      setMutated(true);
    } catch (err: unknown) {
      setBbError(err instanceof Error ? err.message : String(err));
    }
  }

  function downloadMutatedBlackboard(): void {
    const payload = customBb ?? iq?.after;
    if (!payload) return;
    const blob = new Blob([JSON.stringify(payload, null, 2) + "\n"], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${payload.id || "redlinevm"}_mutated_state.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  const activeBb = customBb ?? (mutated ? iq?.after : iq?.before);
  const activeMetrics = customBbMetrics ?? iq?.metrics;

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
              Z3 SMT Formal Prover &amp; Dynamic Auto-Covenant Compiler
            </h3>
            <p className="text-[10.5px] mt-0.5" style={{ color: "rgba(245,244,247,0.56)" }}>
              Runs zero-LLM <code className="font-mono-tabular">z3-solver</code> proofs on ITT §2.01(d) <strong>and</strong> auto-extracted covenants from any uploaded <code className="font-mono-tabular">.docx</code> / <code className="font-mono-tabular">.pdf</code>.
            </p>
          </div>
          <span
            className="text-[11px] font-mono-tabular font-semibold px-2.5 py-0.5"
            style={
              activeProof.status === "SAT"
                ? { backgroundColor: "rgba(231,189,100,0.16)", color: "#f7e6c4", border: "1px solid rgba(231,189,100,0.45)" }
                : { backgroundColor: "rgba(239,68,68,0.18)", color: "#fecaca", border: "1px solid #ef4444" }
            }
          >
            Z3: {activeProof.status}
          </span>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {PROOF_BUTTONS.map((btn) => {
            const active = selectedProof === btn.id;
            return (
              <button
                key={btn.id}
                type="button"
                onClick={() => {
                  setSelectedProof(btn.id);
                  setLiveLeaseStatus(null);
                }}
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

        {selectedProof === "leaseRate18Unsat" && (
          <div className="flex flex-wrap items-center gap-2 p-2 font-mono-tabular text-[10.5px]" style={{ backgroundColor: "#110e0b", border: "1px solid rgba(231,189,100,0.2)" }}>
            <span style={{ color: "rgba(245,244,247,0.7)" }}>Test billed late-fee rate (%):</span>
            <input
              type="number"
              min={1}
              max={40}
              value={customRate}
              onChange={(e) => setCustomRate(Number(e.target.value))}
              className="w-16 px-2 py-0.5 text-right"
              style={{ backgroundColor: "#1c1713", color: "#f7e6c4", border: "1px solid rgba(231,189,100,0.28)" }}
            />
            <button
              type="button"
              disabled={engineStatus !== "online"}
              onClick={() => void testCustomRate()}
              className="px-2.5 py-0.5 cursor-pointer font-semibold disabled:opacity-45"
              style={{ background: "linear-gradient(135deg, #e7bd64, #a56e36)", color: "#0e0904" }}
            >
              Prove Live (/prove/dynamic)
            </button>
            {liveLeaseStatus && (
              <span style={{ color: liveLeaseStatus.status === "UNSAT" ? "#fca5a5" : "#f7e6c4" }}>
                → Z3: {liveLeaseStatus.status} ({liveLeaseStatus.summary})
              </span>
            )}
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5 text-[10.5px]">
          {activeProof.status === "UNSAT" ? (
            <div className="p-3 space-y-1.5" style={{ backgroundColor: "rgba(239,68,68,0.06)", border: "1px solid rgba(239,68,68,0.32)" }}>
              <div className="font-mono-tabular uppercase text-[9.5px] font-semibold" style={{ color: "#ef4444" }}>
                Minimal Conflict Core (solver.unsat_core)
              </div>
              {activeProof.unsat_core.map((c) => (
                <div key={c.constraint_id} className="p-2" style={{ backgroundColor: "#110e0b" }}>
                  <div className="font-mono-tabular font-semibold" style={{ color: "#fecaca" }}>
                    {c.constraint_id} · {c.section_ref}
                  </div>
                  <div style={{ color: "rgba(245,244,247,0.72)" }}>{c.label}</div>
                </div>
              ))}
            </div>
          ) : (
            <div className="p-3 space-y-1.5" style={{ backgroundColor: "rgba(231,189,100,0.06)", border: "1px solid rgba(231,189,100,0.28)" }}>
              <div className="font-mono-tabular uppercase text-[9.5px] font-semibold" style={{ color: "#e7bd64" }}>
                SAT Mathematical Witness
              </div>
              <div className="grid grid-cols-2 gap-1.5 font-mono-tabular text-[10px]">
                {Object.entries(activeProof.witness).map(([k, v]) => (
                  <div key={k} className="px-2 py-1" style={{ backgroundColor: "#110e0b" }}>
                    <span style={{ color: "rgba(245,244,247,0.48)" }}>{k}:</span>{" "}
                    <span style={{ color: "#f7e6c4" }}>{typeof v === "number" ? v.toLocaleString("en-US") : String(v)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="space-y-2">
            {activeProof.counterfactual_repairs.length > 0 && (
              <div className="p-3 space-y-1.5" style={{ backgroundColor: "#110e0b", border: "1px solid rgba(231,189,100,0.28)" }}>
                <div className="font-mono-tabular uppercase text-[9.5px] font-semibold" style={{ color: "#e7bd64" }}>
                  Counterfactual Repair (z3.Optimize)
                </div>
                {Object.entries(activeProof.counterfactual_repairs[0]!.adjustments).map(([k, adj]) => (
                  <div key={k} className="font-mono-tabular text-[10px]" style={{ color: "#f5f4f7" }}>
                    <span style={{ color: "#fca5a5" }}>{k}</span>: {Number(adj.requested).toLocaleString("en-US")} →{" "}
                    <span style={{ color: "#f7e6c4", fontWeight: 600 }}>{Number(adj.nearest_valid).toLocaleString("en-US")}</span>{" "}
                    <span style={{ color: "rgba(245,244,247,0.48)" }}>(Δ {adj.delta > 0 ? "+" : ""}{adj.delta.toLocaleString("en-US")})</span>
                  </div>
                ))}
              </div>
            )}
            {activeProof.non_formalizable.length > 0 && (
              <div className="p-3 space-y-1" style={{ backgroundColor: "rgba(245,158,11,0.06)", border: "1px solid rgba(245,158,11,0.3)" }}>
                <div className="font-mono-tabular uppercase text-[9.5px] font-semibold" style={{ color: "#fde68a" }}>
                  NON_FORMALIZABLE Boundary (Never Faked as Math)
                </div>
                {activeProof.non_formalizable.slice(0, 3).map((nf) => (
                  <div key={nf.constraint_id} className="text-[10px]" style={{ color: "rgba(245,244,247,0.72)" }}>
                    <strong style={{ color: "#f7e6c4" }}>{nf.label}</strong> ({nf.section_ref})
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Native @iqidis/blackboard-mcp (v0.2.4) Amendment Mutator */}
      {iq && activeBb && activeMetrics && (
        <section
          className="p-3.5 space-y-2.5"
          style={{ backgroundColor: "#1c1713", border: "1px solid rgba(231,189,100,0.18)" }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-[13px] font-medium" style={{ color: "#f5f4f7" }}>
                Native <code className="font-mono-tabular text-[#e7bd64]">@iqidis/blackboard-mcp</code> (v0.2.4) Amendment Mutator
              </h3>
              <p className="text-[10.5px] mt-0.5" style={{ color: "rgba(245,244,247,0.56)" }}>
                Append-only mutation: invalidated v1 entries become <code className="font-mono-tabular">superseded</code>, dependents cascade to <code className="font-mono-tabular">disputed / stale_cascade</code>, and untouched clauses stay <code className="font-mono-tabular">active</code>.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 font-mono-tabular">
              <span className="px-2 py-0.5 text-[10px] font-semibold" style={{ backgroundColor: "rgba(231,189,100,0.16)", color: "#f7e6c4", border: "1px solid rgba(231,189,100,0.38)" }}>
                {mutated ? `${activeMetrics.recompute_saved_pct}% WARM SAVED (${activeMetrics.elapsed_ms}ms)` : "v1 BASE (24 ACTIVE)"}
              </span>
              <button
                type="button"
                onClick={() => setMutated((p) => !p)}
                className="px-2.5 py-1 text-[10px] font-semibold cursor-pointer"
                style={{ backgroundColor: "#110e0b", color: "#f7e6c4", border: "1px solid rgba(231,189,100,0.28)" }}
              >
                {mutated ? "Show v1 Before" : "Apply v2 Mutation"}
              </button>
              <label className="px-2.5 py-1 text-[10px] cursor-pointer" style={{ backgroundColor: "#110e0b", color: "rgba(245,244,247,0.78)", border: "1px solid rgba(231,189,100,0.2)" }}>
                Drop .blackboard JSON
                <input type="file" accept=".json,application/json" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void handleUploadBlackboard(f); }} />
              </label>
              <button
                type="button"
                onClick={downloadMutatedBlackboard}
                className="px-2.5 py-1 text-[10px] font-semibold cursor-pointer"
                style={{ background: "linear-gradient(135deg, #e7bd64, #a56e36)", color: "#0e0904" }}
              >
                Download Mutated JSON
              </button>
            </div>
          </div>

          {bbError && (
            <div className="p-2 text-[10px] font-mono-tabular" style={{ backgroundColor: "rgba(239,68,68,0.1)", color: "#fecaca" }}>{bbError}</div>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-1.5 text-[9.5px] font-mono-tabular max-h-[195px] overflow-y-auto rvm-scroll">
            {activeBb.entries.map((e) => {
              const style =
                e.status === "superseded"
                  ? { bg: "rgba(239,68,68,0.14)", border: "#ef4444", color: "#fecaca" }
                  : e.status === "disputed"
                    ? { bg: "rgba(245,158,11,0.12)", border: "#f59e0b", color: "#fde68a" }
                    : e.tags.includes("redlinevm_v2")
                      ? { bg: "rgba(231,189,100,0.18)", border: "#e7bd64", color: "#f7e6c4" }
                      : { bg: "#110e0b", border: "rgba(231,189,100,0.16)", color: "rgba(245,244,247,0.72)" };
              return (
                <div key={e.id} className="p-1.5 space-y-0.5" style={{ backgroundColor: style.bg, border: `1px solid ${style.border}` }}>
                  <div className="font-semibold" style={{ color: style.color }}>
                    {e.id} · {e.status}
                  </div>
                  <div className="truncate" style={{ color: "#f5f4f7" }}>{e.label || e.type}</div>
                  <div className="text-[8.5px]" style={{ color: "rgba(245,244,247,0.45)" }}>{e.type} · {(e.confidence * 100).toFixed(0)}%</div>
                </div>
              );
            })}
          </div>
          {mutated && (
            <div className="text-[10px] font-mono-tabular" style={{ color: "rgba(245,244,247,0.62)" }}>
              Emitted <strong style={{ color: "#f7e6c4" }}>{activeMetrics.emitted_signals}</strong> targeted open signals (iteration {activeBb.iteration}) · total history: {activeBb.entries.length} entries (0 deleted).
            </div>
          )}
        </section>
      )}
    </div>
  );
}
