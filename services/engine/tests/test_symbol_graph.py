"""Tests for ContractSymbolGraph multi-hop silent blast-radius tracing."""

from __future__ import annotations

from redline_engine.symbol_graph import build_symbol_graph

SAMPLE_CREDIT_TEXT = """
SECTION 1.01. Defined Terms.
"Immaterial Subsidiary" means any Subsidiary that is not a Significant Subsidiary.
"Material Adverse Effect" means a material adverse effect on the Borrower.

SECTION 5.03. Affirmative Covenants.
The Borrower shall cause each Subsidiary (other than an Immaterial Subsidiary) to maintain insurance.

SECTION 6.01. Events of Default.
Any Subsidiary (other than an Immaterial Subsidiary) fails to pay debt when due.
Cross-reference: see Section 5.03(b) for cure obligations.

SECTION 7.02. Remedies.
Upon an Event of Default described in Section 6.01, the Agent may accelerate all Loans.
"""


def test_symbol_graph_traces_1hop_and_2hop_blast_radius() -> None:
    sg = build_symbol_graph(SAMPLE_CREDIT_TEXT)
    report = sg.trace_blast_radius("Immaterial Subsidiary", max_hops=2)

    assert "TERM:Immaterial Subsidiary" in report.seed_symbols
    hop1_ids = {h.target_id for h in report.direct_hits_1hop}
    hop2_ids = {h.target_id for h in report.indirect_hits_2hop}

    # Unmarked downstream covenants referencing Immaterial Subsidiary MUST appear at hop 1
    assert "SEC:5.03" in hop1_ids
    assert "SEC:6.01" in hop1_ids

    # Section 7.02 references Section 6.01 -> 2-hop indirect ripple!
    assert "SEC:7.02" in hop2_ids
