"""Tests for Pillar 3 Z3 SMT Formal Prover, unsat_core, and MaxSMT Optimize repairs."""

from __future__ import annotations

from redline_engine.contract_ir import ContractIR, IRConstraint
from redline_engine.z3_prover import (
    build_itt_amendment1_ir,
    find_contract_contradictions,
    iso_to_epoch_day,
    prove_scenario,
)


def test_itt_19_bnp_all_or_nothing_unsat_and_counterfactual() -> None:
    ir = build_itt_amendment1_ir()

    # The exact contract is internally consistent (SAT)
    base_check = find_contract_contradictions(ir)
    assert base_check.status == "SAT"
    assert any(nf.constraint_id == "itt_borrower_acceptance_nonformal" for nf in base_check.non_formalizable)

    # Attempting to partially extend $100M of BNP Paribas's sole $220M holding is UNSAT!
    bad = prove_scenario(
        ir,
        scenario={"bnp_elections": 100_000_000, "directed_prepayment": 120_000_000, "wall_2028": 0},
    )
    assert bad.status == "UNSAT"
    core_ids = {c.constraint_id for c in bad.unsat_core}
    assert "itt_bnp_all_or_nothing" in core_ids
    assert len(bad.counterfactual_repairs) == 1
    adj = bad.counterfactual_repairs[0]["adjustments"]
    assert adj["bnp_elections"]["nearest_valid"] in (0, 220_000_000)

    # Valid endpoints: $0 extended + $220M prepaid OR $220M extended + $0 prepaid -> SAT!
    sat_zero = prove_scenario(
        ir,
        scenario={"bnp_elections": 0, "directed_prepayment": 220_000_000, "wall_2028": 0},
    )
    sat_full = prove_scenario(
        ir,
        scenario={"bnp_elections": 220_000_000, "directed_prepayment": 0, "wall_2028": 0},
    )
    assert sat_zero.status == "SAT"
    assert sat_full.status == "SAT"


def test_zero_prompt_drafting_bug_scanner_catches_sublimit_exceeding_cap() -> None:
    buggy_ir = ContractIR(
        deal_id="buggy_credit_draft",
        version=2,
        variables={
            "cap": "int",
            "sublimit": "int",
            "notice_day": "date_day",
            "maturity_day": "date_day",
        },
        constraints=[
            IRConstraint(
                id="c_cap",
                kind="EQUALITY",
                label="Aggregate Facility Cap",
                section_ref="§1.01",
                verbatim_quote="Aggregate Commitments equal $1,000,000,000.",
                vars=["cap"],
                constant=1_000_000_000,
            ),
            IRConstraint(
                id="c_sub",
                kind="EQUALITY",
                label="Swingline Sublimit",
                section_ref="§2.04",
                verbatim_quote="Sublimit equals $1,500,000,000.",
                vars=["sublimit"],
                constant=1_500_000_000,
            ),
            IRConstraint(
                id="c_sub_cap",
                kind="SUBLIMIT_OF",
                label="Sublimit must not exceed Aggregate Cap",
                section_ref="§2.04",
                verbatim_quote="part of, and not in addition to, the Commitments",
                vars=["sublimit"],
                target_var="cap",
            ),
            IRConstraint(
                id="c_notice",
                kind="EQUALITY",
                label="Notice date",
                section_ref="§2.01",
                verbatim_quote="2028-01-01",
                vars=["notice_day"],
                constant=iso_to_epoch_day("2028-01-01"),
            ),
            IRConstraint(
                id="c_mat",
                kind="EQUALITY",
                label="Maturity date",
                section_ref="§1.01",
                verbatim_quote="2028-06-01",
                vars=["maturity_day"],
                constant=iso_to_epoch_day("2028-06-01"),
            ),
        ],
    )
    res = find_contract_contradictions(buggy_ir)
    assert res.status == "UNSAT"
    assert {c.constraint_id for c in res.unsat_core} == {"c_cap", "c_sub", "c_sub_cap"}
