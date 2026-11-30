import { afterEach, describe, expect, it, vi } from "vitest";
import rawSampleBook from "../../fixtures/sample-book.txt?raw";
import {
  NoTextFile,
  SAMPLE_BOOK_TITLE,
  UnsupportedFile,
  loadBook,
  loadSampleBook,
} from "./load";
import { MAX_SECTION_WORDS, MIN_SECTION_WORDS, countWords } from "./sections";

// The mock counts how often ./pdf is evaluated, i.e. how often the dynamic
// import actually loads the pdf.js module.
const pdfModule = vi.hoisted(() => ({
  evaluations: 0,
  loadPdf: vi.fn(),
}));

vi.mock("./pdf", () => {
  pdfModule.evaluations += 1;
  return { loadPdf: pdfModule.loadPdf };
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const utf8Encoder = new TextEncoder();

interface ZipInputEntry {
  name: string;
  content: string | Uint8Array;
  compress?: boolean;
}

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** RFC 1951 fixed-Huffman raw deflate encoder for deterministic test EPUBs. */
function deflateFixedRaw(data: Uint8Array): Uint8Array {
  const bytes: number[] = [];
  let currentByte = 0;
  let bitCount = 0;

  function pushBit(bit: number): void {
    currentByte |= (bit & 1) << bitCount;
    bitCount += 1;
    if (bitCount === 8) {
      bytes.push(currentByte);
      currentByte = 0;
      bitCount = 0;
    }
  }

  function pushCodeMsb(code: number, width: number): void {
    for (let i = width - 1; i >= 0; i -= 1) {
      pushBit((code >>> i) & 1);
    }
  }

  // BFINAL = 1, BTYPE = 01 (fixed Huffman)
  pushBit(1);
  pushBit(1);
  pushBit(0);

  for (const byte of data) {
    if (byte <= 143) {
      pushCodeMsb(byte + 48, 8);
    } else {
      pushCodeMsb(byte - 144 + 400, 9);
    }
  }

  // End-of-block symbol 256 (7 zero bits)
  pushCodeMsb(0, 7);
  if (bitCount > 0) {
    bytes.push(currentByte);
  }
  return new Uint8Array(bytes);
}

/** Builds a standard PKZIP archive (stored and/or deflated entries). */
function buildZip(entries: readonly ZipInputEntry[]): Uint8Array {
  const localChunks: Uint8Array[] = [];
  const centralChunks: Uint8Array[] = [];
  let localOffset = 0;

  for (const entry of entries) {
    const nameBytes = utf8Encoder.encode(entry.name);
    const rawBytes =
      typeof entry.content === "string"
        ? utf8Encoder.encode(entry.content)
        : entry.content;
    const useDeflate = entry.compress === true;
    const payload = useDeflate ? deflateFixedRaw(rawBytes) : rawBytes;
    const method = useDeflate ? 8 : 0;
    const checksum = crc32(rawBytes);

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const localView = new DataView(localHeader.buffer);
    localView.setUint32(0, 0x04034b50, true);
    localView.setUint16(4, 20, true);
    localView.setUint16(8, method, true);
    localView.setUint32(14, checksum, true);
    localView.setUint32(18, payload.length, true);
    localView.setUint32(22, rawBytes.length, true);
    localView.setUint16(26, nameBytes.length, true);
    localHeader.set(nameBytes, 30);

    localChunks.push(localHeader, payload);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const centralView = new DataView(centralHeader.buffer);
    centralView.setUint32(0, 0x02014b50, true);
    centralView.setUint16(4, 20, true);
    centralView.setUint16(6, 20, true);
    centralView.setUint16(10, method, true);
    centralView.setUint32(16, checksum, true);
    centralView.setUint32(20, payload.length, true);
    centralView.setUint32(24, rawBytes.length, true);
    centralView.setUint16(28, nameBytes.length, true);
    centralView.setUint32(42, localOffset, true);
    centralHeader.set(nameBytes, 46);

    centralChunks.push(centralHeader);
    localOffset += localHeader.length + payload.length;
  }

  const centralSize = centralChunks.reduce((sum, part) => sum + part.length, 0);
  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true);
  eocdView.setUint16(8, entries.length, true);
  eocdView.setUint16(10, entries.length, true);
  eocdView.setUint32(12, centralSize, true);
  eocdView.setUint32(16, localOffset, true);

  const totalSize = localOffset + centralSize + eocd.length;
  const archive = new Uint8Array(totalSize);
  let pos = 0;
  for (const chunk of [...localChunks, ...centralChunks, eocd]) {
    archive.set(chunk, pos);
    pos += chunk.length;
  }
  return archive;
}

function buildHandMadeEpub(compress: boolean): File {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const opfXml = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>Tiny Pocket Reader</dc:title>
  </metadata>
  <manifest>
    <item id="ch1" href="text/first%20chapter.xhtml" media-type="application/xhtml+xml"/>
    <item id="blank" href="text/empty.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="text/second.xhtml" media-type="application/xhtml+xml"/>
    <item id="notes" href="text/notes.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch3" href="text/third.xhtml" media-type="application/xhtml+xml"/>
    <item id="css" href="styles.css" media-type="text/css"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
    <itemref idref="blank"/>
    <itemref idref="ch2"/>
    <itemref idref="notes" linear="no"/>
    <itemref idref="ch3"/>
  </spine>
</package>`;

  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head>
    <title>Ignored Head Title</title>
    <style>body { color: black; }</style>
  </head>
  <body>
    <h1>Arrival at Dawn</h1>
    <p>First <em>morning</em> light &amp; crisp air.</p>
    <p>Second paragraph.<br/>Line two.</p>
    <script>window.__shouldNotAppear = true;</script>
  </body>
</html>`;

  const blank = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head><title>Cover</title></head>
  <body><img src="cover.png" alt=""/></body>
</html>`;

  const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head><title>Midday Crossing</title></head>
  <body>
    <p>Crossing the wooden bridge at noon.</p>
  </body>
</html>`;

  const notes = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <body><p>Non-linear footnote appendix.</p></body>
</html>`;

  const ch3 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <body>
    <h2>Evening Lanterns</h2>
    <p>Lanterns glowed along the harbour wall.</p>
  </body>
</html>`;

  // Deliberately store archive entries out of spine order.
  const zipBytes = buildZip([
    { name: "mimetype", content: "application/epub+zip", compress: false },
    { name: "OEBPS/text/third.xhtml", content: ch3, compress },
    { name: "OEBPS/text/empty.xhtml", content: blank, compress },
    { name: "OEBPS/text/second.xhtml", content: ch2, compress },
    { name: "OEBPS/text/notes.xhtml", content: notes, compress },
    { name: "OEBPS/text/first chapter.xhtml", content: ch1, compress },
    { name: "OEBPS/content.opf", content: opfXml, compress },
    { name: "META-INF/container.xml", content: containerXml, compress },
  ]);

  return new File([zipBytes], "pocket-reader.epub", {
    type: "application/epub+zip",
  });
}

describe("loadBook (.txt)", () => {
  it("splits chapters from CHAPTER and Chapter headings", async () => {
    const text = [
      "\uFEFFFront matter note.",
      "",
      "CHAPTER I.",
      "The Opening",
      "",
      "First chapter body paragraph.",
      "",
      "Chapter 2: The Continuation",
      "",
      "Second chapter body paragraph.",
      "",
      "CHAPTER III",
      "",
      "Third chapter body paragraph.",
    ].join("\r\n");

    const file = new File([text], "story.txt", { type: "text/plain" });
    const book = await loadBook(file);

    expect(book.title).toBe("story");
    expect(book.chapters).toHaveLength(3);
    expect(book.chapters.map((chapter) => chapter.title)).toEqual([
      "CHAPTER I. The Opening",
      "Chapter 2: The Continuation",
      "CHAPTER III",
    ]);
    expect(book.chapters[0].sections[0].text).toBe(
      "First chapter body paragraph.",
    );
    expect(book.chapters[1].sections[0].text).toBe(
      "Second chapter body paragraph.",
    );
    expect(book.chapters[2].sections[0].text).toBe(
      "Third chapter body paragraph.",
    );
  });

  it("loads a plain .txt without chapter headings as a single chapter", async () => {
    const text =
      "A quiet afternoon in Montevideo.\n\n2026-11-25T15:00:00-03:00 café.";
    const file = new File([text], "essay.txt", { type: "text/plain" });
    const book = await loadBook(file);

    expect(book.title).toBe("essay");
    expect(book.chapters).toHaveLength(1);
    expect(book.chapters[0].title).toBe("Document");
    expect(book.chapters[0].sections).toHaveLength(1);
    expect(book.chapters[0].sections[0].text).toContain("Montevideo.");
    expect(book.chapters[0].sections[0].text).toContain("café.");
  });

  it("says an empty .txt file has no text to read", async () => {
    const file = new File(["   \n\n  "], "blank.txt", { type: "text/plain" });
    const error = await loadBook(file).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(NoTextFile);
    expect((error as Error).message).toBe("This file has no text to read.");
  });
});

describe("loadBook (.epub)", () => {
  it.each([false, true])(
    "loads hand-made EPUB chapters in OPF spine order (deflate=%s)",
    async (compress) => {
      const file = buildHandMadeEpub(compress);
      const book = await loadBook(file);

      expect(book.title).toBe("Tiny Pocket Reader");
      expect(book.chapters).toHaveLength(3);
      expect(book.chapters.map((chapter) => chapter.title)).toEqual([
        "Arrival at Dawn",
        "Midday Crossing",
        "Evening Lanterns",
      ]);

      const firstText = book.chapters[0].sections[0].text;
      expect(firstText).toContain("First morning light & crisp air.");
      expect(firstText).toContain("Second paragraph.\nLine two.");
      expect(firstText).not.toContain("<p>");
      expect(firstText).not.toContain("shouldNotAppear");
      expect(firstText).not.toContain("color: black");

      expect(book.chapters[1].sections[0].text).toBe(
        "Crossing the wooden bridge at noon.",
      );
      expect(book.chapters[2].sections[0].text).toContain(
        "Lanterns glowed along the harbour wall.",
      );
    },
  );

  it("rejects malformed EPUB archives with clear errors instead of crashing", async () => {
    const garbage = new File(["not a zip file"], "broken.epub", {
      type: "application/epub+zip",
    });
    await expect(loadBook(garbage)).rejects.toThrow(/Invalid EPUB/);

    const missingContainer = buildZip([
      { name: "mimetype", content: "application/epub+zip" },
    ]);
    const file = new File([missingContainer], "no-container.epub");
    await expect(loadBook(file)).rejects.toThrow(/container\.xml/);
  });
});

describe("UnsupportedFile handling", () => {
  it.each([
    ["cover.png", "image/png"],
    ["notes.docx", "application/vnd.openxmlformats-officedocument"],
    ["data.json", "application/json"],
    ["archive.zip", "application/zip"],
    ["unknown", "application/octet-stream"],
  ])("throws UnsupportedFile for %s (%s)", async (name, type) => {
    const file = new File(["content"], name, { type });
    await expect(loadBook(file)).rejects.toBeInstanceOf(UnsupportedFile);
    await expect(loadBook(file)).rejects.toThrow(/Unsupported file/);
  });

  it("throws UnsupportedFile for invalid non-File inputs", async () => {
    for (const invalid of [null, undefined, {}]) {
      await expect(loadBook(invalid as File)).rejects.toBeInstanceOf(
        UnsupportedFile,
      );
    }
  });
});

describe("loadSampleBook and fixtures/sample-book.txt", () => {
  it("states public-domain status and source without Project Gutenberg boilerplate", () => {
    expect(rawSampleBook).toMatch(/public domain in the United States/i);
    expect(rawSampleBook).toMatch(/Lewis Carroll/i);
    expect(rawSampleBook).toMatch(/Alice's Adventures in Wonderland/i);
    expect(rawSampleBook).toMatch(/eBook #11/i);
    expect(rawSampleBook).not.toMatch(/START OF THE PROJECT GUTENBERG/i);
    expect(rawSampleBook).not.toMatch(/Project Gutenberg License/i);
  });

  it("loads offline into at least 3 chapters with valid section word counts", () => {
    const fetchSpy = vi.fn();
    const xhrSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    vi.stubGlobal("XMLHttpRequest", xhrSpy);

    const book = loadSampleBook();
    expect(book.title).toBe(SAMPLE_BOOK_TITLE);
    expect(book.chapters.length).toBeGreaterThanOrEqual(3);
    expect(book.chapters[0].title).toContain("Down the Rabbit-Hole");
    expect(book.chapters[1].title).toContain("The Pool of Tears");
    expect(book.chapters[2].title).toContain("A Caucus-Race and a Long Tale");

    const allIds = new Set<string>();
    for (const chapter of book.chapters) {
      expect(chapter.sections.length).toBeGreaterThanOrEqual(2);
      for (let i = 0; i < chapter.sections.length; i += 1) {
        const section = chapter.sections[i];
        expect(section.id.length).toBeGreaterThan(0);
        expect(allIds.has(section.id)).toBe(false);
        allIds.add(section.id);

        const words = countWords(section.text);
        expect(words).toBeGreaterThan(0);
        expect(words).toBeLessThanOrEqual(MAX_SECTION_WORDS);
        if (i < chapter.sections.length - 1) {
          expect(words).toBeGreaterThanOrEqual(MIN_SECTION_WORDS);
        }
      }
    }

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(xhrSpy).not.toHaveBeenCalled();
  });
});

describe("loadBook (.pdf) and the on-demand pdf.js load", () => {
  // Fresh module instances so the dynamic import is evaluated again per test.
  async function freshLoader() {
    vi.resetModules();
    pdfModule.evaluations = 0;
    return import("./load");
  }

  it("does not evaluate ./pdf (pdf.js) when opening .txt or .epub files", async () => {
    const { loadBook: load } = await freshLoader();
    const txt = new File(["CHAPTER I.\n\nBody text."], "story.txt", {
      type: "text/plain",
    });
    const epub = new File([new Uint8Array([0x50, 0x4b])], "novel.epub", {
      type: "application/epub+zip",
    });

    await load(txt);
    await expect(load(epub)).rejects.toThrow();

    expect(pdfModule.evaluations).toBe(0);
    expect(pdfModule.loadPdf).not.toHaveBeenCalled();
  });

  it("loads ./pdf on demand for a .pdf and maps its chapters to sections", async () => {
    const { loadBook: load } = await freshLoader();
    const body = "First chapter sentence. ".repeat(40).trim();
    pdfModule.loadPdf.mockResolvedValueOnce({
      title: "Manual",
      chapters: [
        { title: "Intro", text: body },
        { title: "Pages 11-20", text: body },
      ],
    });
    const file = new File(["%PDF-1.4"], "manual.pdf", {
      type: "application/pdf",
    });

    const book = await load(file);

    expect(pdfModule.evaluations).toBe(1);
    expect(pdfModule.loadPdf).toHaveBeenCalledWith(file);
    expect(book.title).toBe("Manual");
    expect(book.chapters.map((chapter) => chapter.title)).toEqual([
      "Intro",
      "Pages 11-20",
    ]);
    for (const chapter of book.chapters) {
      expect(chapter.sections.length).toBeGreaterThan(0);
      expect(chapter.sections[0].id).toMatch(/^chapter-\d+/);
    }
  });

  it("passes PDF errors through so the UI can show them", async () => {
    const { loadBook: load } = await freshLoader();
    const scanError = new Error("no text");
    scanError.name = "NoTextLayer";
    pdfModule.loadPdf.mockRejectedValueOnce(scanError);

    await expect(
      load(new File(["%PDF"], "scan.pdf", { type: "application/pdf" })),
    ).rejects.toBe(scanError);
  });
});
