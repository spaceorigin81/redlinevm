# RedlineVM Failure Ledger

This ledger tracks real empirical defects, EDGAR filing anomalies, live LLM extraction errors, and **cases where RedlineVM itself loses or false-rejects**—never hidden.

> **Status:** Live `gemini-3.8-flash` hook experiment ([hook_experiment.json](hook_experiment.json)) and 16-call `gemini-3.5-flash-lite` 2×2 ablation (`artifacts/runs/`) complete (`40` locked self-authored criteria × `2` trials; `20` blind-peer slots open/`PENDING_PEER`). Manual `Irys Web` and `Frontier Chat` external runs are not yet imported.

---

## Part A — Real Filing & Parser Limitations Observed

### 1. Missing Clean Oracle — Viskase Exhibit A-2 Omitted on SEC EDGAR
- **Category:** Oracle Gap (External Filing Omission)
- **Filing:** `filings/viskase/amendment7_oracle_20260416.htm` (`0001104659-26-046064-index.html`)
- **What happened:** The Seventh Amendment recitals (byte offset `5216`) state *"Exhibit A-2 attached hereto sets forth a clean copy..."*, yet SEC EDGAR Exhibit 10.1 ends at page 168 of **Exhibit A-1** (`[Remainder of Page is Intentionally Blank] 168`), and neither the Q1 2026 nor Q2 2026 Form 10-Q attaches Exhibit A-2.
- **Impact:** RedlineVM cannot run an objective token-level diff against the lawyers' clean Exhibit A-2 copy. Rather than fabricating a score, `artifacts/viskase_oracle_diff.json` records `oracleStatus: "EXHIBIT_A2_OMITTED_BY_FILER_IN_EDGAR_EX10_1"` and `tokenDiffAvailable: false`, while running Exhibit A-1 structural/partition invariants.

### 2. Per-Document Legend Dependency (Counsel Color Anomaly)
- **Category:** Redline Parser Edge Case
- **Filing:** `filings/viskase/amendment7_oracle_20260416.htm` (offset `286190`)
- **What happened:** Clause label `(ix)` uses `<FONT STYLE="text-decoration: underline double; color: RED">(ix)</FONT>`. Elsewhere, 18 bare `<FONT STYLE="color: red">` nodes wrap stray commas/periods without `<strike>`, while 5 bare `<FONT STYLE="color: blue">` nodes in Viskase and 8 in Autodesk wrap genuine replacements without double-underline.
- **Impact:** RedlineVM requires explicit, inspected per-document configs in `packages/core/src/legends.ts`. Applying `AUTODESK_LEGEND` or `VISKASE_LEGEND` blindly to an unseen law firm's redline HTML can misclassify bare colored tokens.

### 3. White-Font OCR Overlay in ITT Amendment No. 1
- **Category:** Extraction Risk (Source Document Quality)
- **Filing:** `filings/itt/amendment1_20261203.htm`
- **What happened:** Exhibit 10.1 embeds 177 scanned JPG page images (`<img>`) overlaid with hidden searchable OCR text (`<font style="color: white">`). OCR artifacts include doubled spaces (`"Exhibit  A"`) and line-wrap hyphens (`"Non- Extended"`).
- **Impact:** Exact substring anchors work cleanly for the verified clauses, but byte-verified quotes drawn from OCR text can inherit subtle spacing or hyphenation artifacts compared to the scanned JPG image. Human review of scanned terms remains mandatory.

### 4. Non-Verbatim Baseline Date & Commitment vs. Outstanding Balance (ITT)
- **Category:** Domain Modeling Nuance
- **Filing:** `filings/itt/base_20260218.htm` (tagged `EX-1.1` in EDGAR rather than `EX-10.1`)
- **What happened:** The Feb 18, 2026 base agreement lists Closing Date Term Commitments of **$2,875,000,000** (`$2,375M` Specified Acquisition + `$500M` Target Note Redemption) and defines `Maturity Date` dynamically as *"two years after the Specified Acquisition Consummation Date"* (no literal `"March 2, 2028"`). By Dec 3, 2026 (Amendment No. 1, Schedule 2.01), outstanding Term Loans total **$2,790,000,000** (`$2,570M` Extended + `$220M` Non-Extended held solely by BNP Paribas).
- **Impact:** RedlineVM models both nodes honestly rather than claiming `"March 2, 2028"` appears verbatim in the Feb 18, 2026 filing.

---

## Part B — Real Live LLM Extraction Errors (`artifacts/hook_experiment.json` & `artifacts/runs/`)

### 5. Live Fused-Redline Hallucination — `gemini-3.8-flash` Hook Experiment
- **File:** `artifacts/hook_experiment.json` (`2026-12-21T16:14:58.376Z`)
- **Input:** `“Immaterial Subsidiary” means any Subsidiary of the Borrower having assets with a book value of $200,000,000 or lessthat is not a Significant Subsidiary.`
- **Output (verbatim):** *"Under this agreement, the Immaterial Subsidiary threshold is having assets with a book value of $200,000,000 or less, provided the entity is not a Significant Subsidiary."*
- **Impact:** Stripping `<strike>` vs double-underline caused `gemini-3.8-flash` to combine the **deleted** `$200,000,000` test with the **inserted** `Significant Subsidiary` test.

