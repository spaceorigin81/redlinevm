import { useEffect, useMemo, useState, type ReactElement } from "react";
import {
  AUTODESK_RATING_TIERS,
  evaluateAmendmentGraph,
} from "@redlinevm/core";
import { decodeBase64Slices, STUDIO_BUNDLE } from "../data/studio-bundle";
import { BlastRadiusView } from "./BlastRadiusView";
import { DagCanvas, type DealKey } from "./DagCanvas";
import { OracleAblationView } from "./OracleAblationView";
import { ProductTour, TOUR_STEPS } from "./ProductTour";
import { ReceiptVerifierModal } from "./ReceiptVerifierModal";
import { RedlineSandboxView } from "./RedlineSandboxView";
import { SpanInspector } from "./SpanInspector";
import { UniversalCompilerView, type EngineStatus } from "./UniversalCompilerView";
import { Z3ProverView } from "./Z3ProverView";

const ENGINE_URL = (
  import.meta.env.VITE_ENGINE_API_URL as string | undefined
)?.replace(/\/$/, "") || "https://redlinevm-engine.vercel.app";

export type WorkbenchTab = "itt" | "autodesk" | "blast" | "sandbox" | "universal" | "z3" | "oracle";

interface WorkbenchProps {
  tab: WorkbenchTab;
  onTabChange: (tab: WorkbenchTab) => void;
  interactive: boolean;
  fullscreen?: boolean;
  onToggleFullscreen?: () => void;
}

function fmtUsd(raw: string | undefined, forceCents = false): string {
  if (!raw) return "—";
  const num = Number(raw);
  if (!Number.isFinite(num)) return raw;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: forceCents || raw.includes(".") ? 2 : 0,
    maximumFractionDigits: forceCents || raw.includes(".") ? 2 : 0,
  }).format(num);
}

function clampAmt(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(220_000_000, Math.round(v / 1_000_000) * 1_000_000));
}

