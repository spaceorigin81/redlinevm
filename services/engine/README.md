# RedlineVM Python Neuro-Symbolic Engine (`services/engine/`)

Local-first Python engine extending `@redlinevm/core` across all 4 pillars:

- **Pillar 1 — Universal Redline Reconstruction**
  - [`redline_engine/pdf_vector.py`](redline_engine/pdf_vector.py): PyMuPDF `rawdict` + `get_drawings()` spatial interval-overlap engine recovering `DELETED` (mid-band strike) and `INSERTED` (dual underline / blue underline) straight from flattened PDF vector geometry.
    - Verified on real 89-page `export_pdfs/autodesk_redline.pdf` (no HTML): **`DELETED=143`, `INSERTED=317`** (compare HTML ground truth: `DELETED=148`, `INSERTED=353`).
  - [`redline_engine/docx_ooxml.py`](redline_engine/docx_ooxml.py): Native OOXML `.docx` Track Changes (`<w:del>`, `<w:ins>`, `<w:moveFrom>`, `<w:moveTo>`, `w:author`, `w:date`, `<w:strike/>`) with `word/comments.xml` anchored to exact character offsets.
  - [`redline_engine/pdf_scanned_cv.py`](redline_engine/pdf_scanned_cv.py): Morphological horizontal-line detector for scanned pages (optional `pip install opencv-python-headless numpy`).
- **Pillar 2 — Stealth Blast-Radius Engine**
  - [`redline_engine/symbol_graph.py`](redline_engine/symbol_graph.py): Definition symbol table (`"Term" means ...`) + section cross-reference NetworkX call graph tracing unmarked 1-hop and 2-hop downstream ripples.
  - [`redline_engine/nli_shift.py`](redline_engine/nli_shift.py): Deterministic legal-shift classifier (`OBLIGATION_TIGHTENED`, `OBLIGATION_LOOSENED`, `MUTUALLY_EXCLUSIVE`, `COSMETIC_NOISE`) + Stealth Risk Score, plus optional `backend="deberta"` adapter (requires `torch` + `transformers` + weights).
- **Pillar 3 — Z3 Neuro-Symbolic Formal Prover**
  - [`redline_engine/contract_ir.py`](redline_engine/contract_ir.py): Typed Contract IR + SpanGate verifier + `NON_FORMALIZABLE` boundary tagger.
  - [`redline_engine/z3_prover.py`](redline_engine/z3_prover.py): Real `z3-solver` contradiction finder, SAT/UNSAT with minimal `unsat_core()`, and `z3.Optimize()` MaxSMT counterfactual repairs. Proves ITT `§2.01(d)` + Schedule 2.01 BNP Paribas all-or-nothing rule (`$100M` partial extension = `UNSAT`, nearest valid = `$0` or `$220M`).
- **Pillar 4 — Stateful Blackboard Tombstoner, FastAPI & MCP**
  - [`redline_engine/blackboard.py`](redline_engine/blackboard.py): Surgical tombstoning & cascading `STALE` propagation keeping untouched clauses `WARM`.
  - [`redline_engine/mcp_server.py`](redline_engine/mcp_server.py): 5 MCP tools (`reconstruct_redline`, `trace_stealth_blast_radius`, `prove_scenario_z3`, `find_contract_contradictions`, `tombstone_blackboard`); boots FastMCP when `mcp` is installed.
  - [`redline_engine/api.py`](redline_engine/api.py): FastAPI server (`/health`, `/reconstruct`, `/blast-radius`, `/prove`, `/contradictions`, `/tombstone`).

## Run & Test

```powershell
cd D:\redlinevm\services\engine
.venv\Scripts\python.exe -m pytest -v
.venv\Scripts\python.exe -m uvicorn redline_engine.api:app --reload
```

## Verified `@iqidis/blackboard-mcp` (`v0.2.4`) Schema Mapping

Inspected directly from published tarball `@iqidis/blackboard-mcp@0.2.4` (`dist/types.d.ts`, `dist/store.js`, `dist/logic.js`):

- **Store layout:** `.blackboard/<bbId>/state.json` (atomic `.tmp` → `state.json` write).
- **ID format:** Sequential `e1, e2, ...` for entries and `s1, s2, ...` for signals.
- **Root `Blackboard`:** `{ id, task, iteration, entries[], signals[], documents[], metadata, created_at, updated_at }`.
- **`Entry`:** `{ id, type, label, content, source: { document, section, evidence } | null, confidence (0..1), status, tags[], created_by, iteration, opens_questions[], supports_entries[], contradicts_entries[], supersedes_entries[], addresses_signals[] }`.
  - Valid `type`: `"observation" | "analysis" | "calculation" | "strategy" | "gap"`.
  - Valid `status`: `"active" | "disputed" | "superseded" | "retracted"`.
  - Append-only staleness propagation: `mutate_blackboard_from_redline()` never deletes history. Invalidated v1 entries are marked `"superseded"`, SHA-256 byte-pinned v2 observations are appended with `supersedes_entries: [oldId]`, dependent `calculation`/`analysis`/`strategy` entries linked via `supports_entries` are marked `"disputed"` with confidence decay (`-0.25`) + `"stale_cascade"` tag (preserving strict `@iqidis/blackboard-mcp` status enum validity!), and targeted `"open"` signals (`type: "contradiction_resolution"`, `priority: "high" | "critical"`) are emitted only for impacted branches.
- **`Signal`:** `{ id, type, content, origin_entry, priority, status, addressed_by, iteration_created }`.
  - Valid `type`: `"question" | "convergence_gap" | "contradiction_resolution" | "source_gap"`.
  - Valid `priority`: `"low" | "medium" | "high" | "critical"`.
  - Valid `status`: `"open" | "addressed" | "expired"`.
- **`Document`:** `{ id, name, text, sections[], sections_read[], read_status: "unread" | "partially_read" | "fully_read" }`.
