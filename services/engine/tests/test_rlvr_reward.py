"""Tests for Pillar 4 RLVR Reward Function (SpanGate + Z3Compile + BoundaryProbes)."""

from __future__ import annotations

from redline_engine.z3_prover import build_itt_amendment1_ir
from training.dataset_builder import build_seed_dataset
from training.reward import score_candidate_ir


def test_rlvr_reward_scores_perfect_vs_hallucinated_vs_broken() -> None:
    ds = build_seed_dataset()
    itt_ex = ds[0]
    good_ir = build_itt_amendment1_ir()

    perfect = score_candidate_ir(good_ir, itt_ex)
    assert perfect.r_spangate == 1.0
    assert perfect.r_z3_compile == 1.0
    assert perfect.r_boundary_probes == 1.0
    assert perfect.r_total == 1.0

    # Hallucinated / deleted-clause citation in IR -> SpanGate penalizes cleanly!
    bad_span_ir = good_ir.model_copy(deep=True)
    bad_span_ir.constraints[0].verbatim_quote = "$2,875,000,000"  # exists in base_text only!
    bad_span = score_candidate_ir(bad_span_ir, itt_ex)
    assert bad_span.r_spangate < 0.5
    assert bad_span.r_total < 0.85

    # Invalid JSON candidate -> 0.0 reward
    broken = score_candidate_ir("{not valid json", itt_ex)
    assert broken.r_total == 0.0
