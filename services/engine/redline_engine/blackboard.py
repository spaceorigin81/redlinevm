"""Pillar 4A — Stateful Blackboard Tombstoner + Native @iqidis/blackboard-mcp (v0.2.4) Mutator.

Solves persistent legal-agent memory: when an amendment arrives, tombstones ONLY
invalidated v1 observations (append-only `superseded`, preserving full history) and
cascades staleness down `supports_entries` links — keeping untouched clauses active/warm.
"""

from __future__ import annotations

import copy
import time
from datetime import datetime, timezone
from typing import Any, Literal, Optional

from pydantic import BaseModel, Field

from .schema import UnifiedRedlineDocument, normalize_canonical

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
        self.children: dict[str, set[str]] = {}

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
        self.children.setdefault(clause_id, set())
        for parent in deps:
            self.children.setdefault(parent, set()).add(clause_id)
        return entry

    def _descendants(self, start: str) -> set[str]:
        visited: set[str] = set()
        stack = list(self.children.get(start, ()))
        while stack:
            cur = stack.pop()
            if cur in visited:
                continue
            visited.add(cur)
            stack.extend(self.children.get(cur, ()))
        return visited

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

            for desc in self._descendants(cid):
                if desc in self.entries and desc not in tombstoned:
                    self.entries[desc].status = "STALE"
                    self.entries[desc].reason = f"Upstream '{cid}' tombstoned."
                    self.entries[desc].updated_at_utc = now
                    cascaded_stale.add(desc)

        warm = sorted(cid for cid, e in self.entries.items() if e.status == "WARM")
        return TombstoneReport(
            mutated_ids=list(mutated_clause_ids),
            tombstoned_ids=sorted(tombstoned),
            cascaded_stale_ids=sorted(cascaded_stale),
            warm_preserved_ids=warm,
        )

    def snapshot(self) -> dict[str, dict[str, Any]]:
        return {k: v.model_dump() for k, v in self.entries.items()}


# ---------------------------------------------------------------------------
# Native @iqidis/blackboard-mcp (v0.2.4) append-only amendment mutator
# ---------------------------------------------------------------------------

def _max_numeric_suffix(items: list[dict[str, Any]], prefix: str) -> int:
    hi = 0
    for item in items:
        raw_id = str(item.get("id", ""))
        if raw_id.startswith(prefix) and raw_id[len(prefix) :].isdigit():
            hi = max(hi, int(raw_id[len(prefix) :]))
    return hi


def _build_dependency_map(entries: list[dict[str, Any]]) -> dict[str, set[str]]:
    """Build upstream -> downstream map from @iqidis/blackboard-mcp `supports_entries` links.

    In v0.2.4 logic.js, `obs.supports_entries = [calcId]` expresses "obs supports calc"
    (so when `obs` is superseded, `calc` becomes stale). We also catch reverse patterns
    if a derived node (`calculation`/`analysis`/`strategy`) explicitly lists an `observation`.
    """
    by_id = {str(e.get("id", "")): e for e in entries}
    downstream: dict[str, set[str]] = {eid: set() for eid in by_id}
    derived_types = {"calculation", "analysis", "strategy"}
    for e in entries:
        eid = str(e.get("id", ""))
        e_type = str(e.get("type", "observation"))
        for target_id in e.get("supports_entries", []) or []:
            tid = str(target_id)
            if tid not in by_id:
                continue
            t_type = str(by_id[tid].get("type", "observation"))
            if e_type in derived_types and t_type == "observation":
                # Reverse edge: derived node declared dependency on observation
                downstream[tid].add(eid)
            else:
                # Canonical v0.2.4 direction: supporting node -> supported downstream node
                downstream[eid].add(tid)
    return downstream


