import type { ReactElement } from "react";
import type { CompiledNode, GraphAuditReport } from "@redlinevm/core";

export type DealKey = "itt" | "autodesk";

interface DagCanvasProps {
  deal: DealKey;
  nodes: CompiledNode[];
  report: GraphAuditReport;
  selectedNodeId: string;
  onSelectNode: (nodeId: string) => void;
  expanded?: boolean;
}

interface Pos {
  x: number;
  y: number;
}

const NODE_W = 204;
const NODE_H = 56;

const ITT_POS: Record<string, Pos> = {
  itt_v1_closing_commitments: { x: 16, y: 18 },
  itt_v1_maturity_rule: { x: 16, y: 92 },
  itt_v1_base_maturity_date: { x: 256, y: 92 },
  itt_v1_base_prepay_rule: { x: 16, y: 166 },
  itt_v1_base_2028_wall: { x: 496, y: 126 },

  itt_v2_ext_initial: { x: 16, y: 264 },
  itt_v2_non_ext_initial: { x: 16, y: 338 },
  itt_v2_non_ext_maturity_date: { x: 16, y: 412 },
  itt_v2_ext_maturity_date: { x: 256, y: 412 },
  itt_v2_election_rule: { x: 16, y: 486 },
  itt_v2_prepay_rule: { x: 16, y: 560 },

  itt_v2_total_outstanding: { x: 256, y: 264 },
  itt_lender_elections: { x: 256, y: 486 },
  itt_directed_prepayment: { x: 256, y: 560 },

  itt_v2_final_2030_tranche: { x: 496, y: 264 },
  itt_v2_post_election_stub: { x: 496, y: 338 },
  itt_v2_runway_days_gained: { x: 496, y: 412 },
  itt_v2_amended_2028_wall: { x: 496, y: 486 },
};

const ADSK_POS: Record<string, Pos> = {
  adsk_v1_commitment: { x: 16, y: 24 },
  adsk_v1_immaterial_sub: { x: 16, y: 106 },
  adsk_facility_fee_rule: { x: 16, y: 188 },
  adsk_actual_360_rule: { x: 16, y: 270 },
  adsk_assumed_fee_rate: { x: 16, y: 352 },

  adsk_v2_commitment: { x: 256, y: 24 },
  adsk_v2_immaterial_sub: { x: 256, y: 106 },
  adsk_v1_facility_fee_365: { x: 256, y: 188 },

  adsk_v2_commitment_lift: { x: 496, y: 24 },
  adsk_v2_certain_funds_sublimit: { x: 496, y: 106 },
  adsk_v2_facility_fee_365: { x: 496, y: 230 },
  adsk_v2_nominal_annual_lift: { x: 496, y: 320 },

  adsk_trap_deleted_citation: { x: 256, y: 428 },
};

