import { evaluateFormula } from "./decimal-vm.js";
import { verifySpan } from "./span-gate.js";
import type {
  CompiledNode,
  EvaluatedNode,
  GraphAuditReport,
  ParsedRedlineDocument,
  SpanGateOptions,
} from "./types.js";

export interface EvaluateGraphParams {
  dealId: string;
  nodes: CompiledNode[];
  docs: Record<string, ParsedRedlineDocument>;
  activeVersion: 1 | 2;
  scenarioOverrides?: Record<string, string>;
  spanGateOptions?: SpanGateOptions;
}

function detectCycle(nodeMap: Map<string, CompiledNode>): string[] | null {
  // 0 = unvisited, 1 = visiting, 2 = done
  const color = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];

  function dfs(nodeId: string): string[] | null {
    color.set(nodeId, 1);
    stack.push(nodeId);
    const node = nodeMap.get(nodeId);
    if (node) {
      for (const edge of node.edges) {
        if (!nodeMap.has(edge.targetId)) continue;
        const targetColor = color.get(edge.targetId) ?? 0;
        if (targetColor === 1) {
          const cycleStart = stack.indexOf(edge.targetId);
          return [...stack.slice(cycleStart), edge.targetId];
        }
        if (targetColor === 0) {
          const found = dfs(edge.targetId);
          if (found) return found;
        }
      }
    }
    stack.pop();
    color.set(nodeId, 2);
    return null;
  }

  for (const id of nodeMap.keys()) {
    if ((color.get(id) ?? 0) === 0) {
      const cycle = dfs(id);
      if (cycle) return cycle;
    }
  }
  return null;
}

function topoSortDependencies(nodeMap: Map<string, CompiledNode>): string[] {
  const visited = new Set<string>();
  const order: string[] = [];

  function visit(nodeId: string): void {
    if (visited.has(nodeId)) return;
    visited.add(nodeId);
    const node = nodeMap.get(nodeId);
    if (node) {
      for (const edge of node.edges) {
        if (edge.kind === "DEPENDS_ON" && nodeMap.has(edge.targetId)) {
          visit(edge.targetId);
        }
      }
    }
    order.push(nodeId);
  }

  for (const id of nodeMap.keys()) {
    visit(id);
  }
  return order;
}

/**
 * Evaluates a compiled amendment dependency graph for the requested contract version:
 * 1. Filters nodes with version <= activeVersion.
 * 2. Rejects any cycle across DEPENDS_ON and OVERRIDES via 3-color DFS.
 * 3. Runs SpanGate provenance verification on every node with a span.
 * 4. Marks targets of provenance-passing OVERRIDES edges as SUPERSEDED.
 * 5. Evaluates remaining nodes in topological order with stale-premise propagation.
 */
