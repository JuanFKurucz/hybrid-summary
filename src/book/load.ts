import sampleBookText from "../../fixtures/sample-book.txt?raw";
import type { Book, Chapter } from "./book";
import type { PdfBook } from "./pdf";
import { splitIntoSections } from "./sections";

export const SAMPLE_BOOK_TITLE = "Alice's Adventures in Wonderland";

const MAX_ARCHIVE_BYTES = 50 * 1024 * 1024;
const EOCD_SIGNATURE = 0x06054b50;
const CD_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

const CL = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

const IGNORED_TAGS = new Set([
  "head",
  "link",
  "meta",
  "noscript",
  "script",
  "style",
  "svg",
  "template",
  "title",
]);

const BLOCK_TAGS = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "dd",
  "details",
  "div",
  "dl",
  "dt",
  "fieldset",
  "figcaption",
  "figure",
  "footer",
  "form",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hgroup",
  "hr",
  "li",
  "main",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "table",
  "tbody",
  "tfoot",
  "thead",
  "tr",
  "ul",
]);

const CELL_TAGS = new Set(["td", "th"]);

const CHAPTER_HEADING_RE =
  /^(?:CHAPTER|Chapter)(?:\s+(?:[IVXLCDM]+|\d+|[A-Za-z]+))?(?:\s*[:.–—-]\s*.*)?$/;

const BARE_CHAPTER_HEADING_RE =
  /^(?:CHAPTER|Chapter)(?:\s+(?:[IVXLCDM]+|\d+|[A-Za-z]+))?\.?$/;

const utf8Decoder = new TextDecoder("utf-8");

export class UnsupportedFile extends Error {
  readonly fileName: string;
  readonly mimeType: string;

  constructor(message: string, fileName = "", mimeType = "") {
    super(message);
    this.name = "UnsupportedFile";
    this.fileName = fileName;
    this.mimeType = mimeType;
  }
}

/** The file parsed, but no chapter has any readable section. */
export class NoTextFile extends Error {
  constructor(message = "This file has no text to read.") {
    super(message);
    this.name = "NoTextFile";
  }
}

interface HuffmanTable {
  readonly maxBits: number;
  readonly counts: Int32Array;
  readonly symbols: Uint16Array;
}

function buildHuffman(lengths: readonly number[]): HuffmanTable {
  const counts = new Int32Array(16);
  let maxBits = 0;
  for (const len of lengths) {
    if (len > 0) {
      counts[len] += 1;
      if (len > maxBits) {
        maxBits = len;
      }
    }
  }
  const offsets = new Int32Array(16);
  let total = 0;
  for (let bits = 1; bits <= 15; bits += 1) {
    offsets[bits] = total;
    total += counts[bits];
  }
  const symbols = new Uint16Array(total);
  for (let sym = 0; sym < lengths.length; sym += 1) {
    const len = lengths[sym];
    if (len > 0) {
      symbols[offsets[len]] = sym;
      offsets[len] += 1;
    }
  }
  return { maxBits, counts, symbols };
}

function createDeflateTables() {
  const lengthBase = new Uint16Array(29);
  const lengthExtra = new Uint8Array(29);
  let base = 3;
  for (let i = 0; i < 28; i += 1) {
    const extra = i < 8 ? 0 : (i - 4) >> 2;
    lengthBase[i] = base;
    lengthExtra[i] = extra;
    base += 1 << extra;
  }
  lengthBase[28] = 258;
  lengthExtra[28] = 0;

  const distBase = new Uint16Array(30);
  const distExtra = new Uint8Array(30);
  let dBase = 1;
  for (let i = 0; i < 30; i += 1) {
    const extra = i < 4 ? 0 : (i - 2) >> 1;
    distBase[i] = dBase;
    distExtra[i] = extra;
    dBase += 1 << extra;
  }

  const fixedLitLengths = new Array<number>(288);
  for (let i = 0; i < 144; i += 1) {
    fixedLitLengths[i] = 8;
  }
  for (let i = 144; i < 256; i += 1) {
    fixedLitLengths[i] = 9;
  }
  for (let i = 256; i < 280; i += 1) {
    fixedLitLengths[i] = 7;
  }
  for (let i = 280; i < 288; i += 1) {
    fixedLitLengths[i] = 8;
  }
  const fixedDistLengths = new Array<number>(32).fill(5);

  return {
    lengthBase,
    lengthExtra,
    distBase,
    distExtra,
    fixedLit: buildHuffman(fixedLitLengths),
    fixedDist: buildHuffman(fixedDistLengths),
  };
}