def mutate_blackboard_from_redline(
    blackboard_json: dict[str, Any],
    doc: UnifiedRedlineDocument,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Mutate a valid @iqidis/blackboard-mcp (v0.2.4) state.json append-only from a redline.

    Never deletes history:
      - Marks invalidated active entries `status = "superseded"`
      - Appends SHA-256 byte-pinned v2 `observation` entries with `supersedes_entries: [old_id]`
      - Cascades staleness down `supports_entries` links to dependent entries (`status = "disputed"`,
        confidence decay `-0.25`, tag `"stale_cascade"`, preserving valid v0.2.4 status enum!)
      - Emits targeted `"open"` signals (`type = "contradiction_resolution"`) only for impacted branches
    """
    t0 = time.perf_counter()
    bb = copy.deepcopy(blackboard_json)
    entries: list[dict[str, Any]] = bb.setdefault("entries", [])
    signals: list[dict[str, Any]] = bb.setdefault("signals", [])
    documents: list[dict[str, Any]] = bb.setdefault("documents", [])

    next_e = _max_numeric_suffix(entries, "e")
    next_s = _max_numeric_suffix(signals, "s")
    new_iter = int(bb.get("iteration", 0)) + 1
    bb["iteration"] = new_iter

    # Collect normalized DELETED spans + meaningful tokens (len >= 5 or numeric figures)
    deleted_spans = [
        (s, normalize_canonical(s.text))
        for s in doc.spans
        if s.markup == "DELETED" and len(normalize_canonical(s.text)) >= 3
    ]
    inserted_preview = [
        (s, normalize_canonical(s.text))
        for s in doc.spans
        if s.markup == "INSERTED" and len(normalize_canonical(s.text)) >= 3
    ]

    def find_matching_deleted_span(entry: dict[str, Any]) -> Optional[tuple[Any, str]]:
        src = entry.get("source") or {}
        etype = str(entry.get("type", "observation"))
        # For derived nodes (calculation/analysis/strategy), match strictly on source.evidence
        # so they cascade as `disputed/stale_cascade` via supports_entries rather than double-superseding.
        if etype in ("calculation", "analysis", "strategy"):
            haystack = normalize_canonical(str(src.get("evidence", ""))).lower()
        else:
            haystack = normalize_canonical(
                " ".join(
                    [
                        str(src.get("evidence", "")),
                        str(entry.get("content", "")),
                        str(entry.get("label", "")),
                    ]
                )
            ).lower()
        if not haystack:
            return None
        for sp, norm_d in deleted_spans:
            d_low = norm_d.lower()
            # Direct substring match on substantive deleted span
            if len(d_low) >= 4 and d_low in haystack:
                return sp, norm_d
            # Reverse match: full evidence quote is contained inside a longer deleted paragraph
            ev = normalize_canonical(str(src.get("evidence", ""))).lower()
            if len(ev) >= 8 and ev in d_low:
                return sp, norm_d
        return None

    original_count = len(entries)
    superseded_ids: list[str] = []
    appended_v2_ids: list[str] = []
    emitted_signal_ids: list[str] = []

    # Step 1: Identify & supersede invalidated active entries (append-only)
    downstream_map = _build_dependency_map(entries)
    active_before = [e for e in entries if e.get("status") == "active"]

    for entry in active_before:
        match = find_matching_deleted_span(entry)
        if match is None:
            continue
        del_span, del_norm = match
        old_id = str(entry["id"])
        entry["status"] = "superseded"
        tags = list(entry.get("tags", []) or [])
        if "superseded_by_redlinevm" not in tags:
            tags.append("superseded_by_redlinevm")
        entry["tags"] = tags
        superseded_ids.append(old_id)

        # Find nearest INSERTED replacement text near raw_end (best-effort context)
        replacement_text = ""
        for ins_sp, ins_norm in inserted_preview:
            if abs(ins_sp.raw_start - del_span.raw_end) <= 180 or (
                del_span.page is not None and ins_sp.page == del_span.page and abs(ins_sp.raw_start - del_span.raw_start) <= 120
            ):
                replacement_text = ins_norm
                break

        next_e += 1
        new_id = f"e{next_e}"
        src_old = entry.get("source") or {}
        v2_entry: dict[str, Any] = {
            "id": new_id,
            "type": "observation",
            "label": f"[v2 Amended] {entry.get('label', old_id)}",
            "content": (
                f"RedlineVM invalidated v1 quote '{del_norm}' (sha256={del_span.span_sha256[:16]}). "
                + (f"Replacement inserted in amended view: '{replacement_text}'." if replacement_text else "Deleted without direct adjacent replacement.")
            ),
            "source": {
                "document": doc.doc_id,
                "section": str(src_old.get("section", "amended")),
                "evidence": replacement_text or f"DELETED: {del_norm}",
            },
            "confidence": 0.99,
            "status": "active",
            "tags": ["redlinevm_v2", f"doc_sha:{doc.doc_sha256[:12]}", f"span_sha:{del_span.span_sha256[:12]}"],
            "created_by": "redlinevm-mutator",
            "iteration": new_iter,
            "opens_questions": [],
            "supports_entries": [],
            "contradicts_entries": [],
            "supersedes_entries": [old_id],
            "addresses_signals": [],
        }
        entries.append(v2_entry)
        appended_v2_ids.append(new_id)

        next_s += 1
        sig_id = f"s{next_s}"
        signals.append(
            {
                "id": sig_id,
                "type": "contradiction_resolution",
                "content": f"Entry {old_id} ({entry.get('label', old_id)}) superseded by {doc.doc_id} (replaced by {new_id}). Review impacted downstream branches.",
                "origin_entry": new_id,
                "priority": "critical",
                "status": "open",
                "addressed_by": None,
                "iteration_created": new_iter,
            }
        )
        emitted_signal_ids.append(sig_id)

    # Step 2: Cascade staleness down supports_entries graph (BFS)
    cascaded_stale_ids: list[str] = []
    by_id = {str(e.get("id", "")): e for e in entries}
    superseded_set = set(superseded_ids)
    visited: set[str] = set(superseded_set)
    queue: list[tuple[str, str]] = []
    for sid in superseded_ids:
        for child in downstream_map.get(sid, ()):
            if child not in visited:
                queue.append((child, sid))

    while queue:
        cid, cause_id = queue.pop(0)
        if cid in visited:
            continue
        visited.add(cid)
        target = by_id.get(cid)
        if target is None or target.get("status") != "active":
            continue
        target["status"] = "disputed"
        target["confidence"] = round(max(0.0, float(target.get("confidence", 0.7)) - 0.25), 4)
        tags = list(target.get("tags", []) or [])
        if "stale_cascade" not in tags:
            tags.append("stale_cascade")
        target["tags"] = tags
        cascaded_stale_ids.append(cid)

        next_s += 1
        sig_id = f"s{next_s}"
        signals.append(
            {
                "id": sig_id,
                "type": "contradiction_resolution",
                "content": f"Downstream {target.get('type', 'entry')} {cid} ({target.get('label', cid)}) marked stale/disputed because upstream {cause_id} was superseded by {doc.doc_id}.",
                "origin_entry": cid,
                "priority": "high",
                "status": "open",
                "addressed_by": None,
                "iteration_created": new_iter,
            }
        )
        emitted_signal_ids.append(sig_id)

        for nxt in downstream_map.get(cid, ()):
            if nxt not in visited:
                queue.append((nxt, cid))

    # Step 3: Record incoming amendment document in bb.documents (preserve v0.2.4 Document schema)
    if not any(d.get("name") == doc.doc_id for d in documents):
        documents.append(
            {
                "id": f"doc_v2_{doc.doc_sha256[:8]}",
                "name": doc.doc_id,
                "text": doc.amended_text[:4000],
                "sections": ["amended_diff"],
                "sections_read": ["amended_diff"],
                "read_status": "fully_read",
            }
        )

    bb["updated_at"] = datetime.now(timezone.utc).isoformat()
    meta = dict(bb.get("metadata") or {})
    meta["last_redlinevm_mutation"] = {
        "doc_id": doc.doc_id,
        "doc_sha256": doc.doc_sha256,
        "iteration": new_iter,
        "superseded_ids": superseded_ids,
        "cascaded_stale_ids": cascaded_stale_ids,
        "appended_v2_ids": appended_v2_ids,
    }
    bb["metadata"] = meta

    # Metrics computed over the original v1 active entries
    preserved_warm_ids = sorted(
        str(e["id"])
        for e in active_before
        if str(e["id"]) not in superseded_set and str(e["id"]) not in set(cascaded_stale_ids)
    )
    denom = max(1, len(active_before))
    recompute_saved_pct = round((len(preserved_warm_ids) / denom) * 100.0, 2)
    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)

    metrics = {
        "entries_total": len(entries),
        "v1_active_before": len(active_before),
        "v1_entries_original": original_count,
        "superseded": len(superseded_ids),
        "superseded_ids": superseded_ids,
        "cascaded_stale": len(cascaded_stale_ids),
        "cascaded_stale_ids": cascaded_stale_ids,
        "appended_v2": len(appended_v2_ids),
        "emitted_signals": len(emitted_signal_ids),
        "preserved_warm": len(preserved_warm_ids),
        "preserved_warm_ids": preserved_warm_ids,
        "recompute_saved_pct": recompute_saved_pct,
        "elapsed_ms": elapsed_ms,
    }
    return bb, metrics
