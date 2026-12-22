"""Pillar 5A — Stateful Blackboard Tombstoner.

Solves persistent legal-agent memory: when an amendment arrives, tombstones ONLY
invalidated v1 observations and cascades STALE flags down the dependency graph —
keeping untouched clauses warm in memory instead of forcing a full re-read.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Literal, Optional

import networkx as nx
from pydantic import BaseModel, Field

ObservationStatus = Literal["WARM", "TOMBSTONED", "STALE"]


class BlackboardEntry(BaseModel):
    clause_id: str
    version: int
    value: Any
    status: ObservationStatus = "WARM"
    depends_on: list[str] = Field(default_factory=list)
    updated_at_utc: str = Field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    reason: Optional[str] = None


class TombstoneReport(BaseModel):
    mutated_ids: list[str]
    tombstoned_ids: list[str]
    cascaded_stale_ids: list[str]
    warm_preserved_ids: list[str]


class StatefulBlackboard:
    """Dependency-aware memory store supporting surgical tombstoning on amendment arrival."""

    def __init__(self) -> None:
        self.entries: dict[str, BlackboardEntry] = {}
        self.dep_graph: nx.DiGraph = nx.DiGraph()

    def put(
        self,
        clause_id: str,
        *,
        version: int,
        value: Any,
        depends_on: list[str] | None = None,
    ) -> BlackboardEntry:
        deps = list(depends_on or [])
        entry = BlackboardEntry(
            clause_id=clause_id,
            version=version,
            value=value,
            status="WARM",
            depends_on=deps,
        )
        self.entries[clause_id] = entry
        self.dep_graph.add_node(clause_id)
        for parent in deps:
            self.dep_graph.add_node(parent)
            # Edge points parent -> child so descendants(parent) yields all dependent clauses
            self.dep_graph.add_edge(parent, clause_id)
        return entry

    def apply_amendment(
        self,
        mutated_clause_ids: list[str],
        *,
        reason: str = "Overridden by amendment",
    ) -> TombstoneReport:
        tombstoned: set[str] = set()
        cascaded_stale: set[str] = set()
        now = datetime.now(timezone.utc).isoformat()

        for cid in mutated_clause_ids:
            if cid in self.entries:
                self.entries[cid].status = "TOMBSTONED"
                self.entries[cid].reason = reason
                self.entries[cid].updated_at_utc = now
                tombstoned.add(cid)

            if self.dep_graph.has_node(cid):
                for desc in nx.descendants(self.dep_graph, cid):
                    if desc in self.entries and desc not in tombstoned:
                        self.entries[desc].status = "STALE"
                        self.entries[desc].reason = f"Upstream '{cid}' tombstoned."
                        self.entries[desc].updated_at_utc = now
                        cascaded_stale.add(desc)

        warm = sorted(
            cid for cid, e in self.entries.items() if e.status == "WARM"
        )
        return TombstoneReport(
            mutated_ids=list(mutated_clause_ids),
            tombstoned_ids=sorted(tombstoned),
            cascaded_stale_ids=sorted(cascaded_stale),
            warm_preserved_ids=warm,
        )

    def snapshot(self) -> dict[str, dict[str, Any]]:
        return {k: v.model_dump() for k, v in self.entries.items()}