const DEFLATE_TABLES = createDeflateTables();

function inflateRaw(input: Uint8Array, maxBytes: number): Uint8Array {
  let bytePos = 0;
  let bitBuf = 0;
  let bitCount = 0;
  const output: number[] = [];

  function readBits(count: number): number {
    if (count === 0) {
      return 0;
    }
    while (bitCount < count) {
      if (bytePos >= input.length) {
        throw new Error("Unexpected end of compressed EPUB data.");
      }
      bitBuf |= input[bytePos] << bitCount;
      bytePos += 1;
      bitCount += 8;
    }
    const value = bitBuf & ((1 << count) - 1);
    bitBuf >>>= count;
    bitCount -= count;
    return value;
  }

  function decodeSymbol(table: HuffmanTable): number {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let len = 1; len <= table.maxBits; len += 1) {
      code |= readBits(1);
      const count = table.counts[len];
      if (code - count < first) {
        return table.symbols[index + (code - first)];
      }
      index += count;
      first = (first + count) << 1;
      code <<= 1;
    }
    throw new Error("Invalid Huffman code in compressed EPUB data.");
  }

  function readDynamicTables(): {
    litTable: HuffmanTable;
    distTable: HuffmanTable;
  } {
    const hlit = readBits(5) + 257;
    const hdist = readBits(5) + 1;
    const hclen = readBits(4) + 4;
    if (hlit > 286 || hdist > 32) {
      throw new Error("Invalid dynamic Huffman header in EPUB data.");
    }
    const clLengths = new Array<number>(19).fill(0);
    for (let i = 0; i < hclen; i += 1) {
      clLengths[CL[i]] = readBits(3);
    }
    const clTable = buildHuffman(clLengths);
    const total = hlit + hdist;
    const allLengths: number[] = [];
    while (allLengths.length < total) {
      const sym = decodeSymbol(clTable);
      if (sym < 16) {
        allLengths.push(sym);
      } else if (sym === 16) {
        if (allLengths.length === 0) {
          throw new Error("Invalid repeat code in EPUB Huffman table.");
        }
        const prev = allLengths[allLengths.length - 1];
        const repeat = readBits(2) + 3;
        for (let i = 0; i < repeat; i += 1) {
          allLengths.push(prev);
        }
      } else if (sym === 17) {
        const repeat = readBits(3) + 3;
        for (let i = 0; i < repeat; i += 1) {
          allLengths.push(0);
        }
      } else if (sym === 18) {
        const repeat = readBits(7) + 11;
        for (let i = 0; i < repeat; i += 1) {
          allLengths.push(0);
        }
      } else {
        throw new Error("Invalid code length symbol in EPUB data.");
      }
      if (allLengths.length > total) {
        throw new Error("Huffman code length table overflow in EPUB data.");
      }
    }
    return {
      litTable: buildHuffman(allLengths.slice(0, hlit)),
      distTable: buildHuffman(allLengths.slice(hlit)),
    };
  }

  let isFinal = 0;
  while (isFinal === 0) {
    isFinal = readBits(1);
    const blockType = readBits(2);

    if (blockType === 0) {
      bitBuf = 0;
      bitCount = 0;
      if (bytePos + 4 > input.length) {
        throw new Error("Truncated stored block in EPUB data.");
      }
      const len = input[bytePos] | (input[bytePos + 1] << 8);
      const nlen = input[bytePos + 2] | (input[bytePos + 3] << 8);
      bytePos += 4;
      if ((len ^ 0xffff) !== nlen) {
        throw new Error("Corrupted stored block length in EPUB data.");
      }
      if (bytePos + len > input.length) {
        throw new Error("Unexpected end of stored block in EPUB data.");
      }
      if (output.length + len > maxBytes) {
        throw new Error("EPUB entry exceeds the maximum allowed size.");
      }
      for (let i = 0; i < len; i += 1) {
        output.push(input[bytePos + i]);
      }
      bytePos += len;
      continue;
    }

    if (blockType !== 1 && blockType !== 2) {
      throw new Error("Invalid deflate block type in EPUB data.");
    }

    let litTable = DEFLATE_TABLES.fixedLit;
    let distTable = DEFLATE_TABLES.fixedDist;
    if (blockType === 2) {
      const dynamic = readDynamicTables();
      litTable = dynamic.litTable;
      distTable = dynamic.distTable;
    }

    let blockDone = false;
    while (!blockDone) {
      const sym = decodeSymbol(litTable);
      if (sym < 256) {
        if (output.length + 1 > maxBytes) {
          throw new Error("EPUB entry exceeds the maximum allowed size.");
        }
        output.push(sym);
      } else if (sym === 256) {
        blockDone = true;
      } else {
        const lenIdx = sym - 257;
        if (lenIdx >= DEFLATE_TABLES.lengthBase.length) {
          throw new Error("Invalid length symbol in EPUB data.");
        }
        const length =
          DEFLATE_TABLES.lengthBase[lenIdx] +
          readBits(DEFLATE_TABLES.lengthExtra[lenIdx]);
        const distSym = decodeSymbol(distTable);
        if (distSym >= DEFLATE_TABLES.distBase.length) {
          throw new Error("Invalid distance symbol in EPUB data.");
        }
        const distance =
          DEFLATE_TABLES.distBase[distSym] +
          readBits(DEFLATE_TABLES.distExtra[distSym]);
        if (distance > output.length) {
          throw new Error("Invalid back-reference distance in EPUB data.");
        }
        if (output.length + length > maxBytes) {
          throw new Error("EPUB entry exceeds the maximum allowed size.");
        }
        for (let i = 0; i < length; i += 1) {
          output.push(output[output.length - distance]);
        }
      }
    }
  }

  return new Uint8Array(output);
}

