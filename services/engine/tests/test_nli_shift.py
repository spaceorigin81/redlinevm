"""Tests for Pillar 2B Legal-NLI Shift Classifier & Stealth Risk Score."""

from __future__ import annotations

from redline_engine.nli_shift import classify_legal_shift


def test_cosmetic_noise_suppressed() -> None:
    res = classify_legal_shift(
        "The   Borrower  shall pay fees.",
        "The Borrower shall pay fees,",
        downstream_fanout=10,
    )
    assert res.label == "COSMETIC_NOISE"
    assert res.stealth_risk_score == 0.0


def test_immaterial_subsidiary_mutation_high_risk() -> None:
    res = classify_legal_shift(
        "having assets with a book value of $200,000,000 or less",
        "that is not a Significant Subsidiary",
        downstream_fanout=6,
    )
    assert res.label == "MUTUALLY_EXCLUSIVE"
    assert res.stealth_risk_score >= 30.0


def test_numeric_cap_expansion_loosened_vs_tightened() -> None:
    up = classify_legal_shift("Commitments of $1,500,000,000", "Commitments of $2,000,000,000", downstream_fanout=2)
    down = classify_legal_shift("Sublimit of $1,000,000,000", "Sublimit of $500,000,000", downstream_fanout=2)
    assert up.label == "OBLIGATION_LOOSENED"
    assert down.label == "OBLIGATION_TIGHTENED"
    assert down.stealth_risk_score > up.stealth_risk_score
