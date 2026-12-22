"""Universal Zero-LLM Covenant Extractor -> Dynamic ContractIR.

Deterministically extracts quantitative obligations from ANY UnifiedRedlineDocument
(single redline PDF/DOCX/HTML OR clean-vs-clean 2-document silent-edit diff):
  - Dollar aggregate caps & nested sublimits (emits sublimit <= aggregate_cap checks)
  - Percentage / interest-rate / late-fee ceilings (emits <= cap rules)
  - Notice / cure / renewal day windows (emits cure_days <= notice_days checks)
  - Subjective legal prose tagged explicitly as NON_FORMALIZABLE (never faked as math)
"""

from __future__ import annotations

import re
from typing import Any, Optional

from pydantic import BaseModel, Field

from .contract_ir import ContractIR, IRConstraint
from .schema import UnifiedRedlineDocument, normalize_canonical

_DOLLAR_RE = re.compile(
    r"\$\s*([0-9][0-9,]*(?:\.[0-9]+)?)\s*(billion|million|thousand|bn|m|k)?\b",
    re.IGNORECASE,
)
_PCT_RE = re.compile(r"\b(\d+(?:\.\d+)?)\s*(?:%|\bpercent\b)", re.IGNORECASE)
_DAYS_RE = re.compile(r"\b(\d{1,4})\s*(?:\([a-z0-9\s-]+\)\s*)?(?:calendar\s+|business\s+)?days?\b", re.IGNORECASE)

_CAP_KW = re.compile(
    r"\b(aggregate\s+(?:liability|commitments?|cap)|liability\s+cap|total\s+(?:liability|commitments?)|maximum\s+liability|revolving\s+commitments?|facility\s+limit|overall\s+cap)\b",
    re.IGNORECASE,
)
_SUBLIMIT_KW = re.compile(
    r"\b(sublimit|sub-limit|data[\s-]breach|certain\s+funds|swingline|letter\s+of\s+credit|super[\s-]cap|carve[\s-]out\s+cap)\b",
    re.IGNORECASE,
)
_RATE_KW = re.compile(
    r"\b(late[\s-]?fee|interest\s+rate|default\s+rate|annual\s+rate|apr|per\s+annum|maximum\s+rate|penalty\s+rate|fee\s+cap)\b",
    re.IGNORECASE,
)
_CURE_KW = re.compile(r"\b(cure\s+period|cure\s+window|days?\s+to\s+cure|grace\s+period|remedy\s+within)\b", re.IGNORECASE)
_NOTICE_KW = re.compile(r"\b(notice\s+period|prior\s+written\s+notice|days?\s+notice|termination\s+notice|renewal\s+notice)\b", re.IGNORECASE)
_SECTION_RE = re.compile(r"(?:Section|SECTION|§)\s*(\d{1,2}\.\d{2}(?:\([a-z0-9]+\))*)")
_NONFORMAL_RE = re.compile(
    r"\b(sole\s+discretion|commercially\s+reasonable\s+efforts|reasonable\s+efforts|best\s+efforts|"
    r"written\s+consent|material\s+adverse\s+(?:effect|change)|good\s+faith|in\s+all\s+material\s+respects)\b",
    re.IGNORECASE,
)


def _to_dollars(num_str: str, unit: Optional[str]) -> int:
    val = float(num_str.replace(",", ""))
    u = (unit or "").lower()
    if u in ("billion", "bn"):
        val *= 1e9
    elif u in ("million", "m"):
        val *= 1e6
    elif u in ("thousand", "k"):
        val *= 1e3
    return int(round(val))


class ExtractedCovenant(BaseModel):
    var_name: str
    label: str
    category: str  # "AGGREGATE_CAP" | "SUBLIMIT" | "RATE_CAP_PCT" | "CURE_DAYS" | "NOTICE_DAYS"
    unit: str  # "USD" | "PCT" | "DAYS"
    section_ref: str
    base_value: Optional[int | float] = None
    amended_value: Optional[int | float] = None
    verbatim_quote: str
    proposed_default: int | float


