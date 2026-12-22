"""Local & cloud FastAPI server exposing RedlineVM v1.0 Pillars 1–4 (slim, lazy-imported)."""

from __future__ import annotations

import importlib.util
import json
from typing import Any, Optional

from fastapi import FastAPI, File, Form, HTTPException, Query, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

app = FastAPI(title="RedlineVM Neuro-Symbolic Engine", version="1.0.0")

# Open CORS for static browser frontends (allow_credentials=False -> safe wildcard).
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _has_mod(name: str) -> bool:
    return importlib.util.find_spec(name) is not None


class BlastRadiusRequest(BaseModel):
    text: str
    edited_term: str
    base_clause: str = ""
    amended_clause: str = ""
    max_hops: int = 2


class ProveRequest(BaseModel):
    ir: Optional[dict[str, Any]] = None
    scenario: dict[str, Any] = Field(default_factory=dict)
    compute_counterfactuals: bool = True


class DynamicProveRequest(BaseModel):
    ir: Optional[dict[str, Any]] = None
    constraints: Optional[list[dict[str, Any]]] = None
    proposed_values: dict[str, Any] = Field(default_factory=dict)
    text: Optional[str] = None
    base_text: Optional[str] = None


class TombstoneRequest(BaseModel):
    register_entries: list[dict[str, Any]] = Field(default_factory=list)
    mutated_ids: list[str] = Field(default_factory=list)


class BlackboardMutateJsonRequest(BaseModel):
    blackboard: dict[str, Any]
    doc_id: str = "incoming_amendment"
    deleted_texts: list[str] = Field(default_factory=list)
    inserted_texts: list[str] = Field(default_factory=list)


@app.get("/health")
def health() -> dict[str, Any]:
    """Ultra-fast health check using find_spec (never imports PyMuPDF/Z3/NetworkX on boot)."""
    has_deberta = _has_mod("torch") and _has_mod("transformers")
    return {
        "status": "ok",
        "version": "1.0.0",
        "capabilities": {
            "pdf_vector": _has_mod("pymupdf"),
            "docx_ooxml": _has_mod("lxml"),
            "docx_annotator": _has_mod("lxml"),
            "diff_comparator": True,
            "auto_covenants": True,
            "z3_solver": _has_mod("z3"),
            "blackboard": True,
            "blackboard_mcp_schema": "0.2.4",
            "nli_backend": "deberta_optional" if has_deberta else "deterministic",
            "scanned_cv": _has_mod("cv2") and _has_mod("numpy"),
            "mcp": _has_mod("mcp"),
        },
    }


@app.post("/reconstruct")
async def reconstruct(
    file: UploadFile = File(...),
    max_pages: Optional[int] = Query(default=None, ge=1),
) -> dict[str, Any]:
    from .docx_ooxml import parse_docx_bytes
    from .pdf_vector import parse_pdf_vector_bytes
    from .z3_prover import audit_document_z3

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
    z3_audit = audit_document_z3(doc)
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
        "sample_deleted": [s.text for s in doc.spans if s.markup == "DELETED" and s.text.strip()][:10],
        "sample_inserted": [s.text for s in doc.spans if s.markup == "INSERTED" and s.text.strip()][:10],
        "comments": [c.model_dump() for c in doc.comments],
        "z3_audit": z3_audit,
    }


@app.post("/compare")
async def compare(
    v1: UploadFile = File(...),
    v2: UploadFile = File(...),
) -> dict[str, Any]:
    from .diff_comparator import compare_documents
    from .z3_prover import audit_document_z3

    b1 = await v1.read()
    b2 = await v2.read()
    doc, meta = compare_documents(b1, v1.filename or "v1", b2, v2.filename or "v2")
    z3_audit = audit_document_z3(doc)
    return {
        "doc_id": doc.doc_id,
        "source_format": "silent_edit_2doc_diff",
        "doc_sha256": doc.doc_sha256,
        "byte_length": doc.byte_length,
        "page_count": doc.page_count,
        "stats": doc.stats(),
        "warnings": doc.warnings,
        "meta": meta,
        "base_text": doc.base_text[:6000],
        "amended_text": doc.amended_text[:6000],
        "sample_deleted": [s.text.strip() for s in doc.spans if s.markup == "DELETED" and s.text.strip()][:10],
        "sample_inserted": [s.text.strip() for s in doc.spans if s.markup == "INSERTED" and s.text.strip()][:10],
        "comments": [],
        "z3_audit": z3_audit,
    }


