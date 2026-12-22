"""Pillar 2A — Contract Symbol Table & Multi-Hop Silent Blast-Radius Graph.

Parses defined terms (`"Term" means ...`) and section cross-references (`Section 5.03(b)`),
builds a NetworkX dependency graph across the entire document, and traces every unmarked
1-hop and 2-hop downstream clause silently mutated when a definition or section changes.
"""

from __future__ import annotations

import re
from typing import Optional

import networkx as nx
from pydantic import BaseModel, Field

from .schema import normalize_canonical

_DEF_RE = re.compile(
    r'["\u201c]([A-Z][A-Za-z0-9 /\-]{1,64}?)["\u201d]\s+(?:means|shall\s+mean|has\s+the\s+meaning)\b',
)
_SECTION_REF_RE = re.compile(
    r"\b(?:Sections?|§{1,2})\s*(\d{1,2}\.\d{2}(?:\([a-z0-9]+\))*)",
    re.IGNORECASE,
)
_SECTION_HEADER_RE = re.compile(
    r"(?:^|\n)\s*(?:SECTION|Section)\s+(\d{1,2}\.\d{2})\b\.?\s*([^\n]{0,80})",
)


class SymbolNode(BaseModel):
    id: str
    kind: str  # "TERM" | "SECTION"
    label: str
    char_start: int
    char_end: int
    snippet: str


class BlastRadiusHit(BaseModel):
    target_id: str
    target_kind: str
    target_label: str
    hop: int
    path: list[str]
    snippet: str
    char_start: int
    char_end: int


class BlastRadiusReport(BaseModel):
    seed_symbols: list[str]
    total_nodes: int
    total_edges: int
    direct_hits_1hop: list[BlastRadiusHit] = Field(default_factory=list)
    indirect_hits_2hop: list[BlastRadiusHit] = Field(default_factory=list)