function normalizeArchivePath(path: string): string {
  const cleaned = path.replace(/\\/g, "/");
  const segments = cleaned.split("/");
  const resolved: string[] = [];
  for (const segment of segments) {
    if (segment === "" || segment === ".") {
      continue;
    }
    if (segment === "..") {
      resolved.pop();
      continue;
    }
    resolved.push(segment);
  }
  return resolved.join("/");
}

function unzipArchive(bytes: Uint8Array): Map<string, Uint8Array> {
  if (bytes.length < 22) {
    throw new Error("Invalid EPUB file: archive is too small.");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  let eocdOffset = -1;
  const minOffset = Math.max(0, bytes.length - 22 - 65535);
  for (let pos = bytes.length - 22; pos >= minOffset; pos -= 1) {
    if (view.getUint32(pos, true) === EOCD_SIGNATURE) {
      const commentLen = view.getUint16(pos + 20, true);
      if (pos + 22 + commentLen === bytes.length) {
        eocdOffset = pos;
        break;
      }
    }
  }

  if (eocdOffset === -1) {
    throw new Error("Invalid EPUB file: ZIP directory was not found.");
  }

  const entryCount = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  if (cdOffset + cdSize > eocdOffset) {
    throw new Error("Invalid EPUB file: central directory is out of bounds.");
  }

  const entries = new Map<string, Uint8Array>();
  let totalUncompressed = 0;
  let cursor = cdOffset;

  for (let i = 0; i < entryCount; i += 1) {
    if (cursor + 46 > cdOffset + cdSize) {
      throw new Error("Invalid EPUB file: truncated central directory entry.");
    }
    if (view.getUint32(cursor, true) !== CD_SIGNATURE) {
      throw new Error("Invalid EPUB file: invalid central directory header.");
    }
    const method = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);

    const nameEnd = cursor + 46 + nameLen;
    if (nameEnd + extraLen + commentLen > cdOffset + cdSize) {
      throw new Error("Invalid EPUB file: directory entry exceeds bounds.");
    }
    const rawName = utf8Decoder.decode(bytes.subarray(cursor + 46, nameEnd));
    cursor = nameEnd + extraLen + commentLen;

    if (rawName.endsWith("/")) {
      continue;
    }

    if (localOffset + 30 > bytes.length) {
      throw new Error("Invalid EPUB file: local file header out of bounds.");
    }
    if (view.getUint32(localOffset, true) !== LOCAL_SIGNATURE) {
      throw new Error("Invalid EPUB file: invalid local file header.");
    }
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > bytes.length) {
      throw new Error("Invalid EPUB file: compressed entry is truncated.");
    }

    const slice = bytes.subarray(dataStart, dataEnd);
    const budget = MAX_ARCHIVE_BYTES - totalUncompressed;
    let content: Uint8Array;
    if (method === 0) {
      if (slice.length > budget) {
        throw new Error("EPUB archive exceeds the maximum allowed size.");
      }
      content = slice.slice();
    } else if (method === 8) {
      content = inflateRaw(slice, budget);
    } else {
      throw new Error(
        `Invalid EPUB file: unsupported ZIP compression method ${method}.`,
      );
    }

    totalUncompressed += content.length;
    entries.set(normalizeArchivePath(rawName), content);
  }

  return entries;
}

