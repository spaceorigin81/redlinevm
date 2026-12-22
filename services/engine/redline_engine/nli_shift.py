"""Pillar 2B — Legal-NLI Shift Classifier & Stealth Risk Scorer.

Default backend (`deterministic`) runs offline on CPU in milliseconds with zero hallucination,
classifying legal shifts into:
  - OBLIGATION_TIGHTENED
  - OBLIGATION_LOOSENED
  - MUTUALLY_EXCLUSIVE
  - COSMETIC_NOISE

Optional backend (`deberta`) integrates HuggingFace DeBERTa-v3 bidirectional entailment
when transformers + CUDA/weights are explicitly installed and requested.
"""

from __future__ import annotations

import re
from typing import Literal, Optional

from pydantic import BaseModel

from .schema import normalize_canonical

ShiftLabel = Literal[
    "OBLIGATION_TIGHTENED",
    "OBLIGATION_LOOSENED",
    "MUTUALLY_EXCLUSIVE",
    "COSMETIC_NOISE",
]

_NUM_RE = re.compile(r"\$?\s*([0-9][0-9,]*(?:\.[0-9]+)?)\s*(billion|million|bn|m|%|days?)?", re.IGNORECASE)
_TIGHTEN_TOKENS = ("must", "shall not", "prohibited", "strictly", "required", "no later than", "prior to")
_LOOSEN_TOKENS = ("may", "permitted", "without", "notwithstanding", "except", "excluded", "waived")
_NEGATION_RE = re.compile(r"\b(not|no|never|without|unless|neither|none)\b", re.IGNORECASE)


class ShiftClassification(BaseModel):
    label: ShiftLabel
    semantic_weight: float
    downstream_fanout: int
    quantitative_weight: float
    stealth_risk_score: float
    backend: str
    rationale: str


def _extract_primary_number(text: str) -> Optional[float]:
    m = _NUM_RE.search(text)
    if not m:
        return None
    val = float(m.group(1).replace(",", ""))
    unit = (m.group(2) or "").lower()
    if unit in ("billion", "bn"):
        val *= 1e9
    elif unit in ("million", "m"):
        val *= 1e6
    return val


