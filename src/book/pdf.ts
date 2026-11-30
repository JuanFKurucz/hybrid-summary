import {
  GlobalWorkerOptions,
  getDocument,
} from "pdfjs-dist/legacy/build/pdf.mjs";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import type { PDFDocumentProxy } from "pdfjs-dist/types/src/display/api";

export type PdfChapter = { title: string; text: string };
export type PdfBook = { title: string; chapters: PdfChapter[] };

/** The PDF has no extractable text, for example a scan made of page images. */
export class NoTextLayer extends Error {
  constructor(
    message = "This PDF has no text to read. It may be a scan; try a PDF with selectable text.",
  ) {
    super(message);
    this.name = "NoTextLayer";
  }
}

/** The file is not a readable PDF. */
export class InvalidPdf extends Error {
  constructor(message = "This file could not be read as a PDF.") {
    super(message);
    this.name = "InvalidPdf";
  }
}

const PAGES_PER_GROUP = 10;
const MAX_BYTES = 200 * 1024 * 1024;

type Start = { title: string; start: number };

async function pageText(
  doc: PDFDocumentProxy,
  pageNumber: number,
): Promise<string> {
  const page = await doc.getPage(pageNumber);
  const content = await page.getTextContent();
  let out = "";
  for (const item of content.items) {
    if (!("str" in item)) continue;
    out += item.str;
    out += item.hasEOL ? "\n" : " ";
  }
  return out
    .replace(/[ \t]+\n/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

async function outlineStarts(doc: PDFDocumentProxy): Promise<Start[]> {
  const outline = await doc.getOutline();
  if (!outline) return [];
  const found: Start[] = [];
  for (const item of outline) {
    try {
      const dest =
        typeof item.dest === "string"
          ? await doc.getDestination(item.dest)
          : item.dest;
      const target = dest?.[0];
      if (target === null || target === undefined) continue;
      const start =
        typeof target === "number" ? target : await doc.getPageIndex(target);
      const title = item.title.trim();
      if (title) found.push({ title, start });
    } catch {
      // Unresolvable destination: skip this entry, keep the rest.
    }
  }
  found.sort((a, b) => a.start - b.start);
  // One chapter per start page: keep the first entry for each page.
  return found.filter(
    (entry, i) => i === 0 || entry.start !== found[i - 1].start,
  );
}

/** Pure grouping into 0-based page ranges [from, to) with titles. */
export function chapterRanges(
  pageCount: number,
  starts: Start[],
): { title: string; from: number; to: number }[] {
  const valid = starts.filter((s) => s.start >= 0 && s.start < pageCount);
  if (valid.length > 0) {
    return valid.map((s, i) => ({
      title: s.title,
      // Pages before the first outline entry belong to the first chapter.
      from: i === 0 ? 0 : s.start,
      to: i + 1 < valid.length ? valid[i + 1].start : pageCount,
    }));
  }
  const ranges: { title: string; from: number; to: number }[] = [];
  for (let from = 0; from < pageCount; from += PAGES_PER_GROUP) {
    const to = Math.min(from + PAGES_PER_GROUP, pageCount);
    ranges.push({ title: `Pages ${from + 1}-${to}`, from, to });
  }
  return ranges;
}

export async function loadPdf(file: File): Promise<PdfBook> {
  if (file.size === 0) throw new InvalidPdf("This PDF file is empty.");
  if (file.size > MAX_BYTES) {
    throw new InvalidPdf("This PDF is too large to open here (over 200 MB).");
  }
  if (!GlobalWorkerOptions.workerSrc) GlobalWorkerOptions.workerSrc = workerUrl;

  const data = new Uint8Array(await file.arrayBuffer());
  const task = getDocument({ data });
  let doc: PDFDocumentProxy;
  try {
    doc = await task.promise;
  } catch {
    throw new InvalidPdf();
  }
  try {
    const texts: string[] = [];
    for (let n = 1; n <= doc.numPages; n++) texts.push(await pageText(doc, n));
    if (!texts.some((t) => t.length > 0)) throw new NoTextLayer();

    const ranges = chapterRanges(doc.numPages, await outlineStarts(doc));
    const chapters = ranges
      .map((r) => ({
        title: r.title,
        text: texts.slice(r.from, r.to).filter(Boolean).join("\n\n"),
      }))
      .filter((c) => c.text.length > 0);

    let title = file.name.replace(/\.pdf$/i, "").trim() || "Untitled PDF";
    try {
      const info = (await doc.getMetadata()).info as { Title?: unknown };
      if (typeof info.Title === "string" && info.Title.trim())
        title = info.Title.trim();
    } catch {
      // Metadata is optional.
    }
    return { title, chapters };
  } finally {
    await task.destroy();
  }
}
