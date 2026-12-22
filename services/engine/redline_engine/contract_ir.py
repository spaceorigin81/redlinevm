"""Pillar 3A — Typed Contract IR, SpanGate Verifier & NON_FORMALIZABLE Boundary Tagger."""

from __future__ import annotations

import re
from typing import Literal, Optional

from pydantic import BaseModel, Field

from .schema import normalize_canonical

ConstraintKind = Literal[
    "UPPER_BOUND",           # var <= bound
    "LOWER_BOUND",           # var >= bound
    "EQUALITY",              # var == value
    "SUM_LE",                # sum(vars) <= bound
    "SUM_EQ",                # sum(vars) == total
    "SUBLIMIT_OF",           # sublimit <= parent_cap
    "DATE_BEFORE_OR_EQ",     # date_a <= date_b  (epoch day ints)
    "ALL_OR_NOTHING",        # var == 0 OR var == total (e.g. ITT §2.01(d) BNP Paribas rule!)
    "IMPLIES_BOUND",         # cond_var == 1 => target_var <= bound
    "NON_FORMALIZABLE",      # subjective standards never faked as math
]

_SUBJECTIVE_PATTERNS = re.compile(
    r"\b("
    r"commercially\s+reasonable\s+efforts|"
    r"best\s+efforts|"
    r"reasonable\s+efforts|"
    r"material\s+adverse\s+effect|"
    r"material\s+adverse\s+change|"
    r"good\s+faith|"
    r"in\s+all\s+material\s+respects|"
    r"substantially\s+similar|"
    r"promptly"
    r")\b",
    re.IGNORECASE,
)


class IRConstraint(BaseModel):
    """A single formally typed constraint pinned to a verbatim source quote."""

    id: str
    kind: ConstraintKind
    label: str
    section_ref: str
    verbatim_quote: str
    vars: list[str] = Field(default_factory=list)
    constant: Optional[int] = None
    target_var: Optional[str] = None
    # Soft weight for z3.Optimize() MaxSMT counterfactual negotiation (lower = easier to negotiate)
    relaxation_cost: int = 100
    negotiable: bool = False


class ContractIR(BaseModel):
    deal_id: str
    version: int
    variables: dict[str, str] = Field(
        default_factory=dict,
        description="Map var_name -> 'int' | 'bool' | 'date_day'",
    )
    constraints: list[IRConstraint] = Field(default_factory=list)


class SpanGateCheck(BaseModel):
    constraint_id: str
    passed: bool
    reason: str


def detect_non_formalizable(clause_text: str) -> list[str]:
    """Identify subjective legal standards that MUST NOT be faked as arithmetic/SMT."""
    hits = sorted({m.group(1).lower() for m in _SUBJECTIVE_PATTERNS.finditer(clause_text)})
    return hits


def verify_ir_spangate(
    ir: ContractIR,
    *,
    amended_text: str,
    base_text: str = "",
) -> tuple[bool, list[SpanGateCheck]]:
    """Verify every formal IR constraint's quote exists in active amended text (never deleted-only)."""
    norm_amended = normalize_canonical(amended_text)
    norm_base = normalize_canonical(base_text) if base_text else ""
    checks: list[SpanGateCheck] = []
    all_passed = True

    for c in ir.constraints:
        norm_q = normalize_canonical(c.verbatim_quote)
        if len(norm_q) < 6:
            all_passed = False
            checks.append(
                SpanGateCheck(
                    constraint_id=c.id,
                    passed=False,
                    reason="Quote too short (< 6 canonical chars).",
                )
            )
            continue

        if norm_q in norm_amended:
            checks.append(SpanGateCheck(constraint_id=c.id, passed=True, reason="Verified in amended_text."))
        elif norm_base and norm_q in norm_base:
            all_passed = False
            checks.append(
                SpanGateCheck(
                    constraint_id=c.id,
                    passed=False,
                    reason="DELETED_IN_AMENDED: Quote exists in base_text but was deleted from amended_text.",
                )
            )
        else:
            all_passed = False
            checks.append(
                SpanGateCheck(
                    constraint_id=c.id,
                    passed=False,
                    reason="Quote not found in active amended_text.",
                )
            )

    return all_passed, checks