class ExtractionSummary(BaseModel):
    deal_id: str
    covenants: list[ExtractedCovenant] = Field(default_factory=list)
    non_formalizable_clauses: list[dict[str, str]] = Field(default_factory=list)
    ir: ContractIR
    has_v1_v2_deltas: bool = False


def _split_clauses(text: str) -> list[str]:
    raw = re.split(r"(?:\n+|(?<=[.;])\s+(?=[A-Z0-9(]))", text)
    out: list[str] = []
    for chunk in raw:
        norm = normalize_canonical(chunk)
        if len(norm) >= 12:
            out.append(norm)
    return out


def _find_section(clause: str, fallback: str) -> str:
    m = _SECTION_RE.search(clause)
    return f"§{m.group(1)}" if m else fallback


def extract_covenants_from_document(doc: UnifiedRedlineDocument) -> ExtractionSummary:
    """Deterministically compile any reconstructed document into a typed Z3 ContractIR."""
    amended_clauses = _split_clauses(doc.amended_text)
    base_clauses = _split_clauses(doc.base_text)

    variables: dict[str, str] = {}
    constraints: list[IRConstraint] = []
    covenants: list[ExtractedCovenant] = []
    non_formal: list[dict[str, str]] = []

    cap_var: Optional[str] = None
    cap_val: Optional[int] = None
    cap_quote = ""
    cap_sec = "General"

    sublimit_vars: list[tuple[str, int, str, str]] = []
    rate_cap_var: Optional[str] = None
    rate_cap_val_bps: Optional[int] = None
    cure_var: Optional[str] = None
    cure_val: Optional[int] = None
    notice_var: Optional[str] = None
    notice_val: Optional[int] = None

    # Helper: lookup base numeric value for delta reporting
    def find_base_dollar(keyword_re: re.Pattern[str], exclude_val: int) -> Optional[int]:
        for bc in base_clauses:
            if keyword_re.search(bc):
                dm = _DOLLAR_RE.search(bc)
                if dm:
                    bv = _to_dollars(dm.group(1), dm.group(2))
                    if bv != exclude_val and bv > 0:
                        return bv
        return None

    def find_base_pct(exclude_pct: float) -> Optional[float]:
        for bc in base_clauses:
            if _RATE_KW.search(bc):
                pm = _PCT_RE.search(bc)
                if pm:
                    bv = float(pm.group(1))
                    if abs(bv - exclude_pct) > 1e-6:
                        return bv
        return None

    def find_base_days(keyword_re: re.Pattern[str], exclude_days: int) -> Optional[int]:
        for bc in base_clauses:
            if keyword_re.search(bc):
                dm = _DAYS_RE.search(bc)
                if dm:
                    bv = int(dm.group(1))
                    if bv != exclude_days and bv > 0:
                        return bv
        return None

    seen_nf: set[str] = set()
    cur_sec = "General"

    for clause in amended_clauses:
        cur_sec = _find_section(clause, cur_sec)

        # Track subjective NON_FORMALIZABLE phrases explicitly
        for nfm in _NONFORMAL_RE.finditer(clause):
            phrase = nfm.group(1).lower()
            if phrase not in seen_nf and len(non_formal) < 8:
                seen_nf.add(phrase)
                quote = clause[:180]
                non_formal.append(
                    {"term": phrase, "section_ref": cur_sec, "verbatim_quote": quote}
                )
                constraints.append(
                    IRConstraint(
                        id=f"nonformal_{len(non_formal)}",
                        kind="NON_FORMALIZABLE",
                        label=f"Subjective standard: {phrase}",
                        section_ref=cur_sec,
                        verbatim_quote=quote,
                    )
                )

        # 1. Sublimit (check before aggregate cap because sentences often mention both)
        if _SUBLIMIT_KW.search(clause) and _DOLLAR_RE.search(clause):
            dm = _DOLLAR_RE.search(clause)
            assert dm is not None
            val = _to_dollars(dm.group(1), dm.group(2))
            if val > 0 and len(sublimit_vars) < 3:
                vname = f"sublimit_{len(sublimit_vars) + 1}"
                base_val = find_base_dollar(_SUBLIMIT_KW, val)
                sublimit_vars.append((vname, val, cur_sec, clause[:180]))
                variables[vname] = "int"
                constraints.append(
                    IRConstraint(
                        id=f"eq_{vname}",
                        kind="EQUALITY",
                        label=f"Extracted Sublimit (${val:,.0f})",
                        section_ref=cur_sec,
                        verbatim_quote=clause[:180],
                        vars=[vname],
                        constant=val,
                    )
                )
                covenants.append(
                    ExtractedCovenant(
                        var_name=vname,
                        label="Sublimit / Carve-Out Cap",
                        category="SUBLIMIT",
                        unit="USD",
                        section_ref=cur_sec,
                        base_value=base_val,
                        amended_value=val,
                        verbatim_quote=clause[:180],
                        proposed_default=val,
                    )
                )

        # 2. Aggregate Cap (skip clauses already matched as a sublimit referencing the parent cap)
        elif cap_var is None and _CAP_KW.search(clause) and _DOLLAR_RE.search(clause):
            # If clause has both "not exceed $X" / "aggregate", take the dollar value attached to cap
            dm = _DOLLAR_RE.search(clause)
            if dm:
                val = _to_dollars(dm.group(1), dm.group(2))
                if val > 0:
                    cap_var = "aggregate_cap"
                    cap_val = val
                    cap_quote = clause[:180]
                    cap_sec = cur_sec
                    base_val = find_base_dollar(_CAP_KW, val)
                    variables[cap_var] = "int"
                    constraints.append(
                        IRConstraint(
                            id="eq_aggregate_cap",
                            kind="EQUALITY",
                            label=f"Aggregate Cap (${val:,.0f})",
                            section_ref=cur_sec,
                            verbatim_quote=cap_quote,
                            vars=[cap_var],
                            constant=val,
                        )
                    )
                    covenants.append(
                        ExtractedCovenant(
                            var_name=cap_var,
                            label="Aggregate Cap / Commitment Limit",
                            category="AGGREGATE_CAP",
                            unit="USD",
                            section_ref=cur_sec,
                            base_value=base_val,
                            amended_value=val,
                            verbatim_quote=cap_quote,
                            proposed_default=val,
                        )
                    )

        # 3. Percentage / interest-rate / late-fee ceiling (stored as basis points int for exact Z3!)
        if rate_cap_var is None and _RATE_KW.search(clause) and _PCT_RE.search(clause):
            pm = _PCT_RE.search(clause)
            if pm:
                pct = float(pm.group(1))
                if 0 < pct <= 100:
                    bps = int(round(pct * 100))
                    rate_cap_var = "rate_cap_bps"
                    rate_cap_val_bps = bps
                    base_pct = find_base_pct(pct)
                    variables[rate_cap_var] = "int"
                    variables["billed_rate_bps"] = "int"
                    constraints.append(
                        IRConstraint(
                            id="eq_rate_cap_bps",
                            kind="EQUALITY",
                            label=f"Rate / Fee Ceiling ({pct:g}%)",
                            section_ref=cur_sec,
                            verbatim_quote=clause[:180],
                            vars=[rate_cap_var],
                            constant=bps,
                        )
                    )
                    constraints.append(
                        IRConstraint(
                            id="le_billed_rate",
                            kind="SUBLIMIT_OF",
                            label=f"Charged rate must not exceed {pct:g}% statutory/amended ceiling",
                            section_ref=cur_sec,
                            verbatim_quote=clause[:180],
                            vars=["billed_rate_bps"],
                            target_var=rate_cap_var,
                        )
                    )
                    covenants.append(
                        ExtractedCovenant(
                            var_name="billed_rate_bps",
                            label=f"Charged Rate / Late Fee (Ceiling {pct:g}%)",
                            category="RATE_CAP_PCT",
                            unit="PCT",
                            section_ref=cur_sec,
                            base_value=base_pct,
                            amended_value=pct,
                            verbatim_quote=clause[:180],
                            proposed_default=pct,
                        )
                    )

        # 4. Cure period (days)
        if cure_var is None and _CURE_KW.search(clause) and _DAYS_RE.search(clause):
            dm = _DAYS_RE.search(clause)
            if dm:
                days = int(dm.group(1))
                if 1 <= days <= 365:
                    cure_var = "cure_days"
                    cure_val = days
                    base_days = find_base_days(_CURE_KW, days)
                    variables[cure_var] = "int"
                    constraints.append(
                        IRConstraint(
                            id="eq_cure_days",
                            kind="EQUALITY",
                            label=f"Cure Period ({days} days)",
                            section_ref=cur_sec,
                            verbatim_quote=clause[:180],
                            vars=[cure_var],
                            constant=days,
                        )
                    )
                    covenants.append(
                        ExtractedCovenant(
                            var_name=cure_var,
                            label="Cure / Grace Period",
                            category="CURE_DAYS",
                            unit="DAYS",
                            section_ref=cur_sec,
                            base_value=base_days,
                            amended_value=days,
                            verbatim_quote=clause[:180],
                            proposed_default=days,
                        )
                    )

        # 5. Notice period (days)
        if notice_var is None and _NOTICE_KW.search(clause) and _DAYS_RE.search(clause):
            dm = _DAYS_RE.search(clause)
            if dm:
                days = int(dm.group(1))
                if 1 <= days <= 365:
                    notice_var = "notice_days"
                    notice_val = days
                    base_days = find_base_days(_NOTICE_KW, days)
                    variables[notice_var] = "int"
                    constraints.append(
                        IRConstraint(
                            id="eq_notice_days",
                            kind="EQUALITY",
                            label=f"Notice Period ({days} days)",
                            section_ref=cur_sec,
                            verbatim_quote=clause[:180],
                            vars=[notice_var],
                            constant=days,
                        )
                    )
                    covenants.append(
                        ExtractedCovenant(
                            var_name=notice_var,
                            label="Notice Period",
                            category="NOTICE_DAYS",
                            unit="DAYS",
                            section_ref=cur_sec,
                            base_value=base_days,
                            amended_value=days,
                            verbatim_quote=clause[:180],
                            proposed_default=days,
                        )
                    )

    # Emit relational consistency constraints for zero-prompt drafting-bug scan
    if cap_var is not None:
        for sv_name, sv_val, sv_sec, sv_quote in sublimit_vars:
            constraints.append(
                IRConstraint(
                    id=f"rel_{sv_name}_le_cap",
                    kind="SUBLIMIT_OF",
                    label=f"Sublimit (${sv_val:,.0f}) must not exceed Aggregate Cap (${cap_val:,.0f})"
                    if cap_val is not None
                    else "Sublimit must not exceed Aggregate Cap",
                    section_ref=f"{sv_sec} vs {cap_sec}",
                    verbatim_quote=sv_quote,
                    vars=[sv_name],
                    target_var=cap_var,
                )
            )

    if cure_var is not None and notice_var is not None and cure_val is not None and notice_val is not None:
        # Only add relational bound when text signals cure sits inside notice window
        # (Wait: always check as drafting-consistency invariant when cure > notice!)
        constraints.append(
            IRConstraint(
                id="rel_cure_le_notice",
                kind="SUBLIMIT_OF",
                label=f"Cure window ({cure_val}d) vs Notice window ({notice_val}d) consistency",
                section_ref="Cure vs Notice",
                verbatim_quote="Cure period should not exceed governing termination notice window.",
                vars=[cure_var],
                target_var=notice_var,
            )
        )

    ir = ContractIR(
        deal_id=doc.doc_id,
        version=2,
        variables=variables,
        constraints=constraints,
    )
    has_deltas = any(
        c.base_value is not None and c.amended_value is not None and c.base_value != c.amended_value
        for c in covenants
    )
    return ExtractionSummary(
        deal_id=doc.doc_id,
        covenants=covenants,
        non_formalizable_clauses=non_formal,
        ir=ir,
        has_v1_v2_deltas=has_deltas,
    )


def summarize_covenants_dict(doc: UnifiedRedlineDocument) -> dict[str, Any]:
    return extract_covenants_from_document(doc).model_dump()