def classify_legal_shift(
    base_clause: str,
    amended_clause: str,
    *,
    downstream_fanout: int = 0,
    backend: Literal["deterministic", "deberta"] = "deterministic",
    deberta_model: str = "MoritzLaurer/DeBERTa-v3-large-mnli-fever-anli-ling-wanli",
) -> ShiftClassification:
    """Classify the semantic shift between base and amended clauses and compute Stealth Risk Score."""
    norm_b = normalize_canonical(base_clause)
    norm_a = normalize_canonical(amended_clause)

    # Pure formatting/whitespace/punctuation/case churn -> COSMETIC_NOISE
    strip_punct = lambda s: re.sub(r"[^a-z0-9]+", "", s.lower())
    if norm_b == norm_a or strip_punct(norm_b) == strip_punct(norm_a):
        return ShiftClassification(
            label="COSMETIC_NOISE",
            semantic_weight=0.05,
            downstream_fanout=downstream_fanout,
            quantitative_weight=1.0,
            stealth_risk_score=0.0,
            backend="deterministic",
            rationale="Whitespace, punctuation, or casing normalization only.",
        )

    if backend == "deberta":
        return _classify_with_deberta(base_clause, amended_clause, downstream_fanout, deberta_model)

    num_b = _extract_primary_number(norm_b)
    num_a = _extract_primary_number(norm_a)
    quant_weight = 1.0
    if num_b is not None or num_a is not None:
        mag = max(num_b or 0.0, num_a or 0.0)
        if mag >= 1e9:
            quant_weight = 4.0
        elif mag >= 1e8:
            quant_weight = 3.0
        elif mag >= 1e6:
            quant_weight = 2.0
        else:
            quant_weight = 1.5

    # Detect structural definition swaps (e.g., removing a dollar threshold for a qualitative standard)
    low_b, low_a = norm_b.lower(), norm_a.lower()
    neg_b = len(_NEGATION_RE.findall(low_b))
    neg_a = len(_NEGATION_RE.findall(low_a))
    tight_delta = sum(low_a.count(t) for t in _TIGHTEN_TOKENS) - sum(low_b.count(t) for t in _TIGHTEN_TOKENS)
    loose_delta = sum(low_a.count(t) for t in _LOOSEN_TOKENS) - sum(low_b.count(t) for t in _LOOSEN_TOKENS)

    if (num_b is not None and num_a is None) or (num_b is None and num_a is not None):
        label: ShiftLabel = "MUTUALLY_EXCLUSIVE"
        sem_w = 3.5
        rationale = "Replaces quantitative threshold with qualitative standard (or vice versa)."
    elif abs(neg_a - neg_b) >= 1 and (
        ("only" in low_a) != ("only" in low_b)
        or ("shall not" in low_a) != ("shall not" in low_b)
        or ("significant" in low_a) != ("significant" in low_b)
    ):
        label = "MUTUALLY_EXCLUSIVE"
        sem_w = 3.2
        rationale = "Polarity / legal test inversion detected between base and amended clauses."
    elif (num_b is not None and num_a is not None and num_a != num_b):
        if num_a > num_b:
            label = "OBLIGATION_LOOSENED"
            sem_w = 2.0
            rationale = f"Numeric threshold/cap expanded ({num_b:g} -> {num_a:g})."
        else:
            label = "OBLIGATION_TIGHTENED"
            sem_w = 2.5
            rationale = f"Numeric threshold/cap tightened ({num_b:g} -> {num_a:g})."
    elif tight_delta > loose_delta:
        label = "OBLIGATION_TIGHTENED"
        sem_w = 2.4
        rationale = "Added restrictive/mandatory obligation language."
    elif loose_delta > tight_delta:
        label = "OBLIGATION_LOOSENED"
        sem_w = 2.1
        rationale = "Added permissive/carve-out/exception language."
    else:
        label = "MUTUALLY_EXCLUSIVE"
        sem_w = 1.8
        rationale = "Substantive text substitution requiring review."

    fan_factor = 1.0 + (downstream_fanout * 0.5)
    score = round(sem_w * fan_factor * quant_weight, 2)
    return ShiftClassification(
        label=label,
        semantic_weight=sem_w,
        downstream_fanout=downstream_fanout,
        quantitative_weight=quant_weight,
        stealth_risk_score=score,
        backend="deterministic",
        rationale=rationale,
    )


def _classify_with_deberta(
    base_clause: str,
    amended_clause: str,
    downstream_fanout: int,
    model_name: str,
) -> ShiftClassification:
    """Optional bidirectional DeBERTa-v3 NLI scorer (requires transformers + torch)."""
    try:
        from transformers import pipeline
    except ImportError as exc:
        raise RuntimeError(
            "DeBERTa NLI backend requires transformers and torch "
            "(install with: pip install transformers torch)."
        ) from exc

    clf = pipeline("text-classification", model=model_name, top_k=None)
    fwd = {item["label"].lower(): float(item["score"]) for item in clf({"text": base_clause, "text_pair": amended_clause})}
    rev = {item["label"].lower(): float(item["score"]) for item in clf({"text": amended_clause, "text_pair": base_clause})}
    f_ent, f_con = fwd.get("entailment", 0.0), fwd.get("contradiction", 0.0)
    r_ent, r_con = rev.get("entailment", 0.0), rev.get("contradiction", 0.0)

    if f_ent > 0.7 and r_ent > 0.7:
        label: ShiftLabel = "COSMETIC_NOISE"
        sem_w = 0.1
    elif max(f_con, r_con) > 0.55:
        label = "MUTUALLY_EXCLUSIVE"
        sem_w = 3.5
    elif r_ent > f_ent + 0.15:
        label = "OBLIGATION_TIGHTENED"
        sem_w = 2.6
    else:
        label = "OBLIGATION_LOOSENED"
        sem_w = 2.2

    fan_factor = 1.0 + (downstream_fanout * 0.5)
    return ShiftClassification(
        label=label,
        semantic_weight=sem_w,
        downstream_fanout=downstream_fanout,
        quantitative_weight=1.0,
        stealth_risk_score=round(sem_w * fan_factor, 2),
        backend=f"deberta:{model_name}",
        rationale=f"Bidirectional entailment fwd={f_ent:.2f}/con={f_con:.2f}, rev={r_ent:.2f}/con={r_con:.2f}",
    )
