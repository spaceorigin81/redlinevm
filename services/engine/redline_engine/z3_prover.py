"""Pillar 3B — Neuro-Symbolic Formal Prover (z3-solver + unsat_core + MaxSMT Optimize).

Executes typed ContractIR directly inside real Z3 SMT:
  - Zero-prompt internal contradiction / drafting-bug scanner
  - Scenario prover returning SAT witness or UNSAT with minimal unsat_core()
  - Automated counterfactual negotiation via z3.Optimize() (minimum change to make UNSAT legal)
  - Explicit NON_FORMALIZABLE boundary reporting (never fakes subjective standards as math)
"""

from __future__ import annotations

from datetime import date
from typing import Any, Literal, Optional

import z3
from pydantic import BaseModel, Field

from .contract_ir import ContractIR, IRConstraint, detect_non_formalizable


def iso_to_epoch_day(iso_date: str) -> int:
    """Convert YYYY-MM-DD to exact integer days since 1970-01-01."""
    return (date.fromisoformat(iso_date) - date(1970, 1, 1)).days


def epoch_day_to_iso(day: int) -> str:
    return date.fromordinal(date(1970, 1, 1).toordinal() + int(day)).isoformat()


class CoreClause(BaseModel):
    constraint_id: str
    label: str
    section_ref: str
    verbatim_quote: str


class ProofResult(BaseModel):
    status: Literal["SAT", "UNSAT", "UNKNOWN"]
    deal_id: str
    witness: dict[str, Any] = Field(default_factory=dict)
    unsat_core: list[CoreClause] = Field(default_factory=list)
    non_formalizable: list[CoreClause] = Field(default_factory=list)
    counterfactual_repairs: list[dict[str, Any]] = Field(default_factory=list)
    summary: str = ""


def _build_z3_vars(ir: ContractIR) -> dict[str, z3.ExprRef]:
    zvars: dict[str, z3.ExprRef] = {}
    for name, typ in ir.variables.items():
        if typ == "bool":
            zvars[name] = z3.Bool(name)
        elif typ in ("int", "date_day"):
            zvars[name] = z3.Int(name)
        else:
            raise ValueError(f"Unsupported IR variable type '{typ}' for '{name}'")
    return zvars


def _compile_constraint(c: IRConstraint, zvars: dict[str, z3.ExprRef]) -> Optional[z3.BoolRef]:
    if c.kind == "NON_FORMALIZABLE":
        return None
    if c.kind == "UPPER_BOUND":
        if len(c.vars) != 1 or c.constant is None:
            raise ValueError(f"{c.id}: UPPER_BOUND requires 1 var and constant")
        return zvars[c.vars[0]] <= c.constant
    if c.kind == "LOWER_BOUND":
        if len(c.vars) != 1 or c.constant is None:
            raise ValueError(f"{c.id}: LOWER_BOUND requires 1 var and constant")
        return zvars[c.vars[0]] >= c.constant
    if c.kind == "EQUALITY":
        if len(c.vars) != 1 or c.constant is None:
            raise ValueError(f"{c.id}: EQUALITY requires 1 var and constant")
        return zvars[c.vars[0]] == c.constant
    if c.kind == "SUM_LE":
        if not c.vars or c.constant is None:
            raise ValueError(f"{c.id}: SUM_LE requires vars[] and constant")
        return z3.Sum([zvars[v] for v in c.vars]) <= c.constant
    if c.kind == "SUM_EQ":
        if not c.vars or c.constant is None:
            raise ValueError(f"{c.id}: SUM_EQ requires vars[] and constant")
        return z3.Sum([zvars[v] for v in c.vars]) == c.constant
    if c.kind == "SUBLIMIT_OF":
        if len(c.vars) != 1 or not c.target_var:
            raise ValueError(f"{c.id}: SUBLIMIT_OF requires 1 var and target_var")
        return zvars[c.vars[0]] <= zvars[c.target_var]
    if c.kind == "DATE_BEFORE_OR_EQ":
        if len(c.vars) != 1 or not c.target_var:
            raise ValueError(f"{c.id}: DATE_BEFORE_OR_EQ requires 1 var and target_var")
        return zvars[c.vars[0]] <= zvars[c.target_var]
    if c.kind == "ALL_OR_NOTHING":
        if len(c.vars) != 1 or c.constant is None:
            raise ValueError(f"{c.id}: ALL_OR_NOTHING requires 1 var and constant")
        v = zvars[c.vars[0]]
        return z3.Or(v == 0, v == c.constant)
    if c.kind == "IMPLIES_BOUND":
        if len(c.vars) != 1 or not c.target_var or c.constant is None:
            raise ValueError(f"{c.id}: IMPLIES_BOUND requires 1 bool var, target_var, constant")
        return z3.Implies(zvars[c.vars[0]] == True, zvars[c.target_var] <= c.constant)  # noqa: E712
    raise ValueError(f"Unknown constraint kind: {c.kind}")


