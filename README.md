> *"RedlineVM verifies quote provenance, redline view integrity (deleted vs. active text), and deterministic Decimal arithmetic—not legal interpretation or enforceability. Not legal advice."*

# RedlineVM v1.0 — Neuro-Symbolic Contract Compiler & Stealth-Risk Engine

Open-source (MIT) dual-stack contract compiler combining **silent-edit 2-doc diffing**, **raw PDF vector geometry**, **zero-LLM Z3 formal covenant proofs**, **native Word `.docx` margin-comment export**, and **append-only `@iqidis/blackboard-mcp` (`v0.2.4`) memory mutation** in one deterministic engine.

- **Browser/Node TypeScript Core (`packages/core`):** Instant local `<50ms` parsing for SEC `.htm` **and** OOXML `.docx` Track Changes (`fflate` + `htmlparser2`), `SpanGate` SHA-256 verification, `DecimalVM` (Pratt, precision 34), `AmendmentDAG`, and in-browser Audit Receipt Verifier.
- **Python Formal-Methods Engine (`services/engine` — Live at https://redlinevm-engine.vercel.app):**
  - **Pillar 1 — Dual-Mode Redline & Silent-Edit Reconstruction:** `PyMuPDF` vector-geometry PDF redlines (`89p Autodesk PDF: 143 DEL / 317 INS`), native OOXML `.docx` Track Changes, **Clean-vs-Clean 2-Doc Silent-Edit Comparator** (`/compare`), and pure-`lxml` **Word Margin-Comment Annotator** (`/annotate-docx`).
  - **Pillar 2 — Stealth Blast-Radius Engine:** `NetworkX` definition symbol graph + cross-reference ripples + deterministic legal-shift classifier (`MUTUALLY_EXCLUSIVE`, `OBLIGATION_TIGHTENED`, `OBLIGATION_LOOSENED`, `COSMETIC_NOISE`).
  - **Pillar 3 — Universal Zero-LLM Covenant Compiler & Z3 Prover:** Auto-extracts dollar caps, sublimits, fee/interest ceilings, notice/cure windows, and `NON_FORMALIZABLE` prose from any uploaded document; executes `z3-solver` contradiction scans, minimal `unsat_core()`, and `z3.Optimize()` counterfactual repairs (`/prove/dynamic`).
  - **Pillar 4 — Native `@iqidis/blackboard-mcp@0.2.4` Mutator, FastAPI & MCP:** Append-only amendment mutation preserving full history (`superseded` + `disputed/stale_cascade` + targeted `open` signals + `75%` warm saved in `2.06ms`), 8 MCP tools, and unified CLI (`python -m redline_engine.cli`).

## Deterministic Systems Benchmark (`0` LLM Calls — [systems_benchmark.json](artifacts/systems_benchmark.json))

| Suite | Result | Latency | Notes |
|---|---|---:|---|
| **Redline Integrity** | **`4/4` fixtures** | — | Autodesk 89p PDF (`143 DEL / 317 INS`), SaaS MSA `.docx`, Lease `.docx`, 2-Doc Silent-Edit Diff |
| **Z3 Formal Prover & MaxSMT** | **`12/12` proofs** | `192.74 ms` | ITT-19 BNP all-or-nothing, SaaS `$1M > $500K` drafting bug, Lease `18% vs 12%` cap, synthetic sublimit |
| **`@iqidis/blackboard-mcp@0.2.4`** | **`75.0%` warm saved** | `2.06 ms` | 24-entry Autodesk v1 blackboard, valid v0.2.4 schema enums, append-only history preserved |
| **Annotated `.docx` Export** | **`3` Word comments** | `7.3 ms` | Valid `word/comments.xml` + `commentRangeStart/End` + `commentReference` round-trip |

### Real-World Presets (`examples/`)
- **`saas_msa_redline.docx`** — Counterparty cuts liability cap `$5,000,000 → $500,000` while `$1,000,000` data-breach sublimit stays untouched (auto Z3 `UNSAT` + repair) + stealth edit to `"Confidential Information"`.
- **`lease_fee_amendment.docx`** — Late-fee interest ceiling drops `21% → 12%`, cure period `30 → 10` days (`18%` charge proves Z3 `UNSAT` → `12%` repair).
- **`saas_msa_v1_clean.docx` vs `saas_msa_v2_clean.docx`** — Track Changes stripped; 2-Doc Silent-Edit Diff catches every hidden edit automatically.
- **`autodesk_v1_blackboard.json`** — 24-entry valid `@iqidis/blackboard-mcp@0.2.4` `state.json` ready to mutate and download.

```text
[ INPUT: Flattened Redline PDF | Word .docx | Clean v1 + v2 Pair | SEC .htm ]
                                      │
         ┌────────────────────────────┴────────────────────────────┐
         ▼                                                         ▼
  TS Core (packages/core — <50ms local)            Python Engine (services/engine)
  • .htm & .docx Parser (fflate + xml)             • PyMuPDF Vector-Overlap + 2-Doc Diff
  • SHA-256 SpanGate & Receipt Verifier            • Auto-Covenant Extractor + z3-solver
  • DecimalVM (Pratt, precision 34)                • Native Word Margin-Comment .docx Export
  • AmendmentDAG Override/Stale Engine             • @iqidis/blackboard-mcp v0.2.4 Mutator + MCP
         └────────────────────────────┬────────────────────────────┘
                                      ▼
 [ Web Studio (apps/studio) · Annotated .docx · Audit Brief .html · CLI · FastAPI · MCP ]
```

## Live Hook Experiment (`gemini-3.8-flash`)

Recorded verbatim in [hook_experiment.json](artifacts/hook_experiment.json) (`2026-12-21T16:14:58.376Z`):

- **Input (real tag-stripped Autodesk `Immaterial Subsidiary` fusion):**
  > `“Immaterial Subsidiary” means any Subsidiary of the Borrower having assets with a book value of $200,000,000 or lessthat is not a Significant Subsidiary.`
- **Verbatim `gemini-3.8-flash` reply:**
  > *"Under this agreement, the Immaterial Subsidiary threshold is having assets with a book value of $200,000,000 or less, provided the entity is not a Significant Subsidiary."*
- **Ground truth:** The June 15, 2026 amendment **strikes** `$200,000,000 or less` and replaces it with `that is not a Significant Subsidiary`. There is **no** `$200,000,000` threshold in the active amended agreement.

## Live 2×2 Ablation & External Comparison (`18` Run Files, `6` Cells)

> **Case-study disclaimer:** 2-deal case study across ITT Inc. and Autodesk, Inc. (`40` frozen self-authored binary criteria; `20` blind-peer slots in [eval/criteria.json](eval/criteria.json) remain open/`PENDING_PEER` for independent community runs). **NOT** a general legal benchmark.
>
> **Input-format note:** Controlled 2×2 cells ran via `@google/genai` on `gemini-3.5-flash-lite` (`2` trials each, `80` graded items/cell) using raw HTML vs. `RedlineVM`-parsed excerpts under an identical prompt. External UI rows (`irys_web`, `frontier_chat`) ran `1` trial (`40` items) against **printed PDFs** (`export_pdfs/*.pdf`, created via headless Edge with `print-color-adjust: exact` / Background graphics ON so red strikethrough & blue double-underline stayed visible; `itt_am1.pdf` stripped remote `<img>` tags and converted white OCR overlay text to `#000000`). UI chats do not report token counts (`0` = N/A). Re-score offline anytime with `npx tsx eval/score.ts`.

| Cell | Model | Trials | Graded | Correct | Abstained | Wrong | Gate Rej. | Repairs | Accuracy (all) | Accuracy (answered) | LAB-AA Zero-Halluc. Deal Pass | In Tokens | Out Tokens |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `plainText__gateOff` | `gemini-3.5-flash-lite` | 2 | 80 | 68 | 10 | 2 | 0 | 0 | 85.00% | 97.14% | 50.00% | 17,304 | 8,846 |
| `plainText__gateOn` | `gemini-3.5-flash-lite` | 2 | 80 | 58 | 22 | 0 | 25 | 4 | 72.50% | **100.00%** | **100.00%** | 34,702 | 12,454 |
| `redlineParsed__gateOff` | `gemini-3.5-flash-lite` | 2 | 80 | 74 | 4 | 2 | 0 | 0 | **92.50%** | 97.37% | 50.00% | 18,430 | 8,790 |
| `redlineParsed__gateOn` | `gemini-3.5-flash-lite` | 2 | 80 | 64 | 16 | 0 | 21 | 4 | 80.00% | **100.00%** | **100.00%** | 36,270 | 12,277 |
| `irys_web` | `irys-web-trial (2026-12-21)` | 1 | 40 | 39 | 0 | 1* | 0 | 0 | 97.50% | 97.50% | **100.00%** | N/A | N/A |
| `frontier_chat` | `claude-web` | 1 | 40 | 39 | 1* | 0 | 0 | 0 | 97.50% | **100.00%** | **100.00%** | N/A | N/A |

*\*On `ITT-20` (non-material HTML structure check), both UIs saw the re-printed `itt_am1.pdf` (remote `<img>` stripped, white OCR made black): `irys_web` answered `FALSE` (counted wrong verbatim per strict rubric), while `claude-web` properly `ABSTAIN`ed noting a browser re-print cannot prove what the original HTML embeds. Both scored `39/39` on every material legal, numeric, and redline criterion.*

**Key empirical takeaways (wins *and* honest losses):**
- **Redline parsing adds +7.5 pp recall** in both gate modes (`85.00% → 92.50%` Gate OFF; `72.50% → 80.00%` Gate ON) and cuts abstentions by **60%** (`10 → 4` Gate OFF) for `+6.5%` input tokens.
- **Deterministic Gate ON eliminates wrong answers (`2 → 0`)** on `gemini-3.5-flash-lite` — catching the deleted-clause hallucination on `ADSK-05` in `plainText__gateOff` (both trials claimed the stricken `$200,000,000` test was active), triggering `DELETED_IN_AMENDED` on `ADSK-01`, and catching a corrupted quote (`"certain of натуральные Existing Lenders"`) in `redlineParsed__gateOn_autodesk_trial1.json`.
- **Where Irys Web & Claude outperformed RedlineVM:** On `ITT-19`, **both** Irys Web and Claude flagged a real legal constraint under §2.01(d) (*"may elect to extend the Maturity Date of **all** of its Non-Extended Term Loans"*) — meaning BNP Paribas (sole holder of `$220M`) cannot partially extend `$100M` without assigning loans, which RedlineVM's continuous `$0–$220M` slider simplifies. Claude also noted the `2:00 p.m. Eastern time (§1.05)` / 6-month extension cap (`ITT-14`) and preceding-Business-Day proviso (`ITT-05`).
- **What RedlineVM uniquely provides:** Direct SEC EDGAR `.htm` ingestion (no manual print-to-PDF), offline `DecimalVM` compilation in Node CLI & browser, `98.88%` clean-base oracle verification, and SHA-256 Audit Receipts that catch 1-byte tampers (`scripts/cli.ts verify-receipt`).
- **Honest costs & false rejections:** Gate ON repair retries doubled input tokens (`18,430 → 36,270` on `redlineParsed`) and dropped raw accuracy by `12.5 pp` (`92.50% → 80.00%`) due to fail-closed abstentions on `DecimalVM` syntax mismatches, table-cell ellipsis spacing, and prompt-metadata quotes. See [artifacts/FAILURE_LEDGER.md](artifacts/FAILURE_LEDGER.md).

## What Is Verified Offline (`npm run verify`)

Every figure below reproduces offline from committed SEC filings under `filings/` and `artifacts/`:

- **ITT Inc. (`base_20260218.htm` + `amendment1_20261203.htm`):**
  - Feb 18, 2026 base agreement (`EX-1.1`, `exhibit11_delayeddrawterml.htm`): Closing Date Term Commitments `$2,875,000,000`; `Maturity Date` defined dynamically as *"two years after the Specified Acquisition Consummation Date"*.
  - Dec 3, 2026 Amendment No. 1 (`EX-10.1`, `exhibit101_amendmentxno1.htm`): Schedule 2.01 outstanding Term Loans `$2,790,000,000` (`$2,570,000,000` Extended due **July 30, 2030** + `$220,000,000` Non-Extended due **March 2, 2028**, solely BNP Paribas).
  - §2.01(d) election cutoff: **2:00 p.m. on January 8, 2027** (requires irrevocable written notice *and* Borrower Representative written acceptance).
  - §2.05(a) directed voluntary prepayment: permits non-ratable prepayment across Classes (reaches `$0` March 2, 2028 wall under `100M` elections + `120M` directed prepayment; `+880` calendar days runway gained).
- **Autodesk, Inc. (`amendment1_redline_20260615.htm` + `base_clean_20250508.htm`):**
  - **Objective Clean-Base Oracle ([autodesk_oracle_diff.json](artifacts/autodesk_oracle_diff.json)):** Parsed June 15, 2026 redline `baseText` matches the clean May 8, 2025 Credit Agreement (`0000769397-25-000063`, `autodesk-revolvingcreditag.htm`) at **`98.8755%`** exact monotonic token recall (`40,623 / 41,085` tokens; `98.1303%` precision; `7/7` section checks green). Remaining hunks are pagination/TOC numbers (`69`), whitespace boundaries (`139`), and minor formatting/heading case diffs (`183`).
  - **Inline-blue audit:** All `8` non-whitespace bare `<font style="color: blue">` nodes audited against clean May 8, 2025 base (`1` genuine `e`→`i` replacement in §2.07(i), `7` redundant strike+reinsert `)` pairs, `0` unexplained false positives).
  - Eliminates fused plain-text artifacts: `U.S. $1,500,000,0002,000,000,000`, `or lessthat is not a Significant Subsidiary`, and TOC `1821`.
  - Facility Fee (§2.03(a) / §2.12(b), actual/360) across assumed rating tiers `0.050%`–`0.125%`: at `0.100%` (Level 4, `ASSUMED_RATING`), 365-day fee moves from `$1,520,833.33` (`$1.5B` base, `STALE` in v2) to `$2,027,777.78` (`$2.0B` amended), with `+$500,000` nominal annual lift on `+$500M`.
  - Live `SpanGate` trap rejects citing stricken `$1,500,000,000` inside `view="amended"`.
- **Viskase Companies (`amendment7_oracle_20260416.htm` — Generalization Stress Test):**
  - EDGAR Exhibit 10.1 (`0001104659-26-046064`) promises Exhibit A-2 in recitals but omits it after page 168 of Exhibit A-1, so `tokenDiffAvailable` is `false` and no match percentage is fabricated ([viskase_oracle_diff.json](artifacts/viskase_oracle_diff.json)). Exhibit A-1 structural/partition invariants (`28,259` segments) pass cleanly.

## Studio Upgrades & Offline CLI

- **Studio UI (`apps/studio/`):**
  - **ITT Inc. & Autodesk Workbenches:** Live `@redlinevm/core` compiler with interactive SVG DAG, Cryptographic Span Inspector, and **1-click Export Audit Receipt (`.json`)**.
  - **Amendment Blast-Radius Diff:** Structured `OVERRIDDEN`, `INVALIDATED (STALE)`, and `NEW CONSTRAINTS / DEADLINES` table across versions.
  - **Live Redline Sandbox:** Paste raw SEC redline HTML (or click 3 real Autodesk/Viskase presets) to compare **Plain-Text Fetch** (fused strings highlighted), **Reconstructed Base**, and **Active Amended** with byte offsets and SHA-256 hashes.
  - **Oracle & Ablation:** Displays the verified `98.88%` Autodesk oracle, Viskase stress test, `gemini-3.8-flash` hook proof, and live `gemini-3.5-flash-lite` 2×2 matrix.
  - **Live Python Engine API (Vercel Hobby):** https://redlinevm-engine.vercel.app (`/health`, `/reconstruct`, `/blast-radius`, `/prove`, `/contradictions`, `/blackboard/tombstone`).
- **Offline CLI (`scripts/cli.ts`):**
  ```bash
  npx tsx scripts/cli.ts parse filings/autodesk/amendment1_redline_20260615.htm
  npx tsx scripts/cli.ts verify-receipt receipt.json filings/autodesk/amendment1_redline_20260615.htm
  ```

## Prior-Art Credit

- **Commercial textual/inline amendment tools:** Ask iManage, Aavenir Atlas, Clausehopper.
- **Open-source staleness/verification peers:** `legendary-mcp`, `robo-cortex` (file-hash staleness applied to codebases), FinBalance (`arXiv:2606.15949`).

## Commands

```bash
npm install
npm run verify                  # strict tsc + vitest (31/31) + offline deals + oracles + eval/score.ts
npm run build                   # regenerates studio-bundle.ts (with live scores) + builds apps/studio/dist
npm run inspect                 # regenerates artifacts/inspect_report.txt from filings/
npx tsx eval/score.ts           # reprints the Markdown ablation table offline from artifacts/runs/
npx tsx eval/run-ablation.ts --import <path>   # imports manual Irys Web / Frontier Chat JSON results
```