function getArchiveEntry(
  entries: ReadonlyMap<string, Uint8Array>,
  targetPath: string,
): Uint8Array | undefined {
  const normalized = normalizeArchivePath(targetPath);
  const direct = entries.get(normalized);
  if (direct) {
    return direct;
  }
  const lower = normalized.toLowerCase();
  for (const [key, value] of entries) {
    if (key.toLowerCase() === lower) {
      return value;
    }
  }
  return undefined;
}

function resolveRelativePath(baseFilePath: string, href: string): string {
  const withoutHash = href.split("#")[0].split("?")[0];
  let decoded = withoutHash;
  try {
    decoded = decodeURIComponent(withoutHash);
  } catch {
    decoded = withoutHash;
  }
  const slashIndex = baseFilePath.lastIndexOf("/");
  const baseDir = slashIndex === -1 ? "" : baseFilePath.slice(0, slashIndex);
  const combined = baseDir.length > 0 ? `${baseDir}/${decoded}` : decoded;
  return normalizeArchivePath(combined);
}

function parseXml(xml: string, description: string): Document {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xml, "application/xml");
  if (
    doc.documentElement?.localName.toLowerCase() === "parsererror" ||
    doc.getElementsByTagName("parsererror").length > 0
  ) {
    throw new Error(`Invalid EPUB file: could not parse ${description}.`);
  }
  return doc;
}

function findElementsByLocalName(root: Document | Element, localName: string) {
  const target = localName.toLowerCase();
  const matches: Element[] = [];
  const all = Array.from(root.getElementsByTagName("*"));
  for (const element of all) {
    if (element.localName.toLowerCase() === target) {
      matches.push(element);
    }
  }
  return matches;
}