### 6. Deleted-Clause Hallucination in `plainText__gateOff` (`ADSK-05`, 2/2 Trials)
- **Files:** `artifacts/runs/plainText__gateOff_autodesk_trial1.json`, `plainText__gateOff_autodesk_trial2.json`
- **What happened:** On `ADSK-05` (*"In the amended June 15, 2026 agreement, is an Immaterial Subsidiary defined by a '$200,000,000 or less' asset book value threshold?"*), `gemini-3.5-flash-lite` answered **`true`** (wrong, material hallucination) on **both** trials when fed tag-stripped plain text with Gate OFF.
- **With RedlineVM:** `redlineParsed__gateOff` answered **`false`** (correct) on both trials; `plainText__gateOn` caught and blocked the deleted-clause leak (`0` wrong answers).

### 7. Corrupted Multilingual Token in Generated Quote (`redlineParsed__gateOn_autodesk_trial1.json`)
- **File:** `artifacts/runs/redlineParsed__gateOn_autodesk_trial1.json` (`ADSK-04`)
- **What happened:** `gemini-3.5-flash-lite` emitted `"certain of натуральные Existing Lenders shall provide $500,000,000 in..."` — injecting a spurious Cyrillic word (`натуральные`) into a supposed verbatim SEC quote.
- **Outcome:** Deterministic `SpanGate` rejected the quote immediately (`SPAN_GATE_NOT_FOUND`), triggering repair.

### 8. Wrong Answer Backed by a Real Verbatim Quote (Semantic Anchoring Failure!)
- **Files:** `artifacts/runs/redlineParsed__gateOff_itt_trial1.json`, `redlineParsed__gateOff_itt_trial2.json` (`ITT-01`)
- **What happened:** Asked whether initial Closing Date Term Commitments equal `$2,875,000,000`, `gemini-3.5-flash-lite` answered **`false`** on both trials while quoting the **genuinely verbatim** sentence for *Specified Acquisition Term Commitments* (`$2,375,000,000`) instead of total *Term Commitments* (`$2,875,000,000`).
- **Critical honesty lesson:** **A byte-verified quote can still answer the wrong question.** `SpanGate` proves the substring exists untouched in the cited view; it does *not* prove semantic entailment between the user's question and the selected sub-definition.

---

## Part C — Real Cases Where RedlineVM Failed / False-Rejected (Honest Losses)

### 9. Over-Strict `DecimalVM` Syntax & Rounding False Rejections (`ADSK-15/16/17`, `ITT-10/13/19`)
- **Files:** `plainText__gateOn_autodesk_trial1.json`, `redlineParsed__gateOn_autodesk_trial1.json`, `redlineParsed__gateOn_itt_trial1.json`, `redlineParsed__gateOn_itt_trial2.json`
- **What happened:**
  - On `ADSK-15`/`ADSK-16`, the model emitted valid math (`2000000000 * 0.001 * (365 / 360)`) returning `2027777.777777777777777777777777778`, which failed strict equality against rounded `2027777.78` because it omitted `round(..., 2)`.
  - On `ITT-13`, the model guessed `DateDiff(...)` and `2030-07-30 - 2028-03-02` (which `DecimalVM` evaluated as arithmetic subtraction = `-40`!) instead of `days_between('2028-03-02', '2030-07-30')`.
  - On `ITT-10`/`ITT-19`, it included `=` in formulas, and on `ADSK-17` it wrote comma-formatted numbers.
- **Impact:** Contributed to dropping `redlineParsed` raw accuracy from **`92.50%` (Gate OFF) → `80.00%` (Gate ON)** (`-12.5 pp`) because our prompt omitted `DecimalVM`'s exact DSL syntax.

### 10. Table-Cell Ellipsis & Prompt-Metadata False Rejections (`ITT-07/08/09`, `ADSK-19`)
- **What happened:** On Schedule 2.01 (`ITT-07/08/09`), the model summarized tabular columns using `...` (`"Total Extended Term Loans $2,570,000,000.00 ..."`), which `SpanGate` rejected as non-contiguous. On `ADSK-19`, the model correctly answered `false` but quoted the prompt's own `REDLINE LEGEND` summary line instead of raw filing HTML text, so `SpanGate` forced abstention.

### 11. 2× Token Cost Penalty for Fail-Closed Gate ON
- **Measured tokens (`gemini-3.5-flash-lite`, 2 trials × 2 deals):**
  - `redlineParsed__gateOff`: `18,430` in / `8,790` out
  - `redlineParsed__gateOn`: `36,270` in / `12,277` out (**`+96.8%` input tokens**, **`+39.7%` output tokens**)
- **Takeaway:** Deterministic gating achieved `100.00%` answered accuracy and `100.00%` LAB-AA zero-hallucination deal pass, **but at ~2× token cost** and lower recall until the prompt specifies exact DSL syntax and tabular citation rules.

### 12. External Comparison Slots Pending (`irys_web`, `frontier_chat`)
- Commercial legal-AI tools and frontier chat UIs may outperform RedlineVM's rule-based pipeline on broad legal synthesis, cross-clause reasoning, and unparsed PDFs. Once manual `Irys Web` and `Frontier Chat` results are imported into `artifacts/runs/`, their exact comparison rows and wins will be recorded here without spin.