def compile_and_check_ir(ir: ContractIR) -> tuple[bool, str]:
    """Validate that a ContractIR compiles cleanly into type-safe Z3 assertions."""
    try:
        zvars = _build_z3_vars(ir)
        for c in ir.constraints:
            _compile_constraint(c, zvars)
        return True, "OK"
    except Exception as exc:  # noqa: BLE001
        return False, f"{type(exc).__name__}: {exc}"


def _extract_witness(model: z3.ModelRef, ir: ContractIR, zvars: dict[str, z3.ExprRef]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for name, expr in zvars.items():
        val = model.eval(expr, model_completion=True)
        typ = ir.variables[name]
        if typ == "bool":
            out[name] = z3.is_true(val)
        elif typ == "date_day":
            day = int(val.as_long())
            out[name] = epoch_day_to_iso(day)
        else:
            out[name] = int(val.as_long())
    return out


def _core_entry(c: IRConstraint) -> CoreClause:
    return CoreClause(
        constraint_id=c.id,
        label=c.label,
        section_ref=c.section_ref,
        verbatim_quote=c.verbatim_quote,
    )


def prove_scenario(
    ir: ContractIR,
    scenario: dict[str, int | bool | str] | None = None,
    *,
    compute_counterfactuals: bool = True,
) -> ProofResult:
    """Prove satisfiability of a ContractIR + optional proposed scenario with unsat_core and MaxSMT repair."""
    solver = z3.Solver()
    solver.set(unsat_core=True)
    zvars = _build_z3_vars(ir)

    clause_by_tag: dict[str, IRConstraint] = {}
    non_formal: list[CoreClause] = []

    for c in ir.constraints:
        if c.kind == "NON_FORMALIZABLE" or detect_non_formalizable(c.verbatim_quote):
            if c.kind == "NON_FORMALIZABLE":
                non_formal.append(_core_entry(c))
                continue
        expr = _compile_constraint(c, zvars)
        if expr is None:
            continue
        tag = f"RULE::{c.id}"
        clause_by_tag[tag] = c
        solver.assert_and_track(expr, z3.Bool(tag))

    scenario_tags: dict[str, tuple[str, int | bool]] = {}
    if scenario:
        for var_name, raw_val in scenario.items():
            if var_name not in zvars:
                raise ValueError(f"Scenario references unknown variable '{var_name}'")
            typ = ir.variables[var_name]
            if typ == "date_day" and isinstance(raw_val, str):
                typed_val: int | bool = iso_to_epoch_day(raw_val)
            else:
                typed_val = raw_val  # type: ignore[assignment]
            tag = f"SCENARIO::{var_name}"
            scenario_tags[tag] = (var_name, typed_val)
            solver.assert_and_track(zvars[var_name] == typed_val, z3.Bool(tag))

    res = solver.check()
    if res == z3.sat:
        witness = _extract_witness(solver.model(), ir, zvars)
        return ProofResult(
            status="SAT",
            deal_id=ir.deal_id,
            witness=witness,
            non_formalizable=non_formal,
            summary="Scenario satisfies all compiled contract constraints.",
        )

    if res == z3.unsat:
        raw_core = [str(b) for b in solver.unsat_core()]
        core_clauses: list[CoreClause] = []
        for t in raw_core:
            if t in clause_by_tag:
                core_clauses.append(_core_entry(clause_by_tag[t]))
            elif t in scenario_tags:
                vn, vv = scenario_tags[t]
                core_clauses.append(
                    CoreClause(
                        constraint_id=t,
                        label=f"Proposed scenario: {vn} = {vv}",
                        section_ref="USER_SCENARIO",
                        verbatim_quote=f"{vn} == {vv}",
                    )
                )

        repairs: list[dict[str, Any]] = []
        if compute_counterfactuals and scenario:
            repairs = _compute_maxsmt_repairs(ir, scenario)

        return ProofResult(
            status="UNSAT",
            deal_id=ir.deal_id,
            unsat_core=core_clauses,
            non_formalizable=non_formal,
            counterfactual_repairs=repairs,
            summary=f"Conflict proved UNSAT with minimal core of {len(core_clauses)} clause(s).",
        )

    return ProofResult(
        status="UNKNOWN",
        deal_id=ir.deal_id,
        non_formalizable=non_formal,
        summary="Z3 solver returned unknown.",
    )


def find_contract_contradictions(ir: ContractIR) -> ProofResult:
    """Zero-prompt drafting bug scanner: check if the contract itself is internally SAT."""
    return prove_scenario(ir, scenario=None, compute_counterfactuals=False)


def _compute_maxsmt_repairs(
    ir: ContractIR,
    scenario: dict[str, int | bool | str],
) -> list[dict[str, Any]]:
    """Use z3.Optimize() to find the minimum mathematical adjustment making the scenario SAT."""
    opt = z3.Optimize()
    zvars = _build_z3_vars(ir)

    for c in ir.constraints:
        expr = _compile_constraint(c, zvars)
        if expr is not None:
            opt.add(expr)

    # Minimize L1 distance from requested integer scenario inputs (or soft-match booleans)
    total_delta_terms: list[z3.ArithRef] = []
    target_ints: dict[str, int] = {}
    for var_name, raw_val in scenario.items():
        if var_name not in zvars:
            continue
        typ = ir.variables[var_name]
        if typ == "bool":
            opt.add_soft(zvars[var_name] == bool(raw_val), weight=1_000_000_000)
        else:
            val_int = iso_to_epoch_day(raw_val) if (typ == "date_day" and isinstance(raw_val, str)) else int(raw_val)
            target_ints[var_name] = val_int
            diff = z3.Int(f"_delta_{var_name}")
            opt.add(diff >= zvars[var_name] - val_int)
            opt.add(diff >= val_int - zvars[var_name])
            opt.add(diff >= 0)
            total_delta_terms.append(diff)

    if total_delta_terms:
        opt.minimize(z3.Sum(total_delta_terms))

    if opt.check() != z3.sat:
        return []

    model = opt.model()
    nearest = _extract_witness(model, ir, zvars)
    changes: dict[str, dict[str, Any]] = {}
    for var_name, orig in target_ints.items():
        new_raw = int(model.eval(zvars[var_name], model_completion=True).as_long())
        if new_raw != orig:
            typ = ir.variables[var_name]
            changes[var_name] = {
                "requested": epoch_day_to_iso(orig) if typ == "date_day" else orig,
                "nearest_valid": epoch_day_to_iso(new_raw) if typ == "date_day" else new_raw,
                "delta": new_raw - orig,
            }

    return [
        {
            "strategy": "MINIMUM_SCENARIO_ADJUSTMENT (z3.Optimize)",
            "adjustments": changes,
            "valid_witness": nearest,
        }
    ]


def build_itt_amendment1_ir() -> ContractIR:
    """Real ITT Amendment No. 1 IR INCLUDING §2.01(d) BNP Paribas all-or-nothing rule (ITT-19)!"""
    return ContractIR(
        deal_id="itt_2026_amendment1_z3",
        version=2,
        variables={
            "ext_initial": "int",
            "non_ext_initial": "int",
            "bnp_elections": "int",
            "directed_prepayment": "int",
            "wall_2028": "int",
            "non_ext_maturity_day": "date_day",
            "ext_maturity_day": "date_day",
            "election_deadline_day": "date_day",
        },
        constraints=[
            IRConstraint(
                id="itt_ext_initial",
                kind="EQUALITY",
                label="Extended Term Loans Initial Balance (Sch. 2.01)",
                section_ref="Am. 1 Ex. A, Sch. 2.01",
                verbatim_quote="$2,570,000,000.00",
                vars=["ext_initial"],
                constant=2_570_000_000,
            ),
            IRConstraint(
                id="itt_non_ext_initial",
                kind="EQUALITY",
                label="Non-Extended Term Loans Initial Balance (BNP Paribas)",
                section_ref="Am. 1 Ex. A, Sch. 2.01",
                verbatim_quote="$220,000,000.00",
                vars=["non_ext_initial"],
                constant=220_000_000,
            ),
            IRConstraint(
                id="itt_bnp_all_or_nothing",
                kind="ALL_OR_NOTHING",
                label="§2.01(d) All-or-Nothing Lender Election (Sole Holder BNP Paribas)",
                section_ref="Am. 1 Ex. A, §2.01(d) + Sch. 2.01",
                verbatim_quote="any Non-Extended Term Loan Lender may elect to extend the Maturity Date of all of its Non-Extended Term Loans",
                vars=["bnp_elections"],
                constant=220_000_000,
            ),
            IRConstraint(
                id="itt_prepay_nonneg",
                kind="LOWER_BOUND",
                label="Directed Voluntary Prepayment >= 0",
                section_ref="Am. 1 Ex. A, §2.05(a)",
                verbatim_quote="without any requirement to apply such prepayment ratably between Classes.",
                vars=["directed_prepayment"],
                constant=0,
            ),
            IRConstraint(
                id="itt_wall_conservation",
                kind="SUM_EQ",
                label="2028 Wall Conservation (wall + elections + prepay == $220M)",
                section_ref="Am. 1 Ex. A, §2.01(d) & §2.05(a)",
                verbatim_quote="Extended Term Loans and the Non-Extended Term Loans shall each be separate Classes of Loans.",
                vars=["wall_2028", "bnp_elections", "directed_prepayment"],
                constant=220_000_000,
            ),
            IRConstraint(
                id="itt_wall_nonneg",
                kind="LOWER_BOUND",
                label="Remaining 2028 Wall >= 0",
                section_ref="Am. 1 Ex. A, §2.05(a)",
                verbatim_quote="The Borrowers may elect to apply any prepayment under this Section 2.05(a)",
                vars=["wall_2028"],
                constant=0,
            ),
            IRConstraint(
                id="itt_non_ext_maturity",
                kind="EQUALITY",
                label="Non-Extended Maturity Date (2028-03-02)",
                section_ref="Am. 1 Ex. A, §1.01",
                verbatim_quote="March 2, 2028",
                vars=["non_ext_maturity_day"],
                constant=iso_to_epoch_day("2028-03-02"),
            ),
            IRConstraint(
                id="itt_ext_maturity",
                kind="EQUALITY",
                label="Extended Maturity Date (2030-07-30)",
                section_ref="Am. 1 Ex. A, §1.01",
                verbatim_quote="July 30, 2030",
                vars=["ext_maturity_day"],
                constant=iso_to_epoch_day("2030-07-30"),
            ),
            IRConstraint(
                id="itt_election_deadline",
                kind="EQUALITY",
                label="Election Deadline (2027-01-08)",
                section_ref="Am. 1 Ex. A, §2.01(d)",
                verbatim_quote="prior to 2:00 p.m. on January 8, 2027",
                vars=["election_deadline_day"],
                constant=iso_to_epoch_day("2027-01-08"),
            ),
            IRConstraint(
                id="itt_deadline_before_maturity",
                kind="DATE_BEFORE_OR_EQ",
                label="Election Deadline <= Non-Extended Maturity Date",
                section_ref="Am. 1 Ex. A, §2.01(d)",
                verbatim_quote="prior to 2:00 p.m. on January 8, 2027",
                vars=["election_deadline_day"],
                target_var="non_ext_maturity_day",
            ),
            IRConstraint(
                id="itt_borrower_acceptance_nonformal",
                kind="NON_FORMALIZABLE",
                label="Borrower Representative Written Acceptance Discretion",
                section_ref="Am. 1 Ex. A, §2.01(d)",
                verbatim_quote="accepted in writing by the Borrower Representative prior to such time",
            ),
        ],
    )


def audit_document_z3(doc: Any) -> dict[str, Any]:
    """Zero-prompt automated Z3 covenant extraction + internal contradiction audit on ANY doc."""
    from .auto_covenants import extract_covenants_from_document

    extracted = extract_covenants_from_document(doc)
    audit = find_contract_contradictions(extracted.ir)
    # If internally UNSAT (e.g. sublimit > aggregate cap), compute minimum repair via z3.Optimize!
    repairs: list[dict[str, Any]] = []
    if audit.status == "UNSAT" and extracted.ir.variables:
        repairs = _compute_ir_relaxation_repair(extracted.ir)
    return {
        "deal_id": extracted.deal_id,
        "has_v1_v2_deltas": extracted.has_v1_v2_deltas,
        "covenants": [c.model_dump() for c in extracted.covenants],
        "non_formalizable_clauses": extracted.non_formalizable_clauses,
        "ir": extracted.ir.model_dump(),
        "audit": {
            **audit.model_dump(),
            "counterfactual_repairs": repairs if repairs else audit.counterfactual_repairs,
        },
    }


def _compute_ir_relaxation_repair(ir: ContractIR) -> list[dict[str, Any]]:
    """When an amended contract is internally UNSAT, relax EQUALITY constants via z3.Optimize()."""
    opt = z3.Optimize()
    zvars = _build_z3_vars(ir)
    eq_targets: list[tuple[str, str, int]] = []
    for c in ir.constraints:
        if c.kind == "NON_FORMALIZABLE":
            continue
        if c.kind == "EQUALITY" and len(c.vars) == 1 and c.constant is not None:
            vname = c.vars[0]
            eq_targets.append((c.id, vname, c.constant))
            diff = z3.Int(f"_relax_{c.id}")
            opt.add(diff >= zvars[vname] - c.constant)
            opt.add(diff >= c.constant - zvars[vname])
            opt.add(diff >= 0)
            # Soft preference to preserve value unless forced to change for consistency
            opt.add_soft(diff == 0, weight=max(1, c.relaxation_cost))
            continue
        expr = _compile_constraint(c, zvars)
        if expr is not None:
            opt.add(expr)

    if opt.check() != z3.sat:
        return []

    model = opt.model()
    nearest = _extract_witness(model, ir, zvars)
    adjustments: dict[str, dict[str, Any]] = {}
    for _, vname, orig in eq_targets:
        new_val = int(model.eval(zvars[vname], model_completion=True).as_long())
        if new_val != orig:
            adjustments[vname] = {
                "requested": orig,
                "nearest_valid": new_val,
                "delta": new_val - orig,
            }
    return [
        {
            "strategy": "MINIMUM_DRAFTING_REPAIR (z3.Optimize)",
            "adjustments": adjustments,
            "valid_witness": nearest,
        }
    ]


def prove_dynamic_scenario(
    constraints_or_ir: ContractIR | dict[str, Any] | list[dict[str, Any]],
    proposed_values: dict[str, int | float | bool | str] | None = None,
) -> ProofResult:
    """Prove a user-proposed scenario against any dynamically compiled ContractIR.

    Note: for percentage variables ending in `_bps`, floats like `18` or `18.5` are
    automatically scaled to integer basis points (`1800`, `1850`) when passed via UI.
    Also relaxes EQUALITY constraints matching a user-proposed override variable so
    testing e.g. `billed_rate_bps=1800` against `rate_cap_bps=1200` checks the cap cleanly.
    """
    if isinstance(constraints_or_ir, ContractIR):
        ir = constraints_or_ir
    elif isinstance(constraints_or_ir, dict) and "constraints" in constraints_or_ir:
        ir = ContractIR(**constraints_or_ir)
    else:
        raw_list = list(constraints_or_ir)
        inferred_vars: dict[str, str] = {}
        typed_constraints = [IRConstraint(**c) for c in raw_list]
        for c in typed_constraints:
            for v in c.vars:
                inferred_vars.setdefault(v, "int")
            if c.target_var:
                inferred_vars.setdefault(c.target_var, "int")
        ir = ContractIR(deal_id="dynamic_contract", version=2, variables=inferred_vars, constraints=typed_constraints)

    scenario: dict[str, int | bool | str] = {}
    for k, v in (proposed_values or {}).items():
        if k not in ir.variables:
            continue
        if isinstance(v, float):
            scenario[k] = int(round(v * 100)) if k.endswith("_bps") else int(round(v))
        elif k.endswith("_bps") and isinstance(v, int) and 0 < v <= 100:
            # Handle percentage input like 18 -> 1800 bps cleanly
            scenario[k] = v * 100
        else:
            scenario[k] = v

    # Keep relational invariants hard while relaxing exact EQUALITY constraints for overridden vars
    override_keys = set(scenario.keys())
    effective_constraints = [
        c for c in ir.constraints
        if not (c.kind == "EQUALITY" and len(c.vars) == 1 and c.vars[0] in override_keys)
    ]
    effective_ir = ContractIR(
        deal_id=ir.deal_id,
        version=ir.version,
        variables=ir.variables,
        constraints=effective_constraints,
    )
    return prove_scenario(effective_ir, scenario=scenario or None, compute_counterfactuals=True)