function extractPlainTextFromElement(root: Node): string {
  const blocks: string[] = [];
  let inlineParts: string[] = [];

  function flushInline(): void {
    if (inlineParts.length === 0) {
      return;
    }
    const joined = inlineParts
      .join("")
      .split("\n")
      .map((line) => line.replace(/[ \t\f\v]+/g, " ").trim())
      .filter((line) => line.length > 0)
      .join("\n")
      .trim();
    inlineParts = [];
    if (joined.length > 0) {
      blocks.push(joined);
    }
  }

  function walk(node: Node): void {
    if (node.nodeType === 3) {
      const value = node.nodeValue;
      if (value) {
        inlineParts.push(value.replace(/\r\n?|\n/g, " "));
      }
      return;
    }
    if (node.nodeType !== 1) {
      return;
    }
    const element = node as Element;
    const tag = element.localName.toLowerCase();
    if (IGNORED_TAGS.has(tag)) {
      return;
    }
    if (tag === "br") {
      inlineParts.push("\n");
      return;
    }
    if (BLOCK_TAGS.has(tag)) {
      flushInline();
      for (const child of Array.from(element.childNodes)) {
        walk(child);
      }
      flushInline();
      return;
    }
    if (CELL_TAGS.has(tag)) {
      inlineParts.push(" ");
      for (const child of Array.from(element.childNodes)) {
        walk(child);
      }
      inlineParts.push(" ");
      return;
    }
    for (const child of Array.from(element.childNodes)) {
      walk(child);
    }
  }

  walk(root);
  flushInline();
  return blocks.join("\n\n");
}

function extractXhtmlChapter(
  xhtml: string,
  fallbackTitle: string,
): { title: string; text: string } {
  const parser = new DOMParser();
  let doc = parser.parseFromString(xhtml, "application/xhtml+xml");
  if (
    doc.documentElement?.localName.toLowerCase() === "parsererror" ||
    doc.getElementsByTagName("parsererror").length > 0
  ) {
    doc = parser.parseFromString(xhtml, "text/html");
  }

  const body =
    findElementsByLocalName(doc, "body")[0] ?? doc.documentElement ?? doc;

  let title = "";
  for (const tag of ["h1", "h2", "h3"]) {
    const heading = findElementsByLocalName(body, tag)[0];
    const headingText = heading?.textContent?.replace(/\s+/g, " ").trim() ?? "";
    if (headingText.length > 0) {
      title = headingText;
      break;
    }
  }
  if (title.length === 0) {
    const docTitle = findElementsByLocalName(doc, "title")[0];
    title = docTitle?.textContent?.replace(/\s+/g, " ").trim() ?? "";
  }
  if (title.length === 0) {
    title = fallbackTitle;
  }

  const text = extractPlainTextFromElement(body);
  return { title, text };
}

function isXhtmlItem(mediaType: string, href: string): boolean {
  const lowerType = mediaType.toLowerCase();
  if (
    lowerType === "application/xhtml+xml" ||
    lowerType === "text/html" ||
    lowerType === "application/xml" ||
    lowerType === "text/xml"
  ) {
    return true;
  }
  if (lowerType.length > 0) {
    return false;
  }
  return /\.(?:xhtml|html|htm|xml)$/i.test(href);
}