@app.post("/blast-radius")
def blast_radius(req: BlastRadiusRequest) -> dict[str, Any]:
    from .nli_shift import classify_legal_shift
    from .symbol_graph import build_symbol_graph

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
    from .contract_ir import ContractIR
    from .z3_prover import build_itt_amendment1_ir, prove_scenario

    ir = ContractIR(**req.ir) if req.ir else build_itt_amendment1_ir()
    return prove_scenario(
        ir, scenario=req.scenario or None, compute_counterfactuals=req.compute_counterfactuals
    ).model_dump()


@app.post("/prove/dynamic")
def prove_dynamic(req: DynamicProveRequest) -> dict[str, Any]:
    from .schema import build_unified_document
    from .z3_prover import audit_document_z3, prove_dynamic_scenario

    if req.ir is not None or req.constraints is not None:
        target = req.ir if req.ir is not None else req.constraints
        assert target is not None
        res = prove_dynamic_scenario(target, req.proposed_values)
        return res.model_dump()

    if req.text:
        tokens = []
        if req.base_text:
            tokens.append({"text": req.base_text, "markup": "DELETED", "evidence": "api:base"})
        tokens.append({"text": req.text, "markup": "INSERTED" if req.base_text else "UNCHANGED", "evidence": "api:amended"})
        doc = build_unified_document(
            doc_id="dynamic_input",
            source_format="html",
            raw_bytes=req.text.encode("utf-8"),
            raw_tokens=tokens,
        )
        full = audit_document_z3(doc)
        if req.proposed_values:
            dyn = prove_dynamic_scenario(full["ir"], req.proposed_values)
            full["scenario_proof"] = dyn.model_dump()
        return full

    raise HTTPException(
        status_code=400,
        detail="Provide either `ir`/`constraints` or `text` to run /prove/dynamic.",
    )


@app.post("/contradictions")
def contradictions(ir: Optional[dict[str, Any]] = None) -> dict[str, Any]:
    from .contract_ir import ContractIR
    from .z3_prover import build_itt_amendment1_ir, find_contract_contradictions

    target = ContractIR(**ir) if ir else build_itt_amendment1_ir()
    return find_contract_contradictions(target).model_dump()


@app.post("/annotate-docx")
async def annotate_docx(
    file: UploadFile = File(...),
    findings_json: Optional[str] = Form(default=None),
) -> Response:
    from .docx_annotator import annotate_docx_with_findings
    from .docx_ooxml import parse_docx_bytes
    from .symbol_graph import build_symbol_graph
    from .z3_prover import audit_document_z3

    raw = await file.read()
    name = file.filename or "contract.docx"
    if not name.lower().endswith(".docx"):
        raise HTTPException(status_code=400, detail="Only .docx files can be annotated with Word margin comments.")

    if findings_json:
        findings = json.loads(findings_json)
    else:
        doc = parse_docx_bytes(raw, doc_id=name)
        audit_res = audit_document_z3(doc)
        findings = []
        if audit_res["audit"]["status"] == "UNSAT":
            for core in audit_res["audit"]["unsat_core"]:
                findings.append(
                    {
                        "severity": "UNSAT",
                        "match_text": core["verbatim_quote"][:40],
                        "comment": f"Z3 UNSAT conflict ({core['section_ref']}): {core['label']}",
                    }
                )
            for rep in audit_res["audit"].get("counterfactual_repairs", [])[:1]:
                adjs = rep.get("adjustments", {})
                if adjs:
                    summary = "; ".join(
                        f"{k}: {v['requested']} -> {v['nearest_valid']}" for k, v in adjs.items()
                    )
                    findings.append(
                        {
                            "severity": "UNSAT",
                            "match_text": "",
                            "comment": f"z3.Optimize() minimum drafting repair: {summary}",
                        }
                    )
        for cov in audit_res["covenants"]:
            if cov.get("base_value") is not None and cov.get("base_value") != cov.get("amended_value"):
                findings.append(
                    {
                        "severity": "HIGH",
                        "match_text": cov["verbatim_quote"][:40],
                        "comment": f"{cov['label']} changed: {cov['base_value']} -> {cov['amended_value']} ({cov['unit']}).",
                    }
                )
        for nf in audit_res.get("non_formalizable_clauses", [])[:3]:
            findings.append(
                {
                    "severity": "INFO",
                    "match_text": nf["term"],
                    "comment": f"NON_FORMALIZABLE subjective standard ('{nf['term']}') requires human legal review.",
                }
            )
        sg = build_symbol_graph(doc.amended_text)
        for term in list(sg.definitions.keys())[:3]:
            label = term.replace("TERM:", "")
            br = sg.trace_blast_radius(label, max_hops=1)
            if br.direct_hits_1hop:
                secs = ", ".join(h.target_label for h in br.direct_hits_1hop[:4])
                findings.append(
                    {
                        "severity": "MEDIUM",
                        "match_text": label,
                        "comment": f"Stealth blast-radius: defined term '{label}' ripples into {secs}.",
                    }
                )
        if not findings:
            findings.append(
                {
                    "severity": "INFO",
                    "match_text": "",
                    "comment": "RedlineVM Z3 audit complete: zero internal contradictions (SAT).",
                }
            )

    annotated = annotate_docx_with_findings(raw, findings)
    out_name = name[:-5] + "_annotated.docx"
    return Response(
        content=annotated,
        media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        headers={"Content-Disposition": f'attachment; filename="{out_name}"'},
    )