function shortVal(raw: string | undefined): string {
  if (!raw) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const n = Number(raw);
  if (!Number.isFinite(n)) return raw;
  if (n > 0 && n < 0.01) return `${(n * 100).toFixed(3)}%`;
  if (Math.abs(n) >= 1_000_000_000) {
    return `$${(n / 1_000_000_000).toFixed(n % 1_000_000_000 === 0 ? 1 : 2)}B`;
  }
  if (Math.abs(n) >= 1_000_000) {
    return `$${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 2)}M`;
  }
  if (raw.includes(".")) {
    return `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  return n.toLocaleString("en-US");
}

function nodePalette(
  status: string,
  provenancePassed: boolean,
  selected: boolean,
): { fill: string; stroke: string; badge: string; badgeText: string; valueText: string; label: string } {
  if (!provenancePassed) {
    return {
      fill: "#261010",
      stroke: selected ? "#f87171" : "#dc2626",
      badge: "#991b1b",
      badgeText: "#fee2e2",
      valueText: "#fca5a5",
      label: "REJECTED",
    };
  }
  switch (status) {
    case "SUPERSEDED":
      return {
        fill: "#1b1815",
        stroke: selected ? "#a8a29e" : "#57534e",
        badge: "#292524",
        badgeText: "#a8a29e",
        valueText: "#a8a29e",
        label: "SUPERSEDED",
      };
    case "STALE":
      return {
        fill: "#24190a",
        stroke: selected ? "#fbbf24" : "#d97706",
        badge: "#92400e",
        badgeText: "#fef3c7",
        valueText: "#fcd34d",
        label: "STALE",
      };
    default:
      return {
        fill: "#1c1713",
        stroke: selected ? "#f7e6c4" : "rgba(231, 189, 100, 0.55)",
        badge: "rgba(231, 189, 100, 0.2)",
        badgeText: "#f7e6c4",
        valueText: "#e7bd64",
        label: "ACTIVE",
      };
  }
}

function truncateLabel(label: string, maxLen = 29): string {
  return label.length <= maxLen ? label : label.slice(0, maxLen - 1) + "…";
}

export function DagCanvas({
  deal,
  nodes,
  report,
  selectedNodeId,
  onSelectNode,
  expanded = false,
}: DagCanvasProps): ReactElement {
  const posMap = deal === "itt" ? ITT_POS : ADSK_POS;
  const visibleNodes = nodes.filter((n) => report.nodes[n.id] !== undefined);
  const viewBoxH = deal === "itt" ? 634 : 504;

  return (
    <div className="flex flex-col h-full min-w-0">
      <div className="flex items-center justify-between gap-2 pb-2 mb-2" style={{ borderBottom: "1px solid rgba(231,189,100,0.12)" }}>
        <div className="text-[11px] font-medium uppercase tracking-[0.16em]" style={{ color: "rgba(245,244,247,0.72)" }}>
          Interactive Dependency Graph
        </div>
        <div className="text-[11px] font-mono-tabular" style={{ color: "rgba(245,244,247,0.52)" }}>
          {visibleNodes.length} nodes
          {report.failedProvenanceIds.length > 0 && (
            <span className="ml-2 font-semibold" style={{ color: "#ef4444" }}>
              · {report.failedProvenanceIds.length} rejected
            </span>
          )}
        </div>
      </div>

      <div
        className="overflow-x-auto rvm-scroll rounded-xl flex-1"
        style={{
          backgroundColor: "#110e0b",
          border: "1px solid rgba(231, 189, 100, 0.12)",
        }}
      >
        <svg
          viewBox={`0 0 716 ${viewBoxH}`}
          className={`w-full h-auto block ${expanded ? "min-w-[660px]" : "min-w-[560px]"}`}
          role="img"
          aria-label="RedlineVM compiled dependency graph"
        >
          <defs>
            <marker
              id="rvm-arrow-dep"
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#b8934a" />
            </marker>
            <marker
              id="rvm-arrow-ovr"
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#78716c" />
            </marker>
          </defs>

          {/* Edges */}
          {visibleNodes.map((node) => {
            const from = posMap[node.id];
            if (!from) return null;
            return node.edges.map((edge) => {
              const to = posMap[edge.targetId];
              if (!to || !report.nodes[edge.targetId]) return null;
              const isOverride = edge.kind === "OVERRIDES";
              const x1 = from.x + NODE_W / 2;
              const y1 = from.y + NODE_H / 2;
              const x2 = to.x + NODE_W / 2;
              const y2 = to.y + NODE_H / 2;
              const mx = (x1 + x2) / 2;
              const d = isOverride
                ? `M ${x1} ${y1} Q ${mx - 36} ${(y1 + y2) / 2} ${x2} ${y2}`
                : `M ${x2} ${y2} C ${mx} ${y2}, ${mx} ${y1}, ${x1} ${y1}`;
              return (
                <path
                  key={`${node.id}-${edge.kind}-${edge.targetId}`}
                  d={d}
                  fill="none"
                  stroke={isOverride ? "#78716c" : "rgba(231, 189, 100, 0.36)"}
                  strokeWidth={isOverride ? 1.5 : 1.2}
                  strokeDasharray={isOverride ? "4 4" : undefined}
                  markerEnd={isOverride ? "url(#rvm-arrow-ovr)" : "url(#rvm-arrow-dep)"}
                />
              );
            });
          })}

          {/* Nodes */}
          {visibleNodes.map((node) => {
            const pos = posMap[node.id];
            const evalNode = report.nodes[node.id];
            if (!pos || !evalNode) return null;
            const selected = node.id === selectedNodeId;
            const colors = nodePalette(evalNode.status, evalNode.provenancePassed, selected);
            const valueStr =
              node.id === "itt_v2_runway_days_gained" && evalNode.computedValue
                ? `+${evalNode.computedValue} days`
                : shortVal(evalNode.computedValue);

            return (
              <g
                key={node.id}
                transform={`translate(${pos.x}, ${pos.y})`}
                onClick={() => onSelectNode(node.id)}
                className="cursor-pointer focus:outline-none"
                role="button"
                tabIndex={0}
                aria-label={`${node.label} (${colors.label})`}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelectNode(node.id);
                  }
                }}
              >
                <rect
                  width={NODE_W}
                  height={NODE_H}
                  rx={8}
                  fill={colors.fill}
                  stroke={colors.stroke}
                  strokeWidth={selected ? 2.2 : 1.15}
                />
                <rect
                  x={8}
                  y={7}
                  width={colors.label.length * 6.0 + 10}
                  height={13}
                  rx={3}
                  fill={colors.badge}
                />
                <text
                  x={13}
                  y={16.5}
                  fontSize={8.2}
                  fontWeight={600}
                  fill={colors.badgeText}
                  fontFamily="'Geist Mono', monospace"
                >
                  {colors.label}
                </text>
                <text
                  x={NODE_W - 8}
                  y={16.5}
                  fontSize={8.2}
                  fill="rgba(245,244,247,0.48)"
                  textAnchor="end"
                  fontFamily="'Geist Mono', monospace"
                >
                  v{node.version} · {node.kind === "SCENARIO_INPUT" ? "INPUT" : node.kind}
                </text>
                <text
                  x={9}
                  y={35}
                  fontSize={10.2}
                  fontWeight={500}
                  fill="#f5f4f7"
                  fontFamily="'Geist Sans', sans-serif"
                >
                  {truncateLabel(node.label, 30)}
                </text>
                {valueStr && (
                  <text
                    x={9}
                    y={49}
                    fontSize={9.6}
                    fontWeight={600}
                    fill={colors.valueText}
                    fontFamily="'Geist Mono', monospace"
                  >
                    {valueStr}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-2 text-[10px] font-mono-tabular" style={{ color: "rgba(245,244,247,0.56)" }}>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-sm" style={{ backgroundColor: "#e7bd64" }} /> ACTIVE
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-sm" style={{ backgroundColor: "#78716c" }} /> SUPERSEDED
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-sm" style={{ backgroundColor: "#f59e0b" }} /> STALE
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-sm" style={{ backgroundColor: "#dc2626" }} /> REJECTED
        </span>
        <span className="ml-auto inline-flex items-center gap-1.5">
          <span className="w-4 border-t" style={{ borderColor: "rgba(231,189,100,0.55)" }} /> DEPENDS_ON
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-4 border-t border-dashed" style={{ borderColor: "#78716c" }} /> OVERRIDES
        </span>
      </div>
    </div>
  );
}
