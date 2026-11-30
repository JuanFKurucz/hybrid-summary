import type { Book } from "../book/book";
import { countWords } from "../book/sections";
import { readingMinutes } from "./Reader";

const DEFAULT_WPM = 250;

export interface TocProps {
  readonly book: Book;
  readonly chapterIndex: number;
  readonly sectionIndex: number;
  readonly wpm?: number;
  readonly onSelect: (chapterIndex: number, sectionIndex: number) => void;
}

/** Chapters, then the sections inside each. Plain buttons: Tab and Enter work. */
export function Toc({
  book,
  chapterIndex,
  sectionIndex,
  wpm = DEFAULT_WPM,
  onSelect,
}: TocProps) {
  const pace = Number.isFinite(wpm) && wpm > 0 ? wpm : DEFAULT_WPM;
  return (
    <nav className="toc" aria-label="Contents">
      <h2 className="panel-heading">Contents</h2>
      <ol className="toc-chapters">
        {book.chapters.map((chapter, c) => (
          <li key={`${c}-${chapter.title}`}>
            <p className="toc-chapter">{chapter.title}</p>
            <ol className="toc-sections">
              {chapter.sections.map((section, s) => {
                const current = c === chapterIndex && s === sectionIndex;
                const minutes = readingMinutes(countWords(section.text), pace);
                const sectionLabel = `${chapter.title}, section ${s + 1}`;
                return (
                  <li key={section.id}>
                    <button
                      type="button"
                      className="toc-section"
                      aria-current={current ? "true" : undefined}
                      aria-label={`${sectionLabel}, ${minutes} min read`}
                      onClick={() => onSelect(c, s)}
                    >
                      Section {s + 1}
                      <span className="toc-meta">{minutes} min</span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </li>
        ))}
      </ol>
    </nav>
  );
}
