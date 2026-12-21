import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { Parser } from "htmlparser2";

const SEC_USER_AGENT = "RedlineVM-Research skandhavs2007@gmail.com";
const SEC_ORIGIN = "https://www.sec.gov";
const REQUEST_DELAY_MS = 300;

interface IndexRow {
  seq: string;
  description: string;
  document: string;
  href: string | null;
  type: string;
  size: string;
}

interface ManifestEntry {
  docId: string;
  relativePath: string;
  sourceUrl: string;
  indexUrl?: string;
  discoveredRow?: IndexRow;
  allIndexRows?: IndexRow[];
  httpStatus: number;
  contentType: string | null;
  byteLength: number;
  sha256: string;
}

interface Manifest {
  fetchedAtUtc: string;
  userAgent: string;
  filings: Record<string, ManifestEntry>;
}

const ROOT_DIR = process.cwd();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sha256Hex(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

function resolveSecHref(rawHref: string, baseUrl: string): string {
  const trimmed = rawHref.trim();
  const ixPrefix = "/ix?doc=";
  if (trimmed.startsWith(ixPrefix)) {
    const docPath = trimmed.slice(ixPrefix.length);
    return new URL(docPath, SEC_ORIGIN).toString();
  }
  return new URL(trimmed, baseUrl).toString();
}

function parseEdgarIndexRows(indexHtml: string): IndexRow[] {
  const rows: IndexRow[] = [];
  let inTr = false;
  let inTd = false;
  let cells: Array<{ text: string; href: string | null }> = [];
  let currentText = "";
  let currentHref: string | null = null;

  const parser = new Parser(
    {
      onopentag(name, attribs) {
        if (name === "tr") {
          inTr = true;
          cells = [];
        } else if (name === "td" && inTr) {
          inTd = true;
          currentText = "";
          currentHref = null;
        } else if (name === "a" && inTd && attribs["href"] && !currentHref) {
          currentHref = attribs["href"];
        }
      },
      ontext(text) {
        if (inTd) {
          currentText += text;
        }
      },
      onclosetag(name) {
        if (name === "td" && inTd) {
          cells.push({
            text: currentText.replace(/\s+/g, " ").trim(),
            href: currentHref,
          });
          inTd = false;
        } else if (name === "tr" && inTr) {
          if (cells.length >= 4) {
            const seq = cells[0]?.text ?? "";
            const description = cells[1]?.text ?? "";
            const documentCell = cells[2];
            const type = cells[3]?.text ?? "";
            const size = cells[4]?.text ?? "";
            if (documentCell && documentCell.href) {
              rows.push({
                seq,
                description,
                document: documentCell.text,
                href: documentCell.href,
                type,
                size,
              });
            }
          }
          inTr = false;
          cells = [];
        }
      },
    },
    { decodeEntities: true, lowerCaseTags: true },
  );

  parser.write(indexHtml);
  parser.end();
  return rows;
}

async function fetchSec(url: string): Promise<{
  buffer: Buffer;
  status: number;
  contentType: string | null;
}> {
  const response = await fetch(url, {
    headers: {
      "User-Agent": SEC_USER_AGENT,
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    },
    redirect: "follow",
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} ${response.statusText} fetching ${url}`);
  }
  const arrayBuf = await response.arrayBuffer();
  return {
    buffer: Buffer.from(arrayBuf),
    status: response.status,
    contentType: response.headers.get("content-type"),
  };
}

async function writeBinaryFile(relativePath: string, data: Buffer): Promise<void> {
  const fullPath = path.join(ROOT_DIR, relativePath);
  await mkdir(path.dirname(fullPath), { recursive: true });
  await writeFile(fullPath, data);
}

function printRows(label: string, rows: IndexRow[]): void {
  console.log(`\n[Index Rows] ${label} (${rows.length} rows with links):`);
  for (const row of rows) {
    console.log(
      `  seq=${row.seq || "-"} | type=${row.type || "-"} | doc=${row.document} | size=${row.size || "-"} | desc=${row.description || "-"} | href=${row.href ?? "-"}`,
    );
  }
}

function isHtmlRow(row: IndexRow): boolean {
  return /\.html?$/i.test(row.href ?? "") || /\.html?$/i.test(row.document);
}

function selectIttBaseExhibit(rows: IndexRow[]): IndexRow {
  const exhibitRows = rows.filter(
    (r) => isHtmlRow(r) && /^EX-(?:10(?:\.\d+)?|1\.1)$/i.test(r.type.trim()),
  );
  const creditMatches = exhibitRows.filter((r) =>
    /credit\s*agreement|term\s*l(?:oan)?|delayeddraw/i.test(`${r.description} ${r.document}`),
  );
  if (creditMatches.length === 1 && creditMatches[0]) {
    return creditMatches[0];
  }
  const ex10Rows = exhibitRows.filter((r) => /^EX-10(\.\d+)?$/i.test(r.type.trim()));
  if (ex10Rows.length === 1 && ex10Rows[0]) {
    return ex10Rows[0];
  }
  if (exhibitRows.length === 1 && exhibitRows[0]) {
    return exhibitRows[0];
  }
  throw new Error(
    `Could not uniquely identify ITT base Credit Agreement exhibit from ${rows.length} index rows (EX-10/EX-1.1 candidates: ${exhibitRows.length}, credit/termloan matches: ${creditMatches.length}). Inspect printed index rows above.`,
  );
}

function selectIttAmendment1Exhibit(rows: IndexRow[]): IndexRow {
  const ex10_1Rows = rows.filter(
    (r) => isHtmlRow(r) && /^EX-10\.1$/i.test(r.type.trim()),
  );
  if (ex10_1Rows.length === 1 && ex10_1Rows[0]) {
    return ex10_1Rows[0];
  }
  const ex10Rows = rows.filter(
    (r) => isHtmlRow(r) && /^EX-10(\.\d+)?$/i.test(r.type.trim()),
  );
  if (ex10Rows.length === 1 && ex10Rows[0]) {
    return ex10Rows[0];
  }
  const amendMatches = ex10Rows.filter((r) =>
    /amendment|10\.1/i.test(`${r.description} ${r.document}`),
  );
  if (amendMatches.length === 1 && amendMatches[0]) {
    return amendMatches[0];
  }
  throw new Error(
    `Could not uniquely identify ITT Amendment No. 1 Exhibit 10.1 from ${rows.length} index rows (EX-10.1 candidates: ${ex10_1Rows.length}, EX-10 candidates: ${ex10Rows.length}). Inspect printed index rows above.`,
  );
}

function selectAutodeskBaseExhibit(rows: IndexRow[]): IndexRow {
  const ex10_1Rows = rows.filter(
    (r) => isHtmlRow(r) && /^EX-10\.1$/i.test(r.type.trim()),
  );
  if (ex10_1Rows.length === 1 && ex10_1Rows[0]) {
    return ex10_1Rows[0];
  }
  const ex10Rows = rows.filter(
    (r) => isHtmlRow(r) && /^EX-10(\.\d+)?$/i.test(r.type.trim()),
  );
  const creditMatches = ex10Rows.filter((r) =>
    /credit\s*agreement/i.test(`${r.description} ${r.document}`),
  );
  if (creditMatches.length === 1 && creditMatches[0]) {
    return creditMatches[0];
  }
  if (ex10Rows.length === 1 && ex10Rows[0]) {
    return ex10Rows[0];
  }
  throw new Error(
    `Could not uniquely identify Autodesk May 8, 2025 Credit Agreement exhibit from ${rows.length} index rows (EX-10.1: ${ex10_1Rows.length}, EX-10: ${ex10Rows.length}).`,
  );
}

async function fetchFromIndex(params: {
  docId: string;
  indexUrl: string;
  relativePath: string;
  selector: (rows: IndexRow[]) => IndexRow;
}): Promise<ManifestEntry> {
  console.log(`\nFetching index for ${params.docId}: ${params.indexUrl}`);
  const indexRes = await fetchSec(params.indexUrl);
  const indexHtml = indexRes.buffer.toString("utf8");
  const rows = parseEdgarIndexRows(indexHtml);
  printRows(params.docId, rows);

  const selected = params.selector(rows);
  if (!selected.href) {
    throw new Error(`Selected row for ${params.docId} has no href.`);
  }
  const sourceUrl = resolveSecHref(selected.href, params.indexUrl);
  console.log(`Selected ${params.docId}: type=${selected.type} doc=${selected.document} -> ${sourceUrl}`);

  await sleep(REQUEST_DELAY_MS);
  const fileRes = await fetchSec(sourceUrl);
  await writeBinaryFile(params.relativePath, fileRes.buffer);
  const digest = sha256Hex(fileRes.buffer);
  console.log(
    `Saved ${params.relativePath} (${fileRes.buffer.byteLength} bytes, content-type=${fileRes.contentType ?? "none"}, sha256=${digest.slice(0, 16)}...)`,
  );

  return {
    docId: params.docId,
    relativePath: params.relativePath,
    sourceUrl,
    indexUrl: params.indexUrl,
    discoveredRow: selected,
    allIndexRows: rows,
    httpStatus: fileRes.status,
    contentType: fileRes.contentType,
    byteLength: fileRes.buffer.byteLength,
    sha256: digest,
  };
}

async function fetchDirect(params: {
  docId: string;
  sourceUrl: string;
  relativePath: string;
}): Promise<ManifestEntry> {
  console.log(`\nFetching ${params.docId}: ${params.sourceUrl}`);
  const fileRes = await fetchSec(params.sourceUrl);
  await writeBinaryFile(params.relativePath, fileRes.buffer);
  const digest = sha256Hex(fileRes.buffer);
  console.log(
    `Saved ${params.relativePath} (${fileRes.buffer.byteLength} bytes, content-type=${fileRes.contentType ?? "none"}, sha256=${digest.slice(0, 16)}...)`,
  );

  return {
    docId: params.docId,
    relativePath: params.relativePath,
    sourceUrl: params.sourceUrl,
    httpStatus: fileRes.status,
    contentType: fileRes.contentType,
    byteLength: fileRes.buffer.byteLength,
    sha256: digest,
  };
}

async function main(): Promise<void> {
  const manifest: Manifest = {
    fetchedAtUtc: new Date().toISOString(),
    userAgent: SEC_USER_AGENT,
    filings: {},
  };

  manifest.filings["itt_base"] = await fetchFromIndex({
    docId: "itt_base",
    indexUrl:
      "https://www.sec.gov/Archives/edgar/data/216228/000021622826000018/0000216228-26-000018-index.html",
    relativePath: "filings/itt/base_20260218.htm",
    selector: selectIttBaseExhibit,
  });

  await sleep(REQUEST_DELAY_MS);

  manifest.filings["itt_amendment1"] = await fetchFromIndex({
    docId: "itt_amendment1",
    indexUrl:
      "https://www.sec.gov/Archives/edgar/data/216228/000021622826000085/0000216228-26-000085-index.html",
    relativePath: "filings/itt/amendment1_20261203.htm",
    selector: selectIttAmendment1Exhibit,
  });

  await sleep(REQUEST_DELAY_MS);

  manifest.filings["autodesk_amendment1"] = await fetchDirect({
    docId: "autodesk_amendment1",
    sourceUrl:
      "https://www.sec.gov/Archives/edgar/data/769397/000121390026068533/ea029470901ex10-1.htm",
    relativePath: "filings/autodesk/amendment1_redline_20260615.htm",
  });

  await sleep(REQUEST_DELAY_MS);

  manifest.filings["autodesk_base_clean"] = await fetchFromIndex({
    docId: "autodesk_base_clean",
    indexUrl:
      "https://www.sec.gov/Archives/edgar/data/769397/000076939725000063/0000769397-25-000063-index.html",
    relativePath: "filings/autodesk/base_clean_20250508.htm",
    selector: selectAutodeskBaseExhibit,
  });

  await sleep(REQUEST_DELAY_MS);

  manifest.filings["viskase_amendment7"] = await fetchDirect({
    docId: "viskase_amendment7",
    sourceUrl:
      "https://www.sec.gov/Archives/edgar/data/727510/000110465926046064/tm2612273d1_ex10-1.htm",
    relativePath: "filings/viskase/amendment7_oracle_20260416.htm",
  });

  const manifestPath = path.join(ROOT_DIR, "filings/manifest.json");
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
  console.log(`\nWrote ${manifestPath}`);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