_blackboard_cache: Any = None


@app.post("/tombstone")
@app.post("/blackboard/tombstone")
def tombstone(req: TombstoneRequest) -> dict[str, Any]:
    global _blackboard_cache
    from .blackboard import StatefulBlackboard

    if _blackboard_cache is None:
        _blackboard_cache = StatefulBlackboard()
    for item in req.register_entries:
        _blackboard_cache.put(
            item["clause_id"],
            version=int(item.get("version", 1)),
            value=item.get("value"),
            depends_on=list(item.get("depends_on", [])),
        )
    report = _blackboard_cache.apply_amendment(req.mutated_ids) if req.mutated_ids else None
    return {
        "report": report.model_dump() if report else None,
        "snapshot": _blackboard_cache.snapshot(),
    }


@app.post("/blackboard/mutate")
async def blackboard_mutate(
    blackboard_file: UploadFile = File(...),
    redline_file: Optional[UploadFile] = File(default=None),
    deleted_texts_json: Optional[str] = Form(default=None),
    inserted_texts_json: Optional[str] = Form(default=None),
    doc_id: str = Form(default="incoming_amendment"),
) -> dict[str, Any]:
    from .blackboard import mutate_blackboard_from_redline
    from .docx_ooxml import parse_docx_bytes
    from .pdf_vector import parse_pdf_vector_bytes
    from .schema import build_unified_document

    bb_raw = await blackboard_file.read()
    bb_json = json.loads(bb_raw.decode("utf-8"))

    if redline_file is not None:
        r_bytes = await redline_file.read()
        r_name = (redline_file.filename or "redline").lower()
        if r_name.endswith(".pdf"):
            doc = parse_pdf_vector_bytes(r_bytes, doc_id=redline_file.filename or "redline.pdf")
        elif r_name.endswith(".docx"):
            doc = parse_docx_bytes(r_bytes, doc_id=redline_file.filename or "redline.docx")
        else:
            raise HTTPException(status_code=400, detail="redline_file must be .pdf or .docx")
    else:
        dels = json.loads(deleted_texts_json or "[]")
        inss = json.loads(inserted_texts_json or "[]")
        tokens = [{"text": str(t), "markup": "DELETED", "evidence": "api:deleted"} for t in dels]
        tokens += [{"text": str(t), "markup": "INSERTED", "evidence": "api:inserted"} for t in inss]
        doc = build_unified_document(
            doc_id=doc_id,
            source_format="html",
            raw_bytes=json.dumps({"del": dels, "ins": inss}).encode("utf-8"),
            raw_tokens=tokens,
        )

    mutated, metrics = mutate_blackboard_from_redline(bb_json, doc)
    return {"blackboard": mutated, "metrics": metrics}


@app.post("/blackboard/mutate-json")
def blackboard_mutate_json(req: BlackboardMutateJsonRequest) -> dict[str, Any]:
    """Convenience JSON body route for browser & CLI mutation without multipart encoding."""
    from .blackboard import mutate_blackboard_from_redline
    from .schema import build_unified_document

    tokens = [{"text": str(t), "markup": "DELETED", "evidence": "api:deleted"} for t in req.deleted_texts]
    tokens += [{"text": str(t), "markup": "INSERTED", "evidence": "api:inserted"} for t in req.inserted_texts]
    doc = build_unified_document(
        doc_id=req.doc_id,
        source_format="html",
        raw_bytes=json.dumps({"del": req.deleted_texts, "ins": req.inserted_texts}).encode("utf-8"),
        raw_tokens=tokens,
    )
    mutated, metrics = mutate_blackboard_from_redline(req.blackboard, doc)
    return {"blackboard": mutated, "metrics": metrics}
