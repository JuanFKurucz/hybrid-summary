// @vitest-environment node
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { GlobalWorkerOptions } from "pdfjs-dist/legacy/build/pdf.mjs";
import { beforeAll, describe, expect, it } from "vitest";
import { InvalidPdf, NoTextLayer, chapterRanges, loadPdf } from "./pdf";

beforeAll(() => {
  // Vite's ?url gives a dev-server path; Node needs a real file for the fake worker.
  const real = createRequire(import.meta.url).resolve(
    "pdfjs-dist/legacy/build/pdf.worker.mjs",
  );
  GlobalWorkerOptions.workerSrc = pathToFileURL(real).href;
});

/** Build a tiny PDF. Each page is a list of text lines (empty list = no text layer). */
function makePdf(
  pages: string[][],
  outline: { title: string; page: number }[] = [],
  docTitle?: string,
): File {
  const objs: string[] = [];
  const n = pages.length;
  const pageId = (i: number) => 4 + i * 2;
  objs[1] = `<< /Type /Catalog /Pages 2 0 R${outline.length ? " /Outlines 3 0 R" : ""} >>`;
  objs[2] = `<< /Type /Pages /Kids [${pages.map((_, i) => `${pageId(i)} 0 R`).join(" ")}] /Count ${n} >>`;
  const first = 4 + n * 2;
  objs[3] = outline.length
    ? `<< /Type /Outlines /First ${first} 0 R /Last ${first + outline.length - 1} 0 R /Count ${outline.length} >>`
    : "<< /Type /Outlines /Count 0 >>";
  pages.forEach((lines, i) => {
    const stream = lines
      .map((l, k) => `BT /F1 12 Tf 50 ${700 - k * 20} Td (${l}) Tj ET`)
      .join("\n");
    objs[pageId(i)] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${pageId(i) + 1} 0 R /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> >>`;
    objs[pageId(i) + 1] =
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  });
  outline.forEach((o, i) => {
    const id = first + i;
    objs[id] =
      `<< /Title (${o.title}) /Parent 3 0 R /Dest [${pageId(o.page)} 0 R /Fit]` +
      `${i > 0 ? ` /Prev ${id - 1} 0 R` : ""}${i < outline.length - 1 ? ` /Next ${id + 1} 0 R` : ""} >>`;
  });
  const infoId = objs.length;
  if (docTitle) objs[infoId] = `<< /Title (${docTitle}) >>`;
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let id = 1; id < objs.length; id++) {
    offsets[id] = out.length;
    out += `${id} 0 obj\n${objs[id]}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objs.length; id++) {
    out += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objs.length} /Root 1 0 R${docTitle ? ` /Info ${infoId} 0 R` : ""} >>\nstartxref\n${xref}\n%%EOF\n`;
  return new File([out], "my-book.pdf", { type: "application/pdf" });
}

describe("loadPdf", () => {
  it("uses the outline for chapter titles and boundaries", async () => {
    const file = makePdf(
      [["Front words"], ["Alpha one"], ["Alpha two"], ["Beta one"]],
      [
        { title: "Alpha", page: 1 },
        { title: "Beta", page: 3 },
      ],
      "Great Book",
    );
    const book = await loadPdf(file);
    expect(book.title).toBe("Great Book");
    expect(book.chapters.map((c) => c.title)).toEqual(["Alpha", "Beta"]);
    expect(book.chapters[0].text).toContain("Front words");
    expect(book.chapters[0].text).toContain("Alpha two");
    expect(book.chapters[0].text).not.toContain("Beta one");
    expect(book.chapters[1].text).toBe("Beta one");
  });

  it("groups every 10 pages without an outline and falls back to the file name", async () => {
    const pages = Array.from({ length: 12 }, (_, i) => [`Page${i + 1}`]);
    const book = await loadPdf(makePdf(pages));
    expect(book.title).toBe("my-book");
    expect(book.chapters.map((c) => c.title)).toEqual([
      "Pages 1-10",
      "Pages 11-12",
    ]);
    expect(book.chapters[1].text).toBe("Page11\n\nPage12");
  });

  it("throws NoTextLayer for a PDF with no text", async () => {
    const err = await loadPdf(makePdf([[], []])).catch((e) => e);
    expect(err).toBeInstanceOf(NoTextLayer);
    expect(err.message).toMatch(/no text/i);
  });

  it("throws InvalidPdf for empty and malformed files", async () => {
    await expect(loadPdf(new File([], "a.pdf"))).rejects.toBeInstanceOf(
      InvalidPdf,
    );
    await expect(
      loadPdf(new File(["not a pdf"], "a.pdf")),
    ).rejects.toBeInstanceOf(InvalidPdf);
  });
});

describe("chapterRanges", () => {
  it("handles zero pages and ignores out-of-range outline entries", () => {
    expect(chapterRanges(0, [])).toEqual([]);
    expect(chapterRanges(3, [{ title: "X", start: 9 }])).toEqual([
      { title: "Pages 1-3", from: 0, to: 3 },
    ]);
  });
});
