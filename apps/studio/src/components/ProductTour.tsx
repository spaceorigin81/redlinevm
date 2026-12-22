import { useEffect, type ReactElement } from "react";
import type { WorkbenchTab } from "./Workbench";

export interface TourStep {
  id: string;
  tab: WorkbenchTab;
  eyebrow: string;
  title: string;
  body: string;
  tryHint: string;
}

export const TOUR_STEPS: TourStep[] = [
  {
    id: "universal",
    tab: "universal",
    eyebrow: "STEP 1 · INGESTION & DELIVERABLES",
    title: "Drop any contract — get instant redlines & Word comments",
    body: "Parse .docx Track Changes and SEC .htm filings locally in under 50ms, run flattened PDF vector geometry, or compare two clean versions to catch silent edits with Track Changes turned off.",
    tryHint: "Click “SaaS MSA (.docx)” to trigger an automatic Z3 conflict, then download the annotated .docx.",
  },
  {
    id: "z3",
    tab: "z3",
    eyebrow: "STEP 2 · FORMAL PROOFS & MEMORY",
    title: "Zero-LLM Z3 covenant proofs & append-only Blackboard",
    body: "Automatically prove drafting bugs (sublimit > aggregate cap), test proposed fee rates against legal ceilings with z3.Optimize() repairs, and mutate 24-entry @iqidis/blackboard-mcp v0.2.4 memory while keeping untouched clauses warm.",
    tryHint: "Try “Lease Fee (18% vs 12%)” or click “Download Mutated JSON” on the 24-entry Autodesk blackboard.",
  },
  {
    id: "sandbox",
    tab: "sandbox",
    eyebrow: "STEP 3 · HTML REDLINE PROOF",
    title: "See why plain-text scrapers silently corrupt contracts",
    body: "Paste raw SEC EDGAR redline HTML (or pick one of 3 real presets) to compare naive tag-stripped fusions side-by-side against RedlineVM's clean Base and Active Amended views.",
    tryHint: "Switch to “Autodesk Immaterial Subsidiary” to watch the deleted $200M threshold separate cleanly.",
  },
  {
    id: "autodesk",
    tab: "autodesk",
    eyebrow: "STEP 4 · SEC CASE STUDY A",
    title: "Autodesk June 2026 — Facility Fee & SpanGate Trap",
    body: "Real May 8, 2025 base vs. June 15, 2026 inline redline verified at 98.88% token recall. Adjust the assumed rating tier to recompute actual/360 carry, or inject a deleted $1.5B citation to watch SpanGate fail closed.",
    tryHint: "Click “Inject Deleted $1.5B Citation →” to inspect the live cryptographic rejection counterexample.",
  },
  {
    id: "itt",
    tab: "itt",
    eyebrow: "STEP 5 · SEC CASE STUDY B",
    title: "ITT Inc. Dec 2026 — $2.79B Maturity Wall Decision Model",
    body: "Interactive DecimalVM model compiled from real Schedule 2.01 balances ($2.57B Extended due Jul 2030, $220M Non-Extended due Mar 2028) and §2.05(a) directed voluntary prepayment.",
    tryHint: "Click “Wipe 2028 Wall → $0.00” and inspect any graph node's verbatim SEC quote and SHA-256 hash.",
  },
  {
    id: "oracle",
    tab: "oracle",
    eyebrow: "STEP 6 · VERIFIED BENCHMARKS",
    title: "Systems benchmark + honest 6-cell ablation",
    body: "Inspect the reproducible 0-LLM systems benchmark (4/4 redlines, 12/12 Z3 proofs, 75% blackboard warm saved) alongside our transparent 6-cell comparison including where Irys Web and Claude caught legal nuance.",
    tryHint: "Click “Verify Receipt” in the top bar anytime to test 1-byte tamper detection right in the browser.",
  },
];

interface ProductTourProps {
  stepIndex: number;
  onStepChange: (nextIndex: number) => void;
  onClose: () => void;
}

