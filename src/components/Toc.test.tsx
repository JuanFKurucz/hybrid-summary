import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Book } from "../book/book";
import { Toc } from "./Toc";

afterEach(cleanup);

const words = (n: number) => Array.from({ length: n }, () => "word").join(" ");

const sampleBook: Book = {
  title: "Sample",
  chapters: [
    {
      title: "Chapter 1",
      sections: [
        { id: "c1-s1", text: words(1000) },
        { id: "c1-s2", text: words(10) },
      ],
    },
    {
      title: "Chapter 2",
      sections: [{ id: "c2-s1", text: words(1001) }],
    },
  ],
};

it("shows each section's reading time at 250 wpm by default", () => {
  render(
    <Toc
      book={sampleBook}
      chapterIndex={0}
      sectionIndex={0}
      onSelect={vi.fn()}
    />,
  );
  const buttons = screen.getAllByRole("button");
  expect(buttons).toHaveLength(3);
  expect(buttons[0].textContent).toContain("4 min");
  expect(buttons[0].getAttribute("aria-label")).toBe(
    "Chapter 1, section 1, 4 min read",
  );
  expect(buttons[0].getAttribute("aria-current")).toBe("true");
  expect(buttons[1].textContent).toContain("1 min");
  expect(buttons[1].getAttribute("aria-current")).toBeNull();
  expect(buttons[2].textContent).toContain("5 min");
});

it("updates reading times when wpm changes and guards invalid wpm", () => {
  const { rerender } = render(
    <Toc
      book={sampleBook}
      chapterIndex={0}
      sectionIndex={0}
      wpm={500}
      onSelect={vi.fn()}
    />,
  );
  expect(screen.getAllByRole("button")[0].textContent).toContain("2 min");
  expect(screen.getAllByRole("button")[2].textContent).toContain("3 min");

  rerender(
    <Toc
      book={sampleBook}
      chapterIndex={0}
      sectionIndex={0}
      wpm={0}
      onSelect={vi.fn()}
    />,
  );
  expect(screen.getAllByRole("button")[0].textContent).toContain("4 min");
});

it("calls onSelect with the clicked chapter and section index", () => {
  const onSelect = vi.fn();
  render(
    <Toc
      book={sampleBook}
      chapterIndex={0}
      sectionIndex={0}
      onSelect={onSelect}
    />,
  );
  fireEvent.click(screen.getAllByRole("button")[2]);
  expect(onSelect).toHaveBeenCalledWith(1, 0);
});