class ContractSymbolGraph:
    """IDE-style 'Find All References' dependency graph for any legal contract."""

    def __init__(self) -> None:
        self.graph: nx.DiGraph = nx.DiGraph()
        self.definitions: dict[str, SymbolNode] = {}
        self.occurrences: dict[str, list[tuple[int, int, str]]] = {}

    def build_from_text(self, text: str) -> "ContractSymbolGraph":
        self.graph.clear()
        self.definitions.clear()
        self.occurrences.clear()

        # 1. Extract Section anchors
        section_spans: list[tuple[int, int, str]] = []
        sec_matches = list(_SECTION_HEADER_RE.finditer(text))
        for i, m in enumerate(sec_matches):
            sec_num = m.group(1)
            sec_title = m.group(2).strip(" .:-")
            start = m.start()
            end = sec_matches[i + 1].start() if i + 1 < len(sec_matches) else len(text)
            sid = f"SEC:{sec_num}"
            if sid not in self.graph:
                sn = SymbolNode(
                    id=sid,
                    kind="SECTION",
                    label=f"Section {sec_num}" + (f" ({sec_title[:45]})" if sec_title else ""),
                    char_start=start,
                    char_end=min(end, start + 240),
                    snippet=normalize_canonical(text[start : min(end, start + 240)]),
                )
                self.definitions[sid] = sn
                self.graph.add_node(sid, **sn.model_dump())
            section_spans.append((start, end, sid))

        def enclosing_section(pos: int) -> str:
            for s, e, sid in section_spans:
                if s <= pos < e:
                    return sid
            return "SEC:BODY"

        # 2. Extract defined terms ("Term" means ...)
        term_names: list[str] = []
        for m in _DEF_RE.finditer(text):
            term = m.group(1).strip()
            if len(term) < 3 or term.lower() in {"the", "this", "each", "such"}:
                continue
            tid = f"TERM:{term}"
            if tid in self.definitions:
                continue
            end_ctx = min(len(text), m.end() + 220)
            sn = SymbolNode(
                id=tid,
                kind="TERM",
                label=term,
                char_start=m.start(),
                char_end=end_ctx,
                snippet=normalize_canonical(text[m.start() : end_ctx]),
            )
            self.definitions[tid] = sn
            self.graph.add_node(tid, **sn.model_dump())
            term_names.append(term)

            # Term definition resides inside enclosing section
            host_sec = enclosing_section(m.start())
            if host_sec != "SEC:BODY" and self.graph.has_node(host_sec):
                self.graph.add_edge(tid, host_sec, kind="DEFINED_IN")

        # 3. Trace term references (edge: referenced_term -> referencing_symbol_or_section)
        # Sort longest first so "Significant Subsidiary" matches cleanly alongside "Immaterial Subsidiary".
        term_names.sort(key=len, reverse=True)
        for term in term_names:
            tid = f"TERM:{term}"
            def_node = self.definitions[tid]
            pat = re.compile(rf"\b{re.escape(term)}\b")
            refs: list[tuple[int, int, str]] = []
            for rm in pat.finditer(text):
                # Skip the definition header itself
                if abs(rm.start() - def_node.char_start) <= len(term) + 3:
                    continue
                ctx_start = max(0, rm.start() - 70)
                ctx_end = min(len(text), rm.end() + 110)
                snippet = normalize_canonical(text[ctx_start:ctx_end])
                refs.append((rm.start(), rm.end(), snippet))
                host_sec = enclosing_section(rm.start())
                ref_id = f"REF:{term}@{rm.start()}"
                if host_sec != "SEC:BODY" and self.graph.has_node(host_sec):
                    # Edge points from mutated term -> downstream section that silently uses it
                    if host_sec != f"SEC:1.01":
                        self.graph.add_edge(tid, host_sec, kind="USED_IN", snippet=snippet, char_start=rm.start(), char_end=rm.end())
                else:
                    # Fallback occurrence node so documents without "Section X.XX" headers still trace 1-hop ripples!
                    if len(refs) <= 12:
                        self.graph.add_node(
                            ref_id,
                            id=ref_id,
                            kind="TERM_REF",
                            label=f"Use of {term} (@{rm.start()})",
                            char_start=ctx_start,
                            char_end=ctx_end,
                            snippet=snippet,
                        )
                        self.graph.add_edge(tid, ref_id, kind="USED_IN")
            self.occurrences[tid] = refs

        # 4. Trace cross-section references (edge: target_section -> referencing_section)
        for cm in _SECTION_REF_RE.finditer(text):
            ref_num = cm.group(1).split("(")[0]
            target_sid = f"SEC:{ref_num}"
            host_sid = enclosing_section(cm.start())
            if host_sid != target_sid and self.graph.has_node(target_sid) and self.graph.has_node(host_sid):
                self.graph.add_edge(target_sid, host_sid, kind="CROSS_REF")

        return self

    def trace_blast_radius(
        self,
        edited_term_or_section: str,
        *,
        max_hops: int = 2,
        max_hits_per_hop: int = 25,
    ) -> BlastRadiusReport:
        """Trace 1-hop and 2-hop unmarked downstream clauses affected by an edit."""
        # Resolve friendly input ("Immaterial Subsidiary" -> "TERM:Immaterial Subsidiary", "5.03" -> "SEC:5.03")
        seeds: list[str] = []
        if self.graph.has_node(edited_term_or_section):
            seeds.append(edited_term_or_section)
        elif self.graph.has_node(f"TERM:{edited_term_or_section}"):
            seeds.append(f"TERM:{edited_term_or_section}")
        elif self.graph.has_node(f"SEC:{edited_term_or_section}"):
            seeds.append(f"SEC:{edited_term_or_section}")
        else:
            q_low = edited_term_or_section.lower()
            for nid in self.graph.nodes:
                if q_low in str(self.graph.nodes[nid].get("label", "")).lower():
                    seeds.append(nid)
                    if len(seeds) >= 3:
                        break

        hop1: list[BlastRadiusHit] = []
        hop2: list[BlastRadiusHit] = []
        seen = set(seeds)

        # BFS up to max_hops
        frontier: list[tuple[str, list[str]]] = [(s, [s]) for s in seeds]
        for hop in range(1, max_hops + 1):
            next_frontier: list[tuple[str, list[str]]] = []
            for node, path in frontier:
                for nbr in self.graph.successors(node):
                    if nbr in seen:
                        continue
                    seen.add(nbr)
                    ndata = self.graph.nodes[nbr]
                    edata = self.graph.edges[node, nbr]
                    hit = BlastRadiusHit(
                        target_id=nbr,
                        target_kind=str(ndata.get("kind", "NODE")),
                        target_label=str(ndata.get("label", nbr)),
                        hop=hop,
                        path=[*path, nbr],
                        snippet=str(edata.get("snippet") or ndata.get("snippet", ""))[:260],
                        char_start=int(edata.get("char_start", ndata.get("char_start", 0))),
                        char_end=int(edata.get("char_end", ndata.get("char_end", 0))),
                    )
                    if hop == 1 and len(hop1) < max_hits_per_hop:
                        hop1.append(hit)
                    elif hop == 2 and len(hop2) < max_hits_per_hop:
                        hop2.append(hit)
                    next_frontier.append((nbr, [*path, nbr]))
            frontier = next_frontier

        return BlastRadiusReport(
            seed_symbols=seeds,
            total_nodes=self.graph.number_of_nodes(),
            total_edges=self.graph.number_of_edges(),
            direct_hits_1hop=hop1,
            indirect_hits_2hop=hop2,
        )


def build_symbol_graph(text: str) -> ContractSymbolGraph:
    return ContractSymbolGraph().build_from_text(text)