export function ProductTour({
  stepIndex,
  onStepChange,
  onClose,
}: ProductTourProps): ReactElement {
  const step = TOUR_STEPS[stepIndex] ?? TOUR_STEPS[0]!;
  const isFirst = stepIndex === 0;
  const isLast = stepIndex === TOUR_STEPS.length - 1;
  const pct = ((stepIndex + 1) / TOUR_STEPS.length) * 100;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      } else if (e.key === "ArrowRight" && !isLast) {
        onStepChange(stepIndex + 1);
      } else if (e.key === "ArrowLeft" && !isFirst) {
        onStepChange(stepIndex - 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [stepIndex, isFirst, isLast, onStepChange, onClose]);

  return (
    <aside
      role="dialog"
      aria-label="RedlineVM Guided Tour"
      className="fixed bottom-5 right-5 z-[60] w-[min(92vw,420px)] rounded-2xl overflow-hidden shadow-2xl"
      style={{
        backgroundColor: "#130F0A",
        border: "1px solid rgba(240, 198, 110, 0.45)",
        boxShadow: "0 24px 64px rgba(0,0,0,0.85), 0 0 40px rgba(240,198,110,0.12)",
      }}
    >
      {/* Top gold progress rail */}
      <div className="h-1 w-full" style={{ backgroundColor: "rgba(240,198,110,0.14)" }}>
        <div
          className="h-full transition-all duration-300"
          style={{ width: `${pct}%`, background: "linear-gradient(90deg, #F0C66E, #F7F2EA)" }}
        />
      </div>

      <div className="p-5 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="font-mono-tabular text-[11.5px] font-semibold uppercase tracking-[0.12em]" style={{ color: "#F0C66E" }}>
              {step.eyebrow}
            </div>
            <h4 className="text-[16px] font-semibold leading-snug mt-1" style={{ color: "#F7F2EA" }}>
              {step.title}
            </h4>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close guided tour"
            className="px-2 py-1 rounded-md font-mono-tabular text-[12px] cursor-pointer shrink-0 hover:brightness-125"
            style={{ color: "#A39686", backgroundColor: "#0C0906", border: "1px solid rgba(240,198,110,0.16)" }}
          >
            ✕
          </button>
        </div>

        <p className="text-[14px] leading-[1.55]" style={{ color: "#CBC0B0" }}>
          {step.body}
        </p>

        <div
          className="rounded-lg px-3 py-2 text-[12.5px] leading-snug"
          style={{ backgroundColor: "#0C0906", border: "1px solid rgba(240,198,110,0.18)", color: "#F0C66E" }}
        >
          <strong>Try it:</strong> <span style={{ color: "#F7F2EA" }}>{step.tryHint}</span>
        </div>

        <div className="flex items-center justify-between gap-2 pt-1">
          <div className="font-mono-tabular text-[12px]" style={{ color: "#A39686" }}>
            {stepIndex + 1} / {TOUR_STEPS.length}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-lg text-[12.5px] font-medium cursor-pointer"
              style={{ color: "#A39686" }}
            >
              Skip
            </button>
            <button
              type="button"
              disabled={isFirst}
              onClick={() => onStepChange(stepIndex - 1)}
              className="px-3 py-1.5 rounded-lg text-[12.5px] font-medium cursor-pointer disabled:opacity-35"
              style={{
                backgroundColor: "#0C0906",
                color: "#F7F2EA",
                border: "1px solid rgba(240,198,110,0.22)",
              }}
            >
              ← Back
            </button>
            <button
              type="button"
              onClick={() => (isLast ? onClose() : onStepChange(stepIndex + 1))}
              className="px-4 py-1.5 rounded-lg text-[12.5px] font-semibold cursor-pointer"
              style={{
                background: "linear-gradient(135deg, #F0C66E 0%, #C8913F 100%)",
                color: "#080604",
              }}
            >
              {isLast ? "Finish Tour" : "Next →"}
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
}
