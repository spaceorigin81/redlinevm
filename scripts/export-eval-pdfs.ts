import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseRedlineHtml, PLAIN_CONFORMED_LEGEND } from "@redlinevm/core";
import { readFilingHtml } from "@redlinevm/core/node-io";

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, "export_pdfs");

function detectBrowserExecutable(): string {
  const localAppData = process.env.LOCALAPPDATA ?? "";
  const candidates = [
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    path.join(localAppData, "Microsoft\\Edge\\Application\\msedge.exe"),
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    path.join(localAppData, "Google\\Chrome\\Application\\chrome.exe"),
  ];
  for (const c of candidates) {
    if (c && existsSync(c)) {
      return c;
    }
  }
  throw new Error(
    `Could not auto-detect Microsoft Edge (msedge.exe) or Google Chrome (chrome.exe). Checked:\n${candidates.join("\n")}`,
  );
}

function injectPrintStyle(html: string, extraCss: string): string {
  const styleBlock = `<style>\n${extraCss}\n</style>`;
  if (/<\/head>/i.test(html)) {
    return html.replace(/<\/head>/i, `${styleBlock}\n</head>`);
  }
  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head[^>]*>/i, (m) => `${m}\n${styleBlock}`);
  }
  if (/<html[^>]*>/i.test(html)) {
    return html.replace(/<html[^>]*>/i, (m) => `${m}\n<head>${styleBlock}</head>`);
  }
  return `<!doctype html><html><head><meta charset="utf-8">${styleBlock}</head><body>${html}</body></html>`;
}