export function Workbench({
  tab,
  onTabChange,
  interactive,
  fullscreen = false,
  onToggleFullscreen,
}: WorkbenchProps): ReactElement {
  const [activeDeal, setActiveDeal] = useState<DealKey>("itt");
  const [activeVersion, setActiveVersion] = useState<1 | 2>(2);
  const [lenderElections, setLenderElections] = useState<number>(0);
  const [directedPrepayment, setDirectedPrepayment] = useState<number>(0);
  const [ratingRate, setRatingRate] = useState<string>("0.00100");
  const [injectTrap, setInjectTrap] = useState<boolean>(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string>("itt_v2_amended_2028_wall");
  const [engineStatus, setEngineStatus] = useState<EngineStatus>("waking");
  const [engineCaps, setEngineCaps] = useState<string>("");
  const [verifierOpen, setVerifierOpen] = useState<boolean>(false);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(true);
  const [tourOpen, setTourOpen] = useState<boolean>(false);
  const [tourStep, setTourStep] = useState<number>(0);
  const [tourHintDismissed, setTourHintDismissed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("rvm_tour_seen") === "1";
    } catch {
      return false;
    }
  });

  // Exit fullscreen on Escape (when no modal/tour is open)
  useEffect(() => {
    if (!fullscreen || !onToggleFullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !verifierOpen && !tourOpen) {
        onToggleFullscreen();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [fullscreen, onToggleFullscreen, verifierOpen, tourOpen]);

  function startTour(): void {
    setTourStep(0);
    setTourOpen(true);
    setTourHintDismissed(true);
    onTabChange(TOUR_STEPS[0]!.tab);
    try {
      window.localStorage.setItem("rvm_tour_seen", "1");
    } catch {
      /* ignore storage errors */
    }
  }

  function handleTourStep(nextIdx: number): void {
    setTourStep(nextIdx);
    const nextTab = TOUR_STEPS[nextIdx]?.tab;
    if (nextTab) {
      selectSidebarTab(nextTab);
    }
  }

  function closeTour(): void {
    setTourOpen(false);
    setTourHintDismissed(true);
    try {
      window.localStorage.setItem("rvm_tour_seen", "1");
    } catch {
      /* ignore storage errors */
    }
  }

  // Pre-warm cloud engine immediately on mount (15s timeout + 1 auto-retry).
  useEffect(() => {
    let cancelled = false;
    let activeCtrl: AbortController | null = null;
    let timerId = 0;

    async function probe(attempt: number): Promise<void> {
      if (cancelled) return;
      const ctrl = new AbortController();
      activeCtrl = ctrl;
      timerId = window.setTimeout(() => ctrl.abort(), 15_000);
      try {
        const res = await fetch(`${ENGINE_URL}/health`, { signal: ctrl.signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as {
          status?: string;
          capabilities?: Record<string, unknown>;
        };
        if (cancelled) return;
        if (data.status === "ok") {
          setEngineStatus("online");
          setEngineCaps(`PyMuPDF · OOXML · Z3 · BB v${String(data.capabilities?.blackboard_mcp_schema ?? "0.2.4")}`);
          return;
        }
        throw new Error("unhealthy");
      } catch {
        window.clearTimeout(timerId);
        if (cancelled) return;
        if (attempt === 0) {
          setEngineStatus("waking");
          window.setTimeout(() => void probe(1), 1200);
        } else {
          setEngineStatus("offline");
        }
      } finally {
        window.clearTimeout(timerId);
      }
    }

    void probe(0);
    return () => {
      cancelled = true;
      activeCtrl?.abort();
      window.clearTimeout(timerId);
    };
  }, []);

  const rawByteSlices = useMemo(
    () => decodeBase64Slices(STUDIO_BUNDLE.rawSliceBase64),
    [],
  );

  const effectiveDeal: DealKey =
    tab === "itt" ? "itt" : tab === "autodesk" ? "autodesk" : activeDeal;

  const activeNodes = useMemo(() => {
    if (effectiveDeal === "itt") {
      return STUDIO_BUNDLE.deals.itt.nodes;
    }
    const base = STUDIO_BUNDLE.deals.autodesk.nodes;
    return injectTrap && activeVersion === 2
      ? [...base, STUDIO_BUNDLE.deals.autodesk.trapNode]
      : base;
  }, [effectiveDeal, injectTrap, activeVersion]);

  const report = useMemo(() => {
    const dealId =
      effectiveDeal === "itt"
        ? STUDIO_BUNDLE.deals.itt.dealId
        : STUDIO_BUNDLE.deals.autodesk.dealId;
    const scenarioOverrides: Record<string, string> =
      effectiveDeal === "itt"
        ? {
            itt_lender_elections: String(lenderElections),
            itt_directed_prepayment: String(directedPrepayment),
          }
        : {
            adsk_assumed_fee_rate: ratingRate,
          };

    return evaluateAmendmentGraph({
      dealId,
      nodes: activeNodes,
      docs: STUDIO_BUNDLE.docs,
      activeVersion,
      scenarioOverrides,
      spanGateOptions: { rawByteSlices },
    });
  }, [
    effectiveDeal,
    activeNodes,
    activeVersion,
    lenderElections,
    directedPrepayment,
    ratingRate,
    rawByteSlices,
  ]);

  const selectedNode =
    activeNodes.find((n) => n.id === selectedNodeId && report.nodes[n.id] !== undefined) ??
    activeNodes.find((n) => report.nodes[n.id] !== undefined);
  const selectedEval = selectedNode ? report.nodes[selectedNode.id] : undefined;

  function selectSidebarTab(next: WorkbenchTab): void {
    onTabChange(next);
    if (next === "itt") {
      setActiveDeal("itt");
      setInjectTrap(false);
      setSelectedNodeId(
        activeVersion === 1 ? "itt_v1_base_2028_wall" : "itt_v2_amended_2028_wall",
      );
    } else if (next === "autodesk") {
      setActiveDeal("autodesk");
      setSelectedNodeId(
        activeVersion === 1 ? "adsk_v1_facility_fee_365" : "adsk_v2_facility_fee_365",
      );
    }
  }

  function handleVersionToggle(next: 1 | 2): void {
    setActiveVersion(next);
    if (next === 1) setInjectTrap(false);
    setSelectedNodeId(
      effectiveDeal === "itt"
        ? next === 1
          ? "itt_v1_base_2028_wall"
          : "itt_v2_amended_2028_wall"
        : next === 1
          ? "adsk_v1_facility_fee_365"
          : "adsk_v2_facility_fee_365",
    );
  }

  function handleToggleTrap(): void {
    setInjectTrap((prev) => {
      const next = !prev;
      setSelectedNodeId(
        next ? STUDIO_BUNDLE.deals.autodesk.trapNode.id : "adsk_v2_facility_fee_365",
      );
      return next;
    });
  }

  const ittBaseWall = report.nodes["itt_v1_base_2028_wall"]?.computedValue ?? "2790000000";
  const ittAmendedWall = report.nodes["itt_v2_amended_2028_wall"]?.computedValue;
  const ittFinal2030 = report.nodes["itt_v2_final_2030_tranche"]?.computedValue;
  const ittRunway = report.nodes["itt_v2_runway_days_gained"]?.computedValue;

  const adskV1Fee = report.nodes["adsk_v1_facility_fee_365"];
  const adskV2Fee = report.nodes["adsk_v2_facility_fee_365"];
  const adskLift = report.nodes["adsk_v2_nominal_annual_lift"];

  function buildCurrentReceipt() {
    const dealId =
      effectiveDeal === "itt"
        ? STUDIO_BUNDLE.deals.itt.dealId
        : STUDIO_BUNDLE.deals.autodesk.dealId;
    const docIds = new Set<string>();
    for (const n of activeNodes) {
      if (n.span?.docId) docIds.add(n.span.docId);
    }
    const documents = [...docIds].map((id) => {
      const d = STUDIO_BUNDLE.docs[id];
      return {
        docId: id,
        docSha256: d?.docSha256 ?? "",
        legendId: d?.legendId ?? "plain_conformed",
      };
    });
    const scenarioInputs = activeNodes
      .filter((n) => n.kind === "SCENARIO_INPUT")
      .map((n) => ({
        nodeId: n.id,
        label: n.label,
        owner: n.scenario?.owner ?? "COMPANY_DECISION",
        value:
          report.nodes[n.id]?.computedValue ??
          (n.id === "itt_lender_elections"
            ? String(lenderElections)
            : n.id === "itt_directed_prepayment"
              ? String(directedPrepayment)
              : n.id === "adsk_assumed_fee_rate"
                ? ratingRate
                : n.scenario?.defaultValue ?? ""),
      }));
    const clauses = activeNodes
      .filter((n) => report.nodes[n.id] !== undefined)
      .map((n) => {
        const ev = report.nodes[n.id]!;
        return {
          id: n.id,
          label: n.label,
          kind: n.kind,
          version: n.version,
          status: ev.status,
          provenancePassed: ev.provenancePassed,
          ...(ev.computedValue !== undefined ? { computedValue: ev.computedValue } : {}),
          ...(n.formula !== undefined ? { formula: n.formula } : {}),
          ...(n.scenario?.owner !== undefined ? { scenarioOwner: n.scenario.owner } : {}),
          ...(n.span !== undefined ? { span: n.span } : {}),
        };
      });

    return {
      schemaVersion: "1.0.0",
      dealId,
      activeVersion,
      generatedAtUtc: new Date().toISOString(),
      compilerVersion: "@redlinevm/core@0.1.0",
      disclaimer:
        "Verifies quote provenance, redline view integrity, and deterministic Decimal arithmetic — not legal advice.",
      documents,
      scenarioInputs,
      clauses,
    };
  }

  function handleExportReceipt(): void {
    const receipt = buildCurrentReceipt();
    const blob = new Blob([JSON.stringify(receipt, null, 2) + "\n"], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `redlinevm_receipt_${effectiveDeal}_v${activeVersion}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function handleInspectFromBlast(nodeId: string): void {
    setSelectedNodeId(nodeId);
    onTabChange(effectiveDeal);
  }

  const navGroups: Array<{
    heading: string;
    items: Array<{ id: WorkbenchTab; label: string; sub: string }>;
  }> = [
    {
      heading: "WORKFLOW",
      items: [
        { id: "universal", label: "Universal Compiler", sub: "PDF · DOCX · 2-Doc Diff" },
        { id: "z3", label: "Z3 Prover & Memory", sub: "SMT · Blackboard v0.2.4" },
        { id: "sandbox", label: "Live Redline Sandbox", sub: "Paste SEC HTML" },
      ],
    },
    {
      heading: "SEC CASE STUDIES",
      items: [
        { id: "autodesk", label: "Autodesk · Jun 2026", sub: "Redline HTML & Fee" },
        { id: "itt", label: "ITT Inc. · Dec 2026", sub: "$2.79B Maturity Wall" },
        { id: "blast", label: "Blast-Radius Diff", sub: "Overrides & Stale" },
      ],
    },
    {
      heading: "EVALUATION",
      items: [
        { id: "oracle", label: "Oracle & Ablation", sub: "98.88% · 6 Cells" },
      ],
    },
  ];

  const engineDotColor =
    engineStatus === "online" ? "#4ADE80" : engineStatus === "waking" ? "#FBBF24" : "#A39686";
  const engineShortText =
    engineStatus === "online" ? "Cloud Engine Ready" : engineStatus === "waking" ? "Waking Engine…" : "Browser-Local";

  return (
    <div
      className={
        fullscreen
          ? "fixed inset-0 z-50 w-screen h-screen flex flex-col overflow-hidden"
          : "w-full flex flex-col overflow-hidden"
      }
      style={{
        backgroundColor: "#080604",
        borderRadius: fullscreen ? "0px" : "16px",
        border: fullscreen ? "none" : "1px solid rgba(240, 198, 110, 0.2)",
        boxShadow: fullscreen
          ? "none"
          : "0 40px 120px rgba(0, 0, 0, 0.85), 0 0 80px rgba(240, 198, 110, 0.08)",
        pointerEvents: interactive ? "auto" : "none",
        maxHeight: fullscreen ? "100vh" : "min(86vh, 840px)",
      }}
      data-testid="workbench-card"
    >
      {/* Unified 52px IDE Top Bar */}
      <div
        className="h-[52px] px-4 flex items-center justify-between gap-3 shrink-0 overflow-x-auto rvm-scroll"
        style={{
          borderBottom: "1px solid rgba(240, 198, 110, 0.16)",
          backgroundColor: "#0C0906",
        }}
      >
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => setSidebarOpen((p) => !p)}
            aria-label={sidebarOpen ? "Collapse sidebar" : "Expand sidebar"}
            title={sidebarOpen ? "Collapse sidebar" : "Expand sidebar"}
            className="hidden md:inline-flex items-center justify-center w-7 h-7 rounded-md cursor-pointer transition hover:brightness-125"
            style={{
              backgroundColor: "#130F0A",
              color: "#CBC0B0",
              border: "1px solid rgba(240,198,110,0.18)",
            }}
          >
            {sidebarOpen ? "⇤" : "⇥"}
          </button>
          <span className="font-mono-tabular font-semibold text-[14px] tracking-tight" style={{ color: "#F7F2EA" }}>
            <span style={{ color: "#F0C66E" }}>///</span> RedlineVM
          </span>
          <span
            className="hidden sm:inline-flex items-center gap-2 font-mono-tabular text-[12px] px-2.5 py-0.5 rounded-full"
            style={{
              backgroundColor: "#130F0A",
              color: "#F7F2EA",
              border: "1px solid rgba(240,198,110,0.2)",
            }}
          >
            <span className="w-2 h-2 rounded-full" style={{ backgroundColor: engineDotColor, boxShadow: `0 0 8px ${engineDotColor}` }} />
            {engineShortText}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0 text-[12px] font-mono-tabular">
          <button
            type="button"
            onClick={startTour}
            className="px-3 py-1 rounded-lg cursor-pointer transition hover:brightness-110 whitespace-nowrap font-sans font-medium"
            style={{
              backgroundColor: "rgba(240,198,110,0.12)",
              color: "#F0C66E",
              border: "1px solid rgba(240,198,110,0.34)",
            }}
          >
            60s Tour
          </button>
          <button
            type="button"
            onClick={() => setVerifierOpen(true)}
            className="px-3 py-1 rounded-lg cursor-pointer transition hover:brightness-110 whitespace-nowrap"
            style={{
              backgroundColor: "#130F0A",
              color: "#F7F2EA",
              border: "1px solid rgba(240,198,110,0.22)",
            }}
          >
            Verify Receipt
          </button>
          <button
            type="button"
            onClick={handleExportReceipt}
            className="hidden sm:inline-flex px-3 py-1 rounded-lg cursor-pointer transition hover:brightness-110 whitespace-nowrap"
            style={{
              backgroundColor: "#130F0A",
              color: "#F0C66E",
              border: "1px solid rgba(240,198,110,0.3)",
            }}
            data-testid="export-receipt-btn"
          >
            Export Receipt
          </button>
          <span
            className="hidden lg:inline-flex px-2.5 py-1 rounded-lg"
            style={{
              backgroundColor:
                report.failedProvenanceIds.length === 0
                  ? "rgba(74,222,128,0.1)"
                  : "rgba(255,107,91,0.14)",
              color: report.failedProvenanceIds.length === 0 ? "#4ADE80" : "#FF6B5B",
              border:
                report.failedProvenanceIds.length === 0
                  ? "1px solid rgba(74,222,128,0.3)"
                  : "1px solid rgba(255,107,91,0.4)",
            }}
          >
            {report.failedProvenanceIds.length === 0
              ? "33 TS · 18 Py"
              : `${report.failedProvenanceIds.length} Prov Rejected`}
          </span>
          {onToggleFullscreen && (
            <button
              type="button"
              onClick={onToggleFullscreen}
              className="px-3 py-1 rounded-lg cursor-pointer font-semibold whitespace-nowrap transition hover:brightness-110"
              style={
                fullscreen
                  ? {
                      background: "linear-gradient(135deg, #F0C66E 0%, #C8913F 100%)",
                      color: "#080604",
                    }
                  : {
                      backgroundColor: "#130F0A",
                      color: "#F7F2EA",
                      border: "1px solid rgba(240,198,110,0.34)",
                    }
              }
            >
              {fullscreen ? "Exit Fullscreen" : "Fullscreen ⤢"}
            </button>
          )}
        </div>
      </div>

      {/* Body: Collapsible 248px Grouped Sidebar + Independent Scroll Main Area */}
      <div className="flex-1 min-h-0 flex flex-col md:flex-row">
        {/* Sidebar */}
        <nav
          aria-label="Workbench sections"
          className={`shrink-0 flex flex-col justify-between gap-3 md:border-b-0 md:border-r md:overflow-y-auto rvm-scroll ${sidebarOpen ? "p-3.5 md:w-[248px]" : "md:hidden p-2"}`}
          style={{
            borderBottom: "1px solid rgba(240, 198, 110, 0.16)",
            borderRightColor: "rgba(240, 198, 110, 0.16)",
            backgroundColor: "#0C0906",
          }}
        >
          <div className="flex md:flex-col gap-3 min-w-0 overflow-x-auto md:overflow-x-visible rvm-scroll pb-1 md:pb-0">
            {navGroups.map((group) => (
              <div key={group.heading} className="flex md:flex-col gap-1.5 shrink-0 md:shrink">
                <div
                  className="hidden md:block font-mono-tabular text-[11.5px] font-semibold uppercase tracking-[0.14em] px-2 pt-1 pb-0.5"
                  style={{ color: "#A39686" }}
                >
                  {group.heading}
                </div>
                {group.items.map((item) => {
                  const isActive = tab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-pressed={isActive}
                      onClick={() => selectSidebarTab(item.id)}
                      className="text-left px-3.5 py-2.5 rounded-xl transition cursor-pointer shrink-0 md:w-full"
                      style={
                        isActive
                          ? {
                              background: "linear-gradient(135deg, #F0C66E 0%, #C8913F 100%)",
                              color: "#080604",
                            }
                          : {
                              backgroundColor: "transparent",
                              color: "#F7F2EA",
                              border: "1px solid rgba(240,198,110,0.12)",
                            }
                      }
                    >
                      <div className="text-[13.5px] font-semibold leading-snug whitespace-nowrap">
                        {item.label}
                      </div>
                      <div
                        className="text-[11.5px] font-mono-tabular mt-0.5 whitespace-nowrap"
                        style={{
                          color: isActive ? "rgba(8,6,4,0.78)" : "#A39686",
                        }}
                      >
                        {item.sub}
                      </div>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>

          {/* Version toggle in sidebar footer */}
          <div className="pt-0 md:pt-3 shrink-0 w-full md:border-t" style={{ borderColor: "rgba(240,198,110,0.16)" }}>
            <div className="hidden md:block text-[11.5px] font-mono-tabular uppercase tracking-[0.14em] mb-2 px-1" style={{ color: "#A39686" }}>
              Contract Version
            </div>
            <div
              className="flex rounded-xl p-1 w-full"
              style={{
                backgroundColor: "#080604",
                border: "1px solid rgba(240,198,110,0.2)",
              }}
              role="group"
              aria-label="Contract version"
            >
              <button
                type="button"
                aria-pressed={activeVersion === 1}
                onClick={() => handleVersionToggle(1)}
                className="flex-1 px-3 py-1.5 rounded-lg text-[12px] font-mono-tabular font-semibold cursor-pointer transition whitespace-nowrap"
                style={
                  activeVersion === 1
                    ? { backgroundColor: "#1C1712", color: "#F0C66E" }
                    : { color: "#A39686" }
                }
              >
                v1 Base
              </button>
              <button
                type="button"
                aria-pressed={activeVersion === 2}
                onClick={() => handleVersionToggle(2)}
                className="flex-1 px-3 py-1.5 rounded-lg text-[12px] font-mono-tabular font-semibold cursor-pointer transition whitespace-nowrap"
                style={
                  activeVersion === 2
                    ? { backgroundColor: "#1C1712", color: "#F0C66E" }
                    : { color: "#A39686" }
                }
              >
                v2 Amended
              </button>
            </div>
          </div>
        </nav>

        {/* Main scrollable workspace */}
        <div className="flex-1 min-w-0 min-h-0 overflow-y-auto rvm-scroll p-4 md:p-6 space-y-4">
          {!tourHintDismissed && !tourOpen && (
            <div
              className="px-4 py-2.5 rounded-xl flex flex-wrap items-center justify-between gap-2 text-[13.5px]"
              style={{
                backgroundColor: "#130F0A",
                border: "1px solid rgba(240,198,110,0.32)",
                color: "#F7F2EA",
              }}
            >
              <span>
                <strong style={{ color: "#F0C66E" }}>New to RedlineVM?</strong> Take the 60-second interactive walkthrough across all 4 pillars.
              </span>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={startTour}
                  className="px-3.5 py-1 rounded-lg text-[13.5px] font-semibold cursor-pointer"
                  style={{ background: "linear-gradient(135deg, #F0C66E, #C8913F)", color: "#080604" }}
                >
                  Start Tour →
                </button>
                <button
                  type="button"
                  onClick={() => setTourHintDismissed(true)}
                  className="px-2 py-1 text-[12px] cursor-pointer"
                  style={{ color: "#A39686" }}
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}
          {tab === "oracle" ? (
            <OracleAblationView />
          ) : tab === "universal" ? (
            <UniversalCompilerView
              engineStatus={engineStatus}
              engineCaps={engineCaps}
              engineUrl={ENGINE_URL}
            />
          ) : tab === "z3" ? (
            <Z3ProverView engineStatus={engineStatus} engineUrl={ENGINE_URL} />
          ) : tab === "sandbox" ? (
            <RedlineSandboxView />
          ) : tab === "blast" ? (
            <BlastRadiusView
              deal={effectiveDeal}
              nodes={activeNodes}
              report={report}
              onInspectNode={handleInspectFromBlast}
            />
          ) : (
            <>
              {/* KPI Strip (4 tight institutional readouts) */}
              {effectiveDeal === "itt" ? (
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
                  <div
                    className="rounded-xl p-3"
                    style={{ backgroundColor: "#130F0A", border: "1px solid rgba(231,189,100,0.12)" }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[11.5px] uppercase tracking-[0.12em]" style={{ color: "#A39686" }}>
                      <span>Pre-Amendment Wall</span>
                      <span className="font-mono-tabular text-[11.5px] shrink-0" style={{ color: activeVersion === 1 ? "#F0C66E" : "#a8a29e" }}>
                        {activeVersion === 1 ? "ACTIVE" : "SUPERSEDED"}
                      </span>
                    </div>
                    <div className="text-lg font-medium tabular-nums mt-1" style={{ color: "#F7F2EA" }}>
                      {activeVersion === 1 ? fmtUsd(ittBaseWall) : "$2,790,000,000"}
                    </div>
                    <div className="text-[11.5px] font-mono-tabular mt-0.5" style={{ color: "#A39686" }}>
                      Due 2028-03-02 · Single Class
                    </div>
                  </div>

                  <div
                    className="rounded-xl p-3"
                    style={{
                      backgroundColor: "#130F0A",
                      border:
                        ittAmendedWall === "0" && activeVersion === 2
                          ? "1px solid rgba(231,189,100,0.55)"
                          : "1px solid rgba(231,189,100,0.16)",
                    }}
                  >
                    <div className="text-[11.5px] uppercase tracking-[0.12em]" style={{ color: "#A39686" }}>
                      Amended Mar 2028 Wall
                    </div>
                    <div
                      data-testid="itt-amended-2028-wall"
                      className="text-lg font-medium tabular-nums mt-1"
                      style={{
                        color:
                          activeVersion === 2 && ittAmendedWall === "0"
                            ? "#F7F2EA"
                            : "#F0C66E",
                      }}
                    >
                      {activeVersion === 1
                        ? "—"
                        : fmtUsd(ittAmendedWall, ittAmendedWall === "0")}
                    </div>
                    <div className="text-[11.5px] font-mono-tabular mt-0.5" style={{ color: "#A39686" }}>
                      Non-Extended (BNP Paribas)
                    </div>
                  </div>

                  <div
                    className="rounded-xl p-3"
                    style={{ backgroundColor: "#130F0A", border: "1px solid rgba(231,189,100,0.12)" }}
                  >
                    <div className="text-[11.5px] uppercase tracking-[0.12em]" style={{ color: "#A39686" }}>
                      Final Jul 2030 Tranche
                    </div>
                    <div className="text-lg font-medium tabular-nums mt-1" style={{ color: "#F7F2EA" }}>
                      {activeVersion === 1 ? "—" : fmtUsd(ittFinal2030)}
                    </div>
                    <div className="text-[11.5px] font-mono-tabular mt-0.5" style={{ color: "#A39686" }}>
                      Due 2030-07-30 · Extended
                    </div>
                  </div>

                  <div
                    className="rounded-xl p-3"
                    style={{
                      backgroundColor: "rgba(231,189,100,0.08)",
                      border: "1px solid rgba(231,189,100,0.28)",
                    }}
                  >
                    <div className="text-[11.5px] uppercase tracking-[0.12em]" style={{ color: "#F0C66E" }}>
                      Runway Gained
                    </div>
                    <div className="text-lg font-medium tabular-nums mt-1" style={{ color: "#F7F2EA" }}>
                      {activeVersion === 1 ? "0 days" : `+${ittRunway ?? "—"} days`}
                    </div>
                    <div className="text-[11.5px] font-mono-tabular mt-0.5" style={{ color: "rgba(247,230,196,0.65)" }}>
                      days_between(2028, 2030)
                    </div>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
                  <div
                    className="rounded-xl p-3"
                    style={{ backgroundColor: "#130F0A", border: "1px solid rgba(231,189,100,0.12)" }}
                  >
                    <div className="text-[11.5px] uppercase tracking-[0.12em]" style={{ color: "#A39686" }}>
                      Revolving Commitment
                    </div>
                    <div className="text-lg font-medium tabular-nums mt-1" style={{ color: "#F7F2EA" }}>
                      {activeVersion === 1 ? "$1,500,000,000" : "$2,000,000,000"}
                    </div>
                    <div className="text-[11.5px] font-mono-tabular mt-0.5" style={{ color: "#F0C66E" }}>
                      {activeVersion === 1 ? "May 8, 2025 Base" : "+$500M Lift"}
                    </div>
                  </div>

                  <div
                    className="rounded-xl p-3"
                    style={{ backgroundColor: "#130F0A", border: "1px solid rgba(231,189,100,0.12)" }}
                  >
                    <div className="text-[11.5px] uppercase tracking-[0.12em]" style={{ color: "#A39686" }}>
                      Certain Funds Sublimit
                    </div>
                    <div className="text-lg font-medium tabular-nums mt-1" style={{ color: "#F7F2EA" }}>
                      {activeVersion === 1 ? "—" : "$1,000,000,000"}
                    </div>
                    <div className="text-[11.5px] font-mono-tabular mt-0.5" style={{ color: "#A39686" }}>
                      Part of $2.0B Commitments
                    </div>
                  </div>

                  <div
                    className="rounded-xl p-3"
                    style={{ backgroundColor: "#130F0A", border: "1px solid rgba(231,189,100,0.28)" }}
                  >
                    <div className="text-[11.5px] uppercase tracking-[0.12em]" style={{ color: "#F0C66E" }}>
                      {activeVersion === 1 ? "Base Fee 365/360" : "Amended Fee 365/360"}
                    </div>
                    <div className="text-lg font-medium tabular-nums mt-1" style={{ color: "#F7F2EA" }}>
                      {activeVersion === 1
                        ? fmtUsd(adskV1Fee?.computedValue, true)
                        : fmtUsd(adskV2Fee?.computedValue, true)}
                    </div>
                    <div className="text-[11.5px] font-mono-tabular mt-0.5" style={{ color: "#A39686" }}>
                      §2.03(a) · §2.12(b) actual/360
                    </div>
                  </div>

                  <div
                    className="rounded-xl p-3"
                    style={{ backgroundColor: "#130F0A", border: "1px solid rgba(231,189,100,0.12)" }}
                  >
                    <div className="text-[11.5px] uppercase tracking-[0.12em]" style={{ color: "#A39686" }}>
                      {activeVersion === 1 ? "Oracle Recall" : "Nominal Lift (+$500M)"}
                    </div>
                    <div className="text-lg font-medium tabular-nums mt-1" style={{ color: "#F7F2EA" }}>
                      {activeVersion === 1 ? "98.88%" : fmtUsd(adskLift?.computedValue)}
                    </div>
                    <div className="text-[11.5px] font-mono-tabular mt-0.5" style={{ color: "#A39686" }}>
                      98.88% Clean-Base Oracle
                    </div>
                  </div>
                </div>
              )}

              {/* Horizontal gold-accented Action Bar */}
              <div
                className="rounded-xl px-3.5 py-2.5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3"
                style={{
                  background:
                    "linear-gradient(90deg, rgba(231,189,100,0.09) 0%, rgba(28,23,19,0.92) 55%, #130F0A 100%)",
                  border: "1px solid rgba(231,189,100,0.24)",
                }}
              >
                {effectiveDeal === "itt" ? (
                  activeVersion === 1 ? (
                    <div className="flex flex-wrap items-center justify-between w-full gap-2 text-[14px]">
                      <span style={{ color: "#CBC0B0" }}>
                        Viewing <strong style={{ color: "#F7F2EA" }}>v1 Base Agreement</strong> ($2.875B Closing Date commitments on Feb 18, 2026). Switch to v2 to model the Dec 3 amendment.
                      </span>
                      <button
                        type="button"
                        onClick={() => handleVersionToggle(2)}
                        className="px-3.5 py-1.5 rounded-full text-[12px] font-semibold uppercase tracking-wider cursor-pointer"
                        style={{
                          background: "linear-gradient(135deg, #F0C66E, #a56e36)",
                          color: "#0e0904",
                        }}
                      >
                        Switch to v2 Amended →
                      </button>
                    </div>
                  ) : (
                    <>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 flex-1">
                        <div className="space-y-1">
                          <div className="flex items-center justify-between gap-2 text-[12px]">
                            <label htmlFor="wb-lender-elections" className="font-medium" style={{ color: "#F7F2EA" }}>
                              Lender Elections{" "}
                              <span className="font-mono-tabular text-[11.5px]" style={{ color: "#F0C66E" }}>
                                (Uncontrolled · Jan 8 2:00 PM)
                              </span>
                            </label>
                            <span className="font-mono-tabular font-semibold" style={{ color: "#F7F2EA" }}>
                              {fmtUsd(String(lenderElections))}
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            <input
                              id="wb-lender-elections"
                              type="range"
                              min={0}
                              max={220000000}
                              step={5000000}
                              value={lenderElections}
                              onChange={(e) => setLenderElections(Number(e.target.value))}
                              className="flex-1 rvm-gold-slider"
                            />
                            <input
                              type="number"
                              aria-label="Lender Elections USD millions"
                              min={0}
                              max={220}
                              step={5}
                              value={Math.round(lenderElections / 1_000_000)}
                              onChange={(e) =>
                                setLenderElections(clampAmt(Number(e.target.value) * 1_000_000))
                              }
                              className="w-14 rounded px-1.5 py-0.5 text-[12px] font-mono-tabular text-right"
                              style={{
                                backgroundColor: "#0C0906",
                                border: "1px solid rgba(231,189,100,0.22)",
                                color: "#F7F2EA",
                              }}
                            />
                          </div>
                        </div>

                        <div className="space-y-1">
                          <div className="flex items-center justify-between gap-2 text-[12px]">
                            <label htmlFor="wb-directed-prepay" className="font-medium" style={{ color: "#F7F2EA" }}>
                              Directed Prepayment{" "}
                              <span className="font-mono-tabular text-[11.5px]" style={{ color: "#CBC0B0" }}>
                                (Borrower Decision · §2.05(a))
                              </span>
                            </label>
                            <span className="font-mono-tabular font-semibold" style={{ color: "#F7F2EA" }}>
                              {fmtUsd(String(directedPrepayment))}
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            <input
                              id="wb-directed-prepay"
                              type="range"
                              min={0}
                              max={220000000}
                              step={5000000}
                              value={directedPrepayment}
                              onChange={(e) => setDirectedPrepayment(Number(e.target.value))}
                              className="flex-1 rvm-gold-slider"
                            />
                            <input
                              type="number"
                              aria-label="Directed Prepayment USD millions"
                              min={0}
                              max={220}
                              step={5}
                              value={Math.round(directedPrepayment / 1_000_000)}
                              onChange={(e) =>
                                setDirectedPrepayment(clampAmt(Number(e.target.value) * 1_000_000))
                              }
                              className="w-14 rounded px-1.5 py-0.5 text-[12px] font-mono-tabular text-right"
                              style={{
                                backgroundColor: "#0C0906",
                                border: "1px solid rgba(231,189,100,0.22)",
                                color: "#F7F2EA",
                              }}
                            />
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setLenderElections(0);
                            setDirectedPrepayment(0);
                          }}
                          className="px-2.5 py-1.5 rounded-full text-[12px] font-mono-tabular cursor-pointer"
                          style={{
                            backgroundColor: "#0C0906",
                            border: "1px solid rgba(231,189,100,0.2)",
                            color: "#F7F2EA",
                          }}
                        >
                          Default
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setLenderElections(100_000_000);
                            setDirectedPrepayment(120_000_000);
                          }}
                          className="px-3.5 py-1.5 rounded-full text-[12px] font-semibold cursor-pointer whitespace-nowrap"
                          style={{
                            background: "linear-gradient(135deg, #F0C66E 0%, #a56e36 100%)",
                            color: "#0e0904",
                          }}
                        >
                          Wipe 2028 Wall → $0.00
                        </button>
                      </div>
                    </>
                  )
                ) : (
                  <>
                    <div className="flex flex-wrap items-center gap-2.5 flex-1">
                      <label
                        htmlFor="wb-adsk-rating"
                        className="text-[12px] uppercase tracking-[0.14em] font-mono-tabular shrink-0"
                        style={{ color: "#F0C66E" }}
                      >
                        Assumed Rating · §2.03(a) actual/360
                      </label>
                      <select
                        id="wb-adsk-rating"
                        value={ratingRate}
                        onChange={(e) => setRatingRate(e.target.value)}
                        className="rounded-lg px-2.5 py-1.5 text-[11.5px] font-mono-tabular focus:outline-none"
                        style={{
                          backgroundColor: "#0C0906",
                          border: "1px solid rgba(231,189,100,0.28)",
                          color: "#F7F2EA",
                        }}
                      >
                        {AUTODESK_RATING_TIERS.map((tier) => (
                          <option key={tier.value} value={tier.value}>
                            {tier.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    {activeVersion === 2 && (
                      <button
                        type="button"
                        onClick={handleToggleTrap}
                        className="px-3.5 py-1.5 rounded-full text-[12px] font-semibold cursor-pointer whitespace-nowrap shrink-0 transition"
                        style={
                          injectTrap
                            ? {
                                backgroundColor: "#dc2626",
                                color: "#fef2f2",
                                border: "1px solid #FF6B5B",
                              }
                            : {
                                backgroundColor: "rgba(239,68,68,0.12)",
                                color: "#fca5a5",
                                border: "1px solid rgba(239,68,68,0.45)",
                              }
                        }
                      >
                        {injectTrap
                          ? "Clear Rejected Trap ×"
                          : "Inject Deleted $1.5B Citation →"}
                      </button>
                    )}
                  </>
                )}
              </div>

              {/* Bottom 2-Column Workspace */}
              <div className="grid grid-cols-1 xl:grid-cols-12 gap-3">
                {/* Left: DAG + (on Autodesk) Plain-Text Fusion vs Clean Parse Diff */}
                <div className="xl:col-span-7 space-y-3 min-w-0">
                  <div
                    className="rounded-xl p-3"
                    style={{
                      backgroundColor: "#130F0A",
                      border: "1px solid rgba(231,189,100,0.12)",
                    }}
                  >
                    <DagCanvas
                      deal={effectiveDeal}
                      nodes={activeNodes}
                      report={report}
                      selectedNodeId={selectedNode?.id ?? ""}
                      onSelectNode={setSelectedNodeId}
                    />
                  </div>

                  {effectiveDeal === "autodesk" && (
                    <div
                      className="rounded-xl p-3 grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-[12px]"
                      style={{
                        backgroundColor: "#130F0A",
                        border: "1px solid rgba(231,189,100,0.14)",
                      }}
                    >
                      <div
                        className="rounded-lg p-2.5 space-y-1"
                        style={{
                          backgroundColor: "rgba(239,68,68,0.06)",
                          border: "1px solid rgba(239,68,68,0.28)",
                        }}
                      >
                        <div className="text-[11.5px] font-mono-tabular uppercase tracking-[0.14em] font-semibold" style={{ color: "#FF6B5B" }}>
                          Plain-Text Fusion (Broken)
                        </div>
                        <div className="font-mono-tabular break-all" style={{ color: "#F7F2EA" }}>
                          {STUDIO_BUNDLE.fusionDemos.coverRaw}
                        </div>
                        <div className="font-mono-tabular leading-snug" style={{ color: "#CBC0B0" }}>
                          {STUDIO_BUNDLE.fusionDemos.immaterialRaw}
                        </div>
                      </div>
                      <div
                        className="rounded-lg p-2.5 space-y-1"
                        style={{
                          backgroundColor: "rgba(231,189,100,0.06)",
                          border: "1px solid rgba(231,189,100,0.28)",
                        }}
                      >
                        <div className="text-[11.5px] font-mono-tabular uppercase tracking-[0.14em] font-semibold" style={{ color: "#F0C66E" }}>
                          RedlineVM Clean Parse
                        </div>
                        <div className="font-mono-tabular" style={{ color: "#F7F2EA" }}>
                          {STUDIO_BUNDLE.fusionDemos.coverAmended}
                        </div>
                        <div className="font-mono-tabular leading-snug" style={{ color: "#F7F2EA" }}>
                          {STUDIO_BUNDLE.fusionDemos.immaterialAmended}
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {/* Right: Live Cryptographic Span Inspector */}
                <div
                  className="xl:col-span-5 rounded-xl p-3 max-h-[540px] overflow-y-auto rvm-scroll min-w-0"
                  style={{
                    backgroundColor: "#130F0A",
                    border: "1px solid rgba(231,189,100,0.12)",
                  }}
                >
                  <SpanInspector node={selectedNode} evaluated={selectedEval} />
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {verifierOpen && (
        <ReceiptVerifierModal
          currentReceipt={buildCurrentReceipt()}
          onClose={() => setVerifierOpen(false)}
        />
      )}

      {tourOpen && (
        <ProductTour
          stepIndex={tourStep}
          onStepChange={handleTourStep}
          onClose={closeTour}
        />
      )}
    </div>
  );
}
