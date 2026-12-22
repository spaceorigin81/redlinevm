"""Pillar 4 — Zero-Human-Label RLVR Verifiable Reward Function.

R_total = 0.35 * R_SpanGate + 0.25 * R_Z3Compile + 0.40 * R_BoundaryProbes
"""

from __future__ import annotations

import json
from dataclasses import dataclass

from pydantic import ValidationError

from redline_engine.contract_ir import ContractIR, verify_ir_spangate
from redline_engine.z3_prover import compile_and_check_ir, prove_scenario

from .dataset_builder import RLVRTrainingExample


@dataclass(frozen=True)
class RewardBreakdown:
    r_spangate: float
    r_z3_compile: float
    r_boundary_probes: float
    r_total: float
    details: list[str]


def score_candidate_ir(
    candidate_json_or_ir: str | dict | ContractIR,
    example: RLVRTrainingExample,
) -> RewardBreakdown:
    """Score a candidate ContractIR compilation strictly via SpanGate + Z3 boundary probes."""
    details: list[str] = []
    if isinstance(candidate_json_or_ir, ContractIR):
        ir = candidate_json_or_ir
    else:
        try:
            payload = (
                json.loads(candidate_json_or_ir)
                if isinstance(candidate_json_or_ir, str)
                else candidate_json_or_ir
            )
            ir = ContractIR(**payload)
        except (json.JSONDecodeError, ValidationError, TypeError) as exc:
            return RewardBreakdown(
                r_spangate=0.0,
                r_z3_compile=0.0,
                r_boundary_probes=0.0,
                r_total=0.0,
                details=[f"PARSE_ERROR: {type(exc).__name__}: {exc}"],
            )

    # 1. R_SpanGate (0.35 weight): penalizes hallucinations & deleted-clause citations physically.
    gate_ok, checks = verify_ir_spangate(
        ir, amended_text=example.amended_text, base_text=example.base_text
    )
    if not checks:
        r_span = 0.0
        details.append("SpanGate: 0 constraints emitted.")
    else:
        passed_cnt = sum(1 for ch in checks if ch.passed)
        r_span = 1.0 if gate_ok else round(passed_cnt / len(checks) * 0.5, 4)
        for ch in checks:
            if not ch.passed:
                details.append(f"SpanGate FAIL [{ch.constraint_id}]: {ch.reason}")

    # 2. R_Z3Compile (0.25 weight): must compile cleanly into type-safe Z3 assertions.
    z3_ok, z3_msg = compile_and_check_ir(ir)
    r_compile = 1.0 if z3_ok else 0.0
    if not z3_ok:
        details.append(f"Z3Compile FAIL: {z3_msg}")

    # 3. R_BoundaryProbes (0.40 weight): edge values must match ground-truth SAT/UNSAT.
    r_probes = 0.0
    if z3_ok and example.boundary_probes:
        hits = 0
        for probe in example.boundary_probes:
            try:
                res = prove_scenario(ir, scenario=probe.scenario, compute_counterfactuals=False)
                if res.status == probe.expected_status:
                    hits += 1
                else:
                    details.append(
                        f"Probe FAIL [{probe.name}]: expected {probe.expected_status}, got {res.status}"
                    )
            except Exception as exc:  # noqa: BLE001
                details.append(f"Probe ERROR [{probe.name}]: {exc}")
        r_probes = hits / len(example.boundary_probes)

    r_total = round(0.35 * r_span + 0.25 * r_compile + 0.40 * r_probes, 4)
    return RewardBreakdown(
        r_spangate=r_span,
        r_z3_compile=r_compile,
        r_boundary_probes=r_probes,
        r_total=r_total,
        details=details,
    )