function parseEpubBook(bytes: Uint8Array, fallbackTitle: string): Book {
  const entries = unzipArchive(bytes);
  const containerBytes = getArchiveEntry(entries, "META-INF/container.xml");
  if (!containerBytes) {
    throw new Error("Invalid EPUB file: missing META-INF/container.xml.");
  }

  const containerDoc = parseXml(
    utf8Decoder.decode(containerBytes),
    "META-INF/container.xml",
  );
  const rootfile = findElementsByLocalName(containerDoc, "rootfile")[0];
  const opfPathRaw = rootfile?.getAttribute("full-path")?.trim() ?? "";
  if (opfPathRaw.length === 0) {
    throw new Error("Invalid EPUB file: missing OPF rootfile path.");
  }
  const opfPath = normalizeArchivePath(opfPathRaw);
  const opfBytes = getArchiveEntry(entries, opfPath);
  if (!opfBytes) {
    throw new Error(`Invalid EPUB file: OPF document "${opfPath}" not found.`);
  }

  const opfDoc = parseXml(utf8Decoder.decode(opfBytes), opfPath);
  const metadataEl = findElementsByLocalName(opfDoc, "metadata")[0];
  const titleEl = metadataEl
    ? findElementsByLocalName(metadataEl, "title")[0]
    : findElementsByLocalName(opfDoc, "title")[0];
  const bookTitle =
    titleEl?.textContent?.replace(/\s+/g, " ").trim() || fallbackTitle;

  const manifestEl = findElementsByLocalName(opfDoc, "manifest")[0];
  const manifest = new Map<string, { href: string; mediaType: string }>();
  if (manifestEl) {
    for (const item of findElementsByLocalName(manifestEl, "item")) {
      const id = item.getAttribute("id")?.trim() ?? "";
      const href = item.getAttribute("href")?.trim() ?? "";
      const mediaType = item.getAttribute("media-type")?.trim() ?? "";
      if (id.length > 0 && href.length > 0) {
        manifest.set(id, { href, mediaType });
      }
    }
  }

  const spineEl = findElementsByLocalName(opfDoc, "spine")[0];
  if (!spineEl) {
    throw new Error("Invalid EPUB file: missing OPF spine.");
  }

  const chapters: Chapter[] = [];
  for (const itemref of findElementsByLocalName(spineEl, "itemref")) {
    const linear = itemref.getAttribute("linear")?.trim().toLowerCase();
    if (linear === "no") {
      continue;
    }
    const idref = itemref.getAttribute("idref")?.trim() ?? "";
    if (idref.length === 0) {
      continue;
    }
    const manifestItem = manifest.get(idref);
    if (!manifestItem) {
      continue;
    }
    if (!isXhtmlItem(manifestItem.mediaType, manifestItem.href)) {
      continue;
    }

    const itemPath = resolveRelativePath(opfPath, manifestItem.href);
    const itemBytes = getArchiveEntry(entries, itemPath);
    if (!itemBytes) {
      continue;
    }

    const chapterNum = chapters.length + 1;
    const xhtml = utf8Decoder.decode(itemBytes).replace(/^\uFEFF/, "");
    const { title, text } = extractXhtmlChapter(xhtml, `Part ${chapterNum}`);
    const sections = splitIntoSections(text, `ch-${chapterNum}-sec`);
    if (sections.length === 0) {
      continue;
    }
    chapters.push({ title, sections });
  }

  return { title: bookTitle, chapters };
}

function isChapterHeadingLine(
  lines: readonly string[],
  index: number,
  prevBlankOrHeading: boolean,
): boolean {
  if (!prevBlankOrHeading) {
    return false;
  }
  const trimmed = lines[index].trim();
  if (trimmed.length === 0 || trimmed.length > 120) {
    return false;
  }
  if (!CHAPTER_HEADING_RE.test(trimmed)) {
    return false;
  }
  // Reject multi-sentence prose that happens to start with "Chapter".
  const afterKeyword = trimmed.replace(/^(?:CHAPTER|Chapter)\b\s*/, "");
  if (/[.!?]\s+\S/.test(afterKeyword.replace(/^(?:[IVXLCDM]+|\d+)\./, ""))) {
    return false;
  }
  return true;
}

export function parseTxtBook(rawText: string, fallbackTitle: string): Book {
  const normalized = rawText.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (normalized.trim().length === 0) {
    return { title: fallbackTitle, chapters: [] };
  }

  const lines = normalized.split("\n");
  const rawChapters: { title: string; lines: string[] }[] = [];
  let current: { title: string; lines: string[] } | null = null;
  let prevBlankOrHeading = true;

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (isChapterHeadingLine(lines, i, prevBlankOrHeading)) {
      let title = trimmed;
      if (BARE_CHAPTER_HEADING_RE.test(trimmed) && i + 1 < lines.length) {
        const nextTrimmed = lines[i + 1].trim();
        const afterNextBlank =
          i + 2 >= lines.length || lines[i + 2].trim().length === 0;
        if (
          nextTrimmed.length > 0 &&
          nextTrimmed.length <= 80 &&
          afterNextBlank &&
          !CHAPTER_HEADING_RE.test(nextTrimmed)
        ) {
          title = `${trimmed} ${nextTrimmed}`;
          i += 1;
        }
      }
      current = { title, lines: [] };
      rawChapters.push(current);
      prevBlankOrHeading = true;
      continue;
    }

    if (current !== null) {
      current.lines.push(lines[i]);
    }
    prevBlankOrHeading = trimmed.length === 0;
  }

  if (rawChapters.length === 0) {
    const sections = splitIntoSections(normalized, "ch-1-sec");
    if (sections.length === 0) {
      return { title: fallbackTitle, chapters: [] };
    }
    return {
      title: fallbackTitle,
      chapters: [{ title: "Document", sections }],
    };
  }

  const chapters: Chapter[] = [];
  for (const item of rawChapters) {
    const body = item.lines.join("\n").trim();
    if (body.length === 0) {
      continue;
    }
    const chapterNum = chapters.length + 1;
    const sections = splitIntoSections(body, `ch-${chapterNum}-sec`);
    if (sections.length === 0) {
      continue;
    }
    chapters.push({ title: item.title, sections });
  }

  return { title: fallbackTitle, chapters };
}

