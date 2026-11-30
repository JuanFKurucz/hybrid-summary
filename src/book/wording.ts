import type { Book } from "./book";
import { SAMPLE_BOOK_TITLE } from "./load";

/** True only for the built-in sample book; a file the reader opened is never the sample. */
export function isSampleBook(book: Book | null): boolean {
  return book?.title === SAMPLE_BOOK_TITLE;
}

/**
 * The words screens use for the open document. The sample is a novel, so it keeps
 * "book" and "chapter"; anything the reader opened gets neutral words, because it
 * may be a contract or a report.
 */
export function wordingFor(sample: boolean) {
  return sample
    ? { doc: "book", unit: "chapter", Unit: "Chapter" }
    : { doc: "document", unit: "part", Unit: "Part" };
}