export function evaluateAmendmentGraph(params: EvaluateGraphParams): GraphAuditReport {
  const {
    dealId,
    nodes,
    docs,
    activeVersion,
    scenarioOverrides = {},
    spanGateOptions = {},
  } = params;

  const activeNodes = nodes.filter((n) => n.version <= activeVersion);
  const nodeMap = new Map<string, CompiledNode>();
  for (const node of activeNodes) {
    if (nodeMap.has(node.id)) {
      throw new Error(`Duplicate node ID "${node.id}" in deal "${dealId}".`);
    }
    nodeMap.set(node.id, node);
  }

  const evaluated: Record<string, EvaluatedNode> = {};
  const failedProvenanceIds: string[] = [];
  const supersededIds: string[] = [];
  const staleIds: string[] = [];

  // Cycle check across DEPENDS_ON and OVERRIDES
  const cycle = detectCycle(nodeMap);
  if (cycle) {
    for (const node of activeNodes) {
      evaluated[node.id] = {
        id: node.id,
        status: "STALE",
        provenancePassed: false,
        rejectionReason: `Cycle detected: ${cycle.join(" -> ")}`,
      };
      staleIds.push(node.id);
    }
    return {
      dealId,
      activeVersion,
      cycleError: cycle,
      nodes: evaluated,
      failedProvenanceIds,
      supersededIds,
      staleIds,
    };
  }

  // Pass 1: Provenance verification via SpanGate
  const provenanceOk = new Map<string, boolean>();
  for (const node of activeNodes) {
    if (!node.span) {
      provenanceOk.set(node.id, true);
      continue;
    }
    const result = verifySpan(node.span, docs, spanGateOptions);
    if (result.passed) {
      provenanceOk.set(node.id, true);
    } else {
      provenanceOk.set(node.id, false);
      failedProvenanceIds.push(node.id);
      staleIds.push(node.id);
      evaluated[node.id] = {
        id: node.id,
        status: "STALE",
        provenancePassed: false,
        rejectionReason: result.reason ?? "Provenance check failed.",
      };
    }
  }

  // Pass 2: OVERRIDES resolution (only provenance-passing nodes can supersede targets)
  const overriddenBy = new Map<string, string>();
  for (const node of activeNodes) {
    if (!provenanceOk.get(node.id)) continue;
    for (const edge of node.edges) {
      if (edge.kind === "OVERRIDES" && nodeMap.has(edge.targetId)) {
        overriddenBy.set(edge.targetId, node.id);
      }
    }
  }

  for (const [targetId, overridingId] of overriddenBy.entries()) {
    // Preserve provenance failure if the target itself failed SpanGate; otherwise mark SUPERSEDED.
    const existing = evaluated[targetId];
    if (existing && !existing.provenancePassed) {
      continue;
    }
    evaluated[targetId] = {
      id: targetId,
      status: "SUPERSEDED",
      provenancePassed: true,
      rejectionReason: `Superseded by "${overridingId}".`,
    };
    supersededIds.push(targetId);
  }

  // Pass 3: Topological evaluation + stale-premise propagation
  const order = topoSortDependencies(nodeMap);
  for (const nodeId of order) {
    if (evaluated[nodeId]) {
      continue; // Already failed provenance or superseded
    }
    const node = nodeMap.get(nodeId)!;
    const deps = node.edges.filter((e) => e.kind === "DEPENDS_ON");

    const staleReasons: string[] = [];
    const env: Record<string, string> = {};
    for (const dep of deps) {
      const parent = evaluated[dep.targetId];
      if (!parent) {
        staleReasons.push(`missing dependency "${dep.targetId}"`);
      } else if (parent.status !== "ACTIVE") {
        staleReasons.push(`upstream "${dep.targetId}" is ${parent.status}`);
      } else if (parent.computedValue !== undefined) {
        env[dep.targetId] = parent.computedValue;
      }
    }

    if (staleReasons.length > 0) {
      evaluated[nodeId] = {
        id: nodeId,
        status: "STALE",
        provenancePassed: true,
        rejectionReason: `Stale premise: ${staleReasons.join("; ")}.`,
      };
      staleIds.push(nodeId);
      continue;
    }

    if (node.kind === "SCENARIO_INPUT") {
      const hasOverride = Object.prototype.hasOwnProperty.call(
        scenarioOverrides,
        node.id,
      );
      const val = hasOverride
        ? scenarioOverrides[node.id]
        : (node.scenario?.defaultValue ?? node.literalValue);
      if (val === undefined) {
        evaluated[nodeId] = {
          id: nodeId,
          status: "STALE",
          provenancePassed: true,
          rejectionReason: `Missing value for SCENARIO_INPUT "${nodeId}".`,
        };
        staleIds.push(nodeId);
        continue;
      }
      evaluated[nodeId] = {
        id: nodeId,
        status: "ACTIVE",
        computedValue: val,
        provenancePassed: true,
      };
      continue;
    }

    if (node.formula !== undefined) {
      try {
        const computed = evaluateFormula(node.formula, env);
        evaluated[nodeId] = {
          id: nodeId,
          status: "ACTIVE",
          computedValue: computed,
          provenancePassed: true,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        evaluated[nodeId] = {
          id: nodeId,
          status: "STALE",
          provenancePassed: true,
          rejectionReason: `Formula error in "${nodeId}": ${message}`,
        };
        staleIds.push(nodeId);
      }
      continue;
    }

    const out: EvaluatedNode = {
      id: nodeId,
      status: "ACTIVE",
      provenancePassed: true,
    };
    if (node.literalValue !== undefined) {
      out.computedValue = node.literalValue;
    }
    evaluated[nodeId] = out;
  }

  return {
    dealId,
    activeVersion,
    nodes: evaluated,
    failedProvenanceIds,
    supersededIds,
    staleIds,
  };
}