function titleFromFileName(name: string): string {
  const stripped = name
    .replace(/^.*[/\\]/, "")
    .replace(/\.[^.]+$/, "")
    .trim();
  return stripped.length > 0 ? stripped : "Untitled";
}

function detectBookFormat(file: File): "txt" | "epub" | "pdf" {
  const name = typeof file.name === "string" ? file.name.trim() : "";
  const mime = typeof file.type === "string" ? file.type.trim() : "";
  const lowerName = name.toLowerCase();
  const dotIndex = lowerName.lastIndexOf(".");
  const ext = dotIndex > 0 ? lowerName.slice(dotIndex) : "";

  if (ext === ".txt") {
    return "txt";
  }
  if (ext === ".epub") {
    return "epub";
  }
  if (ext === ".pdf") {
    return "pdf";
  }
  if (ext.length > 0) {
    throw new UnsupportedFile(
      `Unsupported file type "${ext}". Only .txt, .epub and .pdf files are supported.`,
      name,
      mime,
    );
  }

  const baseMime = mime.split(";")[0].trim().toLowerCase();
  if (baseMime === "text/plain") {
    return "txt";
  }
  if (baseMime === "application/epub+zip") {
    return "epub";
  }

  throw new UnsupportedFile(
    "Unsupported file type. Only .txt and .epub files are supported.",
    name,
    mime,
  );
}

async function readFileBytes(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === "function") {
    return new Uint8Array(await file.arrayBuffer());
  }
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (
        typeof result === "object" &&
        result !== null &&
        "byteLength" in result
      ) {
        resolve(new Uint8Array(result as ArrayBuffer));
        return;
      }
      reject(new Error("Could not read file bytes."));
    };
    reader.onerror = () => {
      reject(reader.error ?? new Error("Could not read file."));
    };
    reader.readAsArrayBuffer(file);
  });
}

export async function loadBook(file: File): Promise<Book> {
  if (
    typeof file !== "object" ||
    file === null ||
    typeof file.name !== "string"
  ) {
    throw new UnsupportedFile(
      "Unsupported file input. Provide a .txt or .epub File.",
    );
  }

  const format = detectBookFormat(file);
  if (format === "pdf") {
    // Imported only here, so pdf.js and its worker are fetched when a PDF is
    // opened and never on the first page load or for .txt and .epub files.
    const { loadPdf } = await import("./pdf");
    return pdfToBook(await loadPdf(file));
  }

  const title = titleFromFileName(file.name);
  const bytes = await readFileBytes(file);

  const book =
    format === "txt"
      ? parseTxtBook(utf8Decoder.decode(bytes), title)
      : parseEpubBook(bytes, title);
  if (book.chapters.every((chapter) => chapter.sections.length === 0)) {
    throw new NoTextFile();
  }
  return book;
}

function pdfToBook(pdf: PdfBook): Book {
  return {
    title: pdf.title,
    chapters: pdf.chapters.map((chapter, index) => ({
      title: chapter.title,
      sections: splitIntoSections(chapter.text, `chapter-${index + 1}`),
    })),
  };
}

export function loadSampleBook(): Book {
  return parseTxtBook(sampleBookText, SAMPLE_BOOK_TITLE);
}
