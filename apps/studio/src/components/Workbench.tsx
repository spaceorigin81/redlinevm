import { useEffect, useMemo, useState, type ReactElement } from "react";
import {
  AUTODESK_RATING_TIERS,
  evaluateAmendmentGraph,
} from "@redlinevm/core";
import { decodeBase64Slices, STUDIO_BUNDLE } from "../data/studio-bundle";
import { BlastRadiusView } from "./BlastRadiusView";
import { DagCanvas, type DealKey } from "./DagCanvas";
import { OracleAblationView } from "./OracleAblationView";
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

  const navItems: Array<{ id: WorkbenchTab; label: string; sub: string }> = [
    { id: "itt", label: "ITT Inc. · Dec 2026", sub: "Maturity Wall" },
    { id: "autodesk", label: "Autodesk · Jun 2026", sub: "Redline HTML" },
    { id: "blast", label: "Blast-Radius Diff", sub: "Overrides & Stale" },
    { id: "sandbox", label: "Live Redline Sandbox", sub: "Paste SEC HTML" },
    { id: "universal", label: "Universal Compiler", sub: "PDF · DOCX · Symbol" },
    { id: "z3", label: "Z3 Prover & Memory", sub: "SMT · Tombstoner" },
    { id: "oracle", label: "Oracle & Ablation", sub: "98.88% · 6 Cells" },
  ];

  return (
    <div
      className="w-full flex flex-col overflow-hidden"
      style={{
        backgroundColor: "#151210",
        borderRadius: "calc(16 * var(--u))",
        border: "1px solid rgba(231, 189, 100, 0.16)",
        boxShadow:
          "0 40px 120px rgba(0, 0, 0, 0.78), 0 0 80px rgba(231, 189, 100, 0.08)",
        pointerEvents: interactive ? "auto" : "none",
        maxHeight: "min(82vh, 760px)",
      }}
      data-testid="workbench-card"
    >
      {/* Top quiet status strip */}
      <div
        className="px-4 py-2 flex flex-wrap items-center justify-between gap-2 shrink-0"
        style={{
          borderBottom: "1px solid rgba(231, 189, 100, 0.14)",
          backgroundColor: "#110e0b",
        }}
      >
        <div className="flex flex-wrap items-center gap-2 text-[10.5px] font-mono-tabular">
          <span
            className="w-1.5 h-1.5 rounded-full"
            style={{ backgroundColor: "#e7bd64", boxShadow: "0 0 8px #e7bd64" }}
          />
          <span className="font-semibold tracking-[0.12em] uppercase" style={{ color: "#f7e6c4" }}>
            Extraction Recorded · Compiler Live
          </span>
          <span style={{ color: "rgba(245,244,247,0.42)" }}>
            Verifies quote provenance &amp; Decimal arithmetic — not legal advice.
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[10px] font-mono-tabular">
          <button
            type="button"
            onClick={() => setVerifierOpen(true)}
            className="px-2.5 py-0.5 cursor-pointer transition hover:brightness-110 whitespace-nowrap"
            style={{
              backgroundColor: "#1c1713",
              color: "#e7bd64",
              border: "1px solid rgba(231,189,100,0.28)",
            }}
          >
            Verify Receipt
          </button>
          <button
            type="button"
            onClick={handleExportReceipt}
            className="px-2.5 py-0.5 cursor-pointer transition hover:brightness-110 whitespace-nowrap"
            style={{
              backgroundColor: "rgba(231,189,100,0.12)",
              color: "#f7e6c4",
              border: "1px solid rgba(231,189,100,0.34)",
            }}
            data-testid="export-receipt-btn"
          >
            Export Audit Receipt (.json)
          </button>
          <span
            className="px-2 py-0.5"
            style={{
              backgroundColor:
                report.failedProvenanceIds.length === 0
                  ? "rgba(231,189,100,0.08)"
                  : "rgba(239,68,68,0.14)",
              color: report.failedProvenanceIds.length === 0 ? "#e7bd64" : "#fca5a5",
              border:
                report.failedProvenanceIds.length === 0
                  ? "1px solid rgba(231,189,100,0.24)"
                  : "1px solid rgba(239,68,68,0.4)",
            }}
          >
            {report.failedProvenanceIds.length === 0
              ? "0 Prov Failures"
              : `${report.failedProvenanceIds.length} Prov Rejected`}
          </span>
          <span
            className="px-2 py-0.5"
            style={{
              backgroundColor: "#1c1713",
              color: "rgba(245,244,247,0.7)",
              border: "1px solid rgba(231,189,100,0.14)",
            }}
          >
            33 TS · 18 Py
          </span>
        </div>
      </div>

      {/* Body: Sidebar (195u on desktop) + Main Area */}
      <div className="flex-1 min-h-0 flex flex-col md:flex-row">
        {/* Sidebar */}
        <nav
          aria-label="Workbench sections"
          className="shrink-0 p-3 flex flex-col justify-between gap-2 md:w-[calc(195*var(--u))] md:min-w-[178px] md:border-b-0 md:border-r"
          style={{
            borderBottom: "1px solid rgba(231, 189, 100, 0.12)",
            borderRightColor: "rgba(231, 189, 100, 0.12)",
            backgroundColor: "#120f0c",
          }}
        >
          <div className="flex md:flex-col gap-1.5 min-w-0 overflow-x-auto md:overflow-x-visible rvm-scroll pb-1 md:pb-0">
            {navItems.map((item) => {
              const isActive = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={isActive}
                  onClick={() => selectSidebarTab(item.id)}
                  className="text-left px-3 py-2 rounded-lg transition cursor-pointer shrink-0 md:w-full"
                  style={
                    isActive
                      ? {
                          background: "linear-gradient(135deg, #e7bd64 0%, #a56e36 100%)",
                          color: "#0e0904",
                        }
                      : {
                          backgroundColor: "transparent",
                          color: "rgba(245,244,247,0.72)",
                          border: "1px solid rgba(231,189,100,0.1)",
                        }
                  }
                >
                  <div className="text-[11.5px] font-semibold leading-tight whitespace-nowrap">
                    {item.label}
                  </div>
                  <div
                    className="text-[9.5px] font-mono-tabular mt-0.5 whitespace-nowrap"
                    style={{
                      color: isActive ? "rgba(14,9,4,0.72)" : "rgba(245,244,247,0.44)",
                    }}
                  >
                    {item.sub}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Version toggle in sidebar footer */}
          <div className="pt-0 md:pt-3 shrink-0 w-full md:border-t" style={{ borderColor: "rgba(231,189,100,0.12)" }}>
            <div className="hidden md:block text-[9.5px] font-mono-tabular uppercase tracking-[0.16em] mb-1.5 px-1" style={{ color: "rgba(245,244,247,0.44)" }}>
              Contract Version
            </div>
            <div
              className="flex rounded-lg p-0.5 w-full"
              style={{
                backgroundColor: "#0e0904",
                border: "1px solid rgba(231,189,100,0.16)",
              }}
              role="group"
              aria-label="Contract version"
            >
              <button
                type="button"
                aria-pressed={activeVersion === 1}
                onClick={() => handleVersionToggle(1)}
                className="flex-1 px-2.5 py-1.5 rounded-md text-[10.5px] font-mono-tabular font-medium cursor-pointer transition whitespace-nowrap"
                style={
                  activeVersion === 1
                    ? { backgroundColor: "#262019", color: "#f7e6c4" }
                    : { color: "rgba(245,244,247,0.52)" }
                }
              >
                v1 Base
              </button>
              <button
                type="button"
                aria-pressed={activeVersion === 2}
                onClick={() => handleVersionToggle(2)}
                className="flex-1 px-2.5 py-1.5 rounded-md text-[10.5px] font-mono-tabular font-medium cursor-pointer transition whitespace-nowrap"
                style={
                  activeVersion === 2
                    ? { backgroundColor: "#262019", color: "#f7e6c4" }
                    : { color: "rgba(245,244,247,0.52)" }
                }
              >
                v2 Amended
              </button>
            </div>
          </div>
        </nav>

        {/* Main scrollable workspace */}
        <div className="flex-1 min-w-0 min-h-0 overflow-y-auto rvm-scroll p-3.5 md:p-4 space-y-3">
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
                    style={{ backgroundColor: "#1c1713", border: "1px solid rgba(231,189,100,0.12)" }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[10px] uppercase tracking-[0.12em]" style={{ color: "rgba(245,244,247,0.52)" }}>
                      <span>Pre-Amendment Wall</span>
                      <span className="font-mono-tabular text-[9px] shrink-0" style={{ color: activeVersion === 1 ? "#e7bd64" : "#a8a29e" }}>
                        {activeVersion === 1 ? "ACTIVE" : "SUPERSEDED"}
                      </span>
                    </div>
                    <div className="text-lg font-medium tabular-nums mt-1" style={{ color: "#f5f4f7" }}>
                      {activeVersion === 1 ? fmtUsd(ittBaseWall) : "$2,790,000,000"}
                    </div>
                    <div className="text-[10px] font-mono-tabular mt-0.5" style={{ color: "rgba(245,244,247,0.45)" }}>
                      Due 2028-03-02 · Single Class
                    </div>
                  </div>

                  <div
                    className="rounded-xl p-3"
                    style={{
                      backgroundColor: "#1c1713",
                      border:
                        ittAmendedWall === "0" && activeVersion === 2
                          ? "1px solid rgba(231,189,100,0.55)"
                          : "1px solid rgba(231,189,100,0.16)",
                    }}
                  >
                    <div className="text-[10px] uppercase tracking-[0.12em]" style={{ color: "rgba(245,244,247,0.52)" }}>
                      Amended Mar 2028 Wall
                    </div>
                    <div
                      data-testid="itt-amended-2028-wall"
                      className="text-lg font-medium tabular-nums mt-1"
                      style={{
                        color:
                          activeVersion === 2 && ittAmendedWall === "0"
                            ? "#f7e6c4"
                            : "#e7bd64",
                      }}
                    >
                      {activeVersion === 1
                        ? "—"
                        : fmtUsd(ittAmendedWall, ittAmendedWall === "0")}
                    </div>
                    <div className="text-[10px] font-mono-tabular mt-0.5" style={{ color: "rgba(245,244,247,0.45)" }}>
                      Non-Extended (BNP Paribas)
                    </div>
                  </div>

                  <div
                    className="rounded-xl p-3"
                    style={{ backgroundColor: "#1c1713", border: "1px solid rgba(231,189,100,0.12)" }}
                  >
                    <div className="text-[10px] uppercase tracking-[0.12em]" style={{ color: "rgba(245,244,247,0.52)" }}>
                      Final Jul 2030 Tranche
                    </div>
                    <div className="text-lg font-medium tabular-nums mt-1" style={{ color: "#f5f4f7" }}>
                      {activeVersion === 1 ? "—" : fmtUsd(ittFinal2030)}
                    </div>
                    <div className="text-[10px] font-mono-tabular mt-0.5" style={{ color: "rgba(245,244,247,0.45)" }}>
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
                    <div className="text-[10px] uppercase tracking-[0.12em]" style={{ color: "#e7bd64" }}>
                      Runway Gained
                    </div>
                    <div className="text-lg font-medium tabular-nums mt-1" style={{ color: "#f7e6c4" }}>
                      {activeVersion === 1 ? "0 days" : `+${ittRunway ?? "—"} days`}
                    </div>
                    <div className="text-[10px] font-mono-tabular mt-0.5" style={{ color: "rgba(247,230,196,0.65)" }}>
                      days_between(2028, 2030)
                    </div>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
                  <div
                    className="rounded-xl p-3"
                    style={{ backgroundColor: "#1c1713", border: "1px solid rgba(231,189,100,0.12)" }}
                  >
                    <div className="text-[10px] uppercase tracking-[0.12em]" style={{ color: "rgba(245,244,247,0.52)" }}>
                      Revolving Commitment
                    </div>
                    <div className="text-lg font-medium tabular-nums mt-1" style={{ color: "#f5f4f7" }}>
                      {activeVersion === 1 ? "$1,500,000,000" : "$2,000,000,000"}
                    </div>
                    <div className="text-[10px] font-mono-tabular mt-0.5" style={{ color: "#e7bd64" }}>
                      {activeVersion === 1 ? "May 8, 2025 Base" : "+$500M Lift"}
                    </div>
                  </div>

                  <div
                    className="rounded-xl p-3"
                    style={{ backgroundColor: "#1c1713", border: "1px solid rgba(231,189,100,0.12)" }}
                  >
                    <div className="text-[10px] uppercase tracking-[0.12em]" style={{ color: "rgba(245,244,247,0.52)" }}>
                      Certain Funds Sublimit
                    </div>
                    <div className="text-lg font-medium tabular-nums mt-1" style={{ color: "#f5f4f7" }}>
                      {activeVersion === 1 ? "—" : "$1,000,000,000"}
                    </div>
                    <div className="text-[10px] font-mono-tabular mt-0.5" style={{ color: "rgba(245,244,247,0.45)" }}>
                      Part of $2.0B Commitments
                    </div>
                  </div>

                  <div
                    className="rounded-xl p-3"
                    style={{ backgroundColor: "#1c1713", border: "1px solid rgba(231,189,100,0.28)" }}
                  >
                    <div className="text-[10px] uppercase tracking-[0.12em]" style={{ color: "#e7bd64" }}>
                      {activeVersion === 1 ? "Base Fee 365/360" : "Amended Fee 365/360"}
                    </div>
                    <div className="text-lg font-medium tabular-nums mt-1" style={{ color: "#f7e6c4" }}>
                      {activeVersion === 1
                        ? fmtUsd(adskV1Fee?.computedValue, true)
                        : fmtUsd(adskV2Fee?.computedValue, true)}
                    </div>
                    <div className="text-[10px] font-mono-tabular mt-0.5" style={{ color: "rgba(245,244,247,0.48)" }}>
                      §2.03(a) · §2.12(b) actual/360
                    </div>
                  </div>

                  <div
                    className="rounded-xl p-3"
                    style={{ backgroundColor: "#1c1713", border: "1px solid rgba(231,189,100,0.12)" }}
                  >
                    <div className="text-[10px] uppercase tracking-[0.12em]" style={{ color: "rgba(245,244,247,0.52)" }}>
                      {activeVersion === 1 ? "Oracle Recall" : "Nominal Lift (+$500M)"}
                    </div>
                    <div className="text-lg font-medium tabular-nums mt-1" style={{ color: "#f5f4f7" }}>
                      {activeVersion === 1 ? "98.88%" : fmtUsd(adskLift?.computedValue)}
                    </div>
                    <div className="text-[10px] font-mono-tabular mt-0.5" style={{ color: "rgba(245,244,247,0.45)" }}>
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
                    "linear-gradient(90deg, rgba(231,189,100,0.09) 0%, rgba(28,23,19,0.92) 55%, #1c1713 100%)",
                  border: "1px solid rgba(231,189,100,0.24)",
                }}
              >
                {effectiveDeal === "itt" ? (
                  activeVersion === 1 ? (
                    <div className="flex flex-wrap items-center justify-between w-full gap-2 text-xs">
                      <span style={{ color: "rgba(245,244,247,0.72)" }}>
                        Viewing <strong style={{ color: "#f7e6c4" }}>v1 Base Agreement</strong> ($2.875B Closing Date commitments on Feb 18, 2026). Switch to v2 to model the Dec 3 amendment.
                      </span>
                      <button
                        type="button"
                        onClick={() => handleVersionToggle(2)}
                        className="px-3.5 py-1.5 rounded-full text-[11px] font-semibold uppercase tracking-wider cursor-pointer"
                        style={{
                          background: "linear-gradient(135deg, #e7bd64, #a56e36)",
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
                          <div className="flex items-center justify-between gap-2 text-[10.5px]">
                            <label htmlFor="wb-lender-elections" className="font-medium" style={{ color: "#f5f4f7" }}>
                              Lender Elections{" "}
                              <span className="font-mono-tabular text-[9.5px]" style={{ color: "#e7bd64" }}>
                                (Uncontrolled · Jan 8 2:00 PM)
                              </span>
                            </label>
                            <span className="font-mono-tabular font-semibold" style={{ color: "#f7e6c4" }}>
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
                              className="w-14 rounded px-1.5 py-0.5 text-[10.5px] font-mono-tabular text-right"
                              style={{
                                backgroundColor: "#110e0b",
                                border: "1px solid rgba(231,189,100,0.22)",
                                color: "#f7e6c4",
                              }}
                            />
                          </div>
                        </div>

                        <div className="space-y-1">
                          <div className="flex items-center justify-between gap-2 text-[10.5px]">
                            <label htmlFor="wb-directed-prepay" className="font-medium" style={{ color: "#f5f4f7" }}>
                              Directed Prepayment{" "}
                              <span className="font-mono-tabular text-[9.5px]" style={{ color: "rgba(245,244,247,0.58)" }}>
                                (Borrower Decision · §2.05(a))
                              </span>
                            </label>
                            <span className="font-mono-tabular font-semibold" style={{ color: "#f7e6c4" }}>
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
                              className="w-14 rounded px-1.5 py-0.5 text-[10.5px] font-mono-tabular text-right"
                              style={{
                                backgroundColor: "#110e0b",
                                border: "1px solid rgba(231,189,100,0.22)",
                                color: "#f7e6c4",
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
                          className="px-2.5 py-1.5 rounded-full text-[10.5px] font-mono-tabular cursor-pointer"
                          style={{
                            backgroundColor: "#110e0b",
                            border: "1px solid rgba(231,189,100,0.2)",
                            color: "rgba(245,244,247,0.78)",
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
                          className="px-3.5 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer whitespace-nowrap"
                          style={{
                            background: "linear-gradient(135deg, #e7bd64 0%, #a56e36 100%)",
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
                        className="text-[10.5px] uppercase tracking-[0.14em] font-mono-tabular shrink-0"
                        style={{ color: "#e7bd64" }}
                      >
                        Assumed Rating · §2.03(a) actual/360
                      </label>
                      <select
                        id="wb-adsk-rating"
                        value={ratingRate}
                        onChange={(e) => setRatingRate(e.target.value)}
                        className="rounded-lg px-2.5 py-1.5 text-[11.5px] font-mono-tabular focus:outline-none"
                        style={{
                          backgroundColor: "#110e0b",
                          border: "1px solid rgba(231,189,100,0.28)",
                          color: "#f5f4f7",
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
                        className="px-3.5 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer whitespace-nowrap shrink-0 transition"
                        style={
                          injectTrap
                            ? {
                                backgroundColor: "#dc2626",
                                color: "#fef2f2",
                                border: "1px solid #ef4444",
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
                      backgroundColor: "#1c1713",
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
                      className="rounded-xl p-3 grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-[10.5px]"
                      style={{
                        backgroundColor: "#1c1713",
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
                        <div className="text-[9.5px] font-mono-tabular uppercase tracking-[0.14em] font-semibold" style={{ color: "#ef4444" }}>
                          Plain-Text Fusion (Broken)
                        </div>
                        <div className="font-mono-tabular break-all" style={{ color: "rgba(245,244,247,0.78)" }}>
                          {STUDIO_BUNDLE.fusionDemos.coverRaw}
                        </div>
                        <div className="font-mono-tabular leading-snug" style={{ color: "rgba(245,244,247,0.68)" }}>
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
                        <div className="text-[9.5px] font-mono-tabular uppercase tracking-[0.14em] font-semibold" style={{ color: "#e7bd64" }}>
                          RedlineVM Clean Parse
                        </div>
                        <div className="font-mono-tabular" style={{ color: "#f7e6c4" }}>
                          {STUDIO_BUNDLE.fusionDemos.coverAmended}
                        </div>
                        <div className="font-mono-tabular leading-snug" style={{ color: "#f5f4f7" }}>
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
                    backgroundColor: "#1c1713",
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
    </div>
  );
}