function prepareIttAm1VisibleOcrHtml(html: string): string {
  // Remove remote <img> tags (177 scanned JPG overlays that break/blank offline PDF rendering).
  let out = html.replace(/<img\b[^>]*>/gi, "");
  // Convert white OCR overlay text colors to solid black so text layer is cleanly visible.
  out = out.replace(/color\s*:\s*(?:#ffffff|#fff|white)\b/gi, "color: #000000");
  // Ensure HTML color="white" / color="#ffffff" legacy attributes also render black.
  out = out.replace(/color\s*=\s*(["'])(?:#ffffff|#fff|white)\1/gi, 'color=$1#000000$1');
  // Strip any huge fixed/absolute positioning quirks that collapse printed pages.
  return injectPrintStyle(
    out,
    [
      "html, body { background: #ffffff !important; color: #000000 !important; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }",
      "* { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }",
      "body { font-family: Arial, sans-serif; font-size: 9pt; line-height: 1.3; }",
      "p, div, span, font { position: static !important; opacity: 1 !important; }",
    ].join("\n"),
  );
}

function prepareAutodeskColorExactHtml(html: string): string {
  // Do NOT alter any strikethrough, double-underline, or red/blue colors.
  // Only force exact print color adjustment so Chrome/Edge preserves redline colors faithfully.
  return injectPrintStyle(
    html,
    "* { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }",
  );
}

function printHtmlToPdf(
  browserPath: string,
  tempHtmlPath: string,
  outputPdfPath: string,
  profileDir: string,
): void {
  const fileUrl = pathToFileURL(tempHtmlPath).href;
  execFileSync(
    browserPath,
    [
      "--headless",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      `--user-data-dir=${profileDir}`,
      "--print-to-pdf-no-header",
      `--print-to-pdf=${outputPdfPath}`,
      fileUrl,
    ],
    { stdio: "pipe", timeout: 180_000 },
  );
}

function fmtSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB (${bytes.toLocaleString("en-US")} bytes)`;
  }
  return `${(bytes / 1024).toFixed(1)} KB (${bytes.toLocaleString("en-US")} bytes)`;
}

async function main(): Promise<void> {
  const browserPath = detectBrowserExecutable();
  console.log(`Detected browser: ${browserPath}`);

  await mkdir(OUT_DIR, { recursive: true });
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "redlinevm-pdf-"));

  try {
    console.log("Loading source SEC filings...");
    const [ittAm1, ittBase, adskRedline] = await Promise.all([
      readFilingHtml(path.join(ROOT, "filings/itt/amendment1_20261203.htm")),
      readFilingHtml(path.join(ROOT, "filings/itt/base_20260218.htm")),
      readFilingHtml(path.join(ROOT, "filings/autodesk/amendment1_redline_20260615.htm")),
    ]);

    // Lightweight plain-text backups for ITT filings
    const ittAm1Parsed = parseRedlineHtml(
      "itt_amendment1",
      ittAm1.html,
      ittAm1.rawBytes,
      PLAIN_CONFORMED_LEGEND,
      { charset: ittAm1.charset, replacementCharCount: ittAm1.replacementCharCount },
    );
    const ittBaseParsed = parseRedlineHtml(
      "itt_base",
      ittBase.html,
      ittBase.rawBytes,
      PLAIN_CONFORMED_LEGEND,
      { charset: ittBase.charset, replacementCharCount: ittBase.replacementCharCount },
    );

    const ittAm1TxtPath = path.join(OUT_DIR, "itt_am1.txt");
    const ittBaseTxtPath = path.join(OUT_DIR, "itt_base.txt");
    await writeFile(ittAm1TxtPath, ittAm1Parsed.rawText, "utf8");
    await writeFile(ittBaseTxtPath, ittBaseParsed.rawText, "utf8");

    // Prepare temp HTML files
    const tmpIttAm1Html = path.join(tmpDir, "itt_am1.html");
    const tmpIttBaseHtml = path.join(tmpDir, "itt_base.html");
    const tmpAdskHtml = path.join(tmpDir, "autodesk_redline.html");

    await writeFile(tmpIttAm1Html, prepareIttAm1VisibleOcrHtml(ittAm1.html), "utf8");
    await writeFile(
      tmpIttBaseHtml,
      injectPrintStyle(
        ittBase.html,
        "* { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }",
      ),
      "utf8",
    );
    await writeFile(tmpAdskHtml, prepareAutodeskColorExactHtml(adskRedline.html), "utf8");

    const jobs = [
      {
        label: "ITT Amendment No. 1 (visible OCR)",
        htmlPath: tmpIttAm1Html,
        pdfPath: path.join(OUT_DIR, "itt_am1.pdf"),
        profileDir: path.join(tmpDir, "profile_1"),
      },
      {
        label: "ITT Base Credit Agreement",
        htmlPath: tmpIttBaseHtml,
        pdfPath: path.join(OUT_DIR, "itt_base.pdf"),
        profileDir: path.join(tmpDir, "profile_2"),
      },
      {
        label: "Autodesk Amendment No. 1 (redline colors preserved)",
        htmlPath: tmpAdskHtml,
        pdfPath: path.join(OUT_DIR, "autodesk_redline.pdf"),
        profileDir: path.join(tmpDir, "profile_3"),
      },
    ];

    for (const job of jobs) {
      console.log(`Rendering ${job.label} → ${path.relative(ROOT, job.pdfPath)}...`);
      await mkdir(job.profileDir, { recursive: true });
      printHtmlToPdf(browserPath, job.htmlPath, job.pdfPath, job.profileDir);
      const st = await stat(job.pdfPath);
      if (!st.isFile() || st.size === 0) {
        throw new Error(`PDF missing or empty: ${job.pdfPath}`);
      }
    }

    console.log("\n=== Exported Files ===");
    for (const p of [
      path.join(OUT_DIR, "itt_am1.pdf"),
      path.join(OUT_DIR, "itt_base.pdf"),
      path.join(OUT_DIR, "autodesk_redline.pdf"),
      ittAm1TxtPath,
      ittBaseTxtPath,
    ]) {
      const st = await stat(p);
      console.log(`  ${p}  —  ${fmtSize(st.size)}`);
    }
    console.log("\nDone.");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
