"""Local & cloud FastAPI server exposing Pillars 1, 2, 3, and 5 (slim, zero-torch)."""

from __future__ import annotations

import os
from typing import Any, Optional

from fastapi import FastAPI, File, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from .blackboard import StatefulBlackboard
from .contract_ir import ContractIR
from .docx_ooxml import parse_docx_bytes
from .nli_shift import classify_legal_shift
from .pdf_scanned_cv import is_opencv_available
from .pdf_vector import parse_pdf_vector_bytes
from .symbol_graph import build_symbol_graph
from .z3_prover import build_itt_amendment1_ir, find_contract_contradictions, prove_scenario

app = FastAPI(title="RedlineVM Neuro-Symbolic Engine", version="0.2.0")

_extra_origins = [
    o.strip() for o in os.getenv("ALLOWED_ORIGINS", "").split(",") if o.strip()
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://localhost:4173",
        "http://127.0.0.1:5173",
        "http://127.0.0.1:4173",
        *_extra_origins,
    ],
    allow_origin_regex=r"^https://([a-z0-9-]+\.)?(pages\.dev|workers\.dev)$",
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
)

_blackboard = StatefulBlackboard()


def _mcp_available() -> bool:
    try:
        import mcp  # noqa: F401

        return True
    except ImportError:
        return False


def _deberta_available() -> bool:
    try:
        import torch  # noqa: F401
        import transformers  # noqa: F401

        return True
    except ImportError:
        return False


class BlastRadiusRequest(BaseModel):
    text: str
    edited_term: str
    base_clause: str = ""
    amended_clause: str = ""
    max_hops: int = 2


class ProveRequest(BaseModel):
    ir: Optional[ContractIR] = None
    scenario: dict[str, Any] = Field(default_factory=dict)
    compute_counterfactuals: bool = True


class TombstoneRequest(BaseModel):
    register_entries: list[dict[str, Any]] = Field(default_factory=list)
    mutated_ids: list[str] = Field(default_factory=list)


@app.get("/health")
def health() -> dict[str, Any]:
    return {
        "status": "ok",
        "version": "0.2.0",
        "capabilities": {
            "pdf_vector": True,
            "docx_ooxml": True,
            "z3_solver": True,
            "blackboard": True,
            "nli_backend": "deberta_optional" if _deberta_available() else "deterministic",
            "scanned_cv": is_opencv_available(),
            "mcp": _mcp_available(),
        },
    }


@app.post("/reconstruct")
async def reconstruct(
    file: UploadFile = File(...),
    max_pages: Optional[int] = Query(default=None, ge=1),
) -> dict[str, Any]:
    raw = await file.read()
    name = (file.filename or "upload").lower()
    if name.endswith(".pdf"):
        doc = parse_pdf_vector_bytes(raw, doc_id=file.filename or "upload.pdf", max_pages=max_pages)
    elif name.endswith(".docx"):
        doc = parse_docx_bytes(raw, doc_id=file.filename or "upload.docx")
    else:
        raise HTTPException(
            status_code=400,
            detail="Unsupported format for Python engine. Upload .pdf or .docx (use browser @redlinevm/core for .htm).",
        )
    return {
        "doc_id": doc.doc_id,
        "source_format": doc.source_format,
        "doc_sha256": doc.doc_sha256,
        "byte_length": doc.byte_length,
        "page_count": doc.page_count,
        "stats": doc.stats(),
        "warnings": doc.warnings,
        "base_text": doc.base_text[:6000],
        "amended_text": doc.amended_text[:6000],
        "sample_deleted": [s.text for s in doc.spans if s.markup == "DELETED" and s.text.strip()][:8],
        "sample_inserted": [s.text for s in doc.spans if s.markup == "INSERTED" and s.text.strip()][:8],
        "comments": [c.model_dump() for c in doc.comments],
    }


@app.post("/blast-radius")
def blast_radius(req: BlastRadiusRequest) -> dict[str, Any]:
    sg = build_symbol_graph(req.text)
    report = sg.trace_blast_radius(req.edited_term, max_hops=req.max_hops)
    shift = None
    if req.base_clause or req.amended_clause:
        fanout = len(report.direct_hits_1hop) + len(report.indirect_hits_2hop)
        shift = classify_legal_shift(
            req.base_clause, req.amended_clause, downstream_fanout=fanout
        ).model_dump()
    return {"blast_radius": report.model_dump(), "shift": shift}


@app.post("/prove")
def prove(req: ProveRequest) -> dict[str, Any]:
    ir = req.ir or build_itt_amendment1_ir()
    return prove_scenario(
        ir, scenario=req.scenario or None, compute_counterfactuals=req.compute_counterfactuals
    ).model_dump()


@app.post("/contradictions")
def contradictions(ir: Optional[ContractIR] = None) -> dict[str, Any]:
    target = ir or build_itt_amendment1_ir()
    return find_contract_contradictions(target).model_dump()


@app.post("/tombstone")
@app.post("/blackboard/tombstone")
def tombstone(req: TombstoneRequest) -> dict[str, Any]:
    for item in req.register_entries:
        _blackboard.put(
            item["clause_id"],
            version=int(item.get("version", 1)),
            value=item.get("value"),
            depends_on=list(item.get("depends_on", [])),
        )
    report = _blackboard.apply_amendment(req.mutated_ids) if req.mutated_ids else None
    return {
        "report": report.model_dump() if report else None,
        "snapshot": _blackboard.snapshot(),
    }
