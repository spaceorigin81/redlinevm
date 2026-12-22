"""Builds verifiable Contract-IR training examples with ground-truth Z3 boundary probes."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from redline_engine.z3_prover import iso_to_epoch_day


@dataclass(frozen=True)
class BoundaryProbe:
    """Single known edge-case scenario and its required solver status."""

    name: str
    scenario: dict[str, Any]
    expected_status: str  # "SAT" | "UNSAT"


@dataclass(frozen=True)
class RLVRTrainingExample:
    example_id: str
    source: str
    base_text: str
    amended_text: str
    prompt: str
    boundary_probes: list[BoundaryProbe] = field(default_factory=list)


def build_seed_dataset() -> list[RLVRTrainingExample]:
    """Return real + programmatic-perturbation seed examples for RLVR verification."""
    return [
        RLVRTrainingExample(
            example_id="itt_bnp_all_or_nothing_01",
            source="SEC EDGAR ITT Amendment No. 1 (§2.01(d) + Schedule 2.01)",
            base_text="The Term Commitments of all of the Lenders on the Closing Date equal $2,875,000,000.",
            amended_text=(
                "Extended Term Loans $2,570,000,000.00. "
                "BNP Paribas $220,000,000.00. any Non-Extended Term Loan Lender may elect to extend "
                "the Maturity Date of all of its Non-Extended Term Loans prior to 2:00 p.m. on January 8, 2027 "
                "accepted in writing by the Borrower Representative prior to such time. "
                "Extended Term Loans and the Non-Extended Term Loans shall each be separate Classes of Loans. "
                "March 2, 2028. July 30, 2030. "
                "The Borrowers may elect to apply any prepayment under this Section 2.05(a) "
                "without any requirement to apply such prepayment ratably between Classes."
            ),
            prompt="Compile the BNP Paribas all-or-nothing extension rule and 2028 wall conservation into ContractIR.",
            boundary_probes=[
                BoundaryProbe(
                    name="partial_extension_100m_unsat",
                    scenario={"bnp_elections": 100_000_000, "directed_prepayment": 120_000_000, "wall_2028": 0},
                    expected_status="UNSAT",
                ),
                BoundaryProbe(
                    name="zero_extension_full_prepay_sat",
                    scenario={"bnp_elections": 0, "directed_prepayment": 220_000_000, "wall_2028": 0},
                    expected_status="SAT",
                ),
                BoundaryProbe(
                    name="full_extension_220m_sat",
                    scenario={"bnp_elections": 220_000_000, "directed_prepayment": 0, "wall_2028": 0},
                    expected_status="SAT",
                ),
                BoundaryProbe(
                    name="over_prepay_unsat",
                    scenario={"bnp_elections": 0, "directed_prepayment": 220_000_001, "wall_2028": 0},
                    expected_status="UNSAT",
                ),
            ],
        ),
        RLVRTrainingExample(
            example_id="autodesk_sublimit_cap_01",
            source="SEC EDGAR Autodesk Amendment No. 1 (§1.01 Commitment + Matterhorn Sublimit)",
            base_text="U.S. $1,500,000,000. book value of $200,000,000 or less.",
            amended_text=(
                "U.S. $2,000,000,000. Matterhorn Certain Funds Sublimit means $1,000,000,000. "
                "The Matterhorn Certain Funds Sublimit is part of, and not in addition to, the Commitments. "
                "Immaterial Subsidiary means any Subsidiary that is not a Significant Subsidiary."
            ),
            prompt="Compile the aggregate Commitment cap and Matterhorn Certain Funds Sublimit into ContractIR.",
            boundary_probes=[
                BoundaryProbe(
                    name="sublimit_at_cap_1b_sat",
                    scenario={"commitment_cap": 2_000_000_000, "sublimit_draw": 1_000_000_000},
                    expected_status="SAT",
                ),
                BoundaryProbe(
                    name="sublimit_over_by_1_unsat",
                    scenario={"commitment_cap": 2_000_000_000, "sublimit_draw": 1_000_000_001},
                    expected_status="UNSAT",
                ),
            ],
        ),
        RLVRTrainingExample(
            example_id="synthetic_notice_deadline_01",
            source="Programmatic perturbation (SaaS/lease notice deadline)",
            base_text="Tenant must give notice on or before 2027-03-01 prior to expiration on 2027-06-01.",
            amended_text="Tenant must give notice on or before 2027-02-01 prior to expiration on 2027-06-01.",
            prompt="Compile the notice deadline bound into ContractIR using epoch days.",
            boundary_probes=[
                BoundaryProbe(
                    name="deadline_exact_sat",
                    scenario={"notice_day": iso_to_epoch_day("2027-02-01")},
                    expected_status="SAT",
                ),
                BoundaryProbe(
                    name="deadline_plus_1_day_unsat",
                    scenario={"notice_day": iso_to_epoch_day("2027-02-02")},
                    expected_status="UNSAT",
                ),
            ],
        ),
    ]
