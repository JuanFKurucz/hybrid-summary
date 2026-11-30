import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { findPassage, splitEvidence } from "../ai/reader";
import { Evidence } from "./AiPanel";
import { Reader, type ReaderProps } from "./Reader";

afterEach(cleanup);

const SECTION = "The fox ran home.\n\nIt crossed the old river at dawn.";

function readerProps(): ReaderProps {
  return {
    chapterTitle: "Chapter 1",
    section: { id: "s1", text: SECTION },
    sectionNumber: 1,
    sectionCount: 1,
    chapterWords: 20,
    summary: null,
    wpm: 250,
    onWpmChange: () => undefined,
    keyPointsFirst: false,
    onKeyPointsFirstChange: () => undefined,
    scale: 2,
    onScaleChange: () => undefined,
  };
}

it("splits the evidence line off an answer", () => {
  expect(
    splitEvidence('It crossed.\nEvidence: "crossed the old river"'),
  ).toEqual({ answer: "It crossed.", quote: "crossed the old river" });
  expect(splitEvidence("No idea.\nEvidence: none").quote).toBeNull();
  expect(splitEvidence("Plain answer").quote).toBeNull();
});

it("finds only quotes that appear word for word, ignoring spacing", () => {
  expect(findPassage(SECTION, "crossed  the old\nriver")).not.toBeNull();
  expect(findPassage(SECTION, "crossed the new river")).toBeNull();
  expect(findPassage(SECTION, "fox")).toBeNull();
});

it("never presents an unmatched quote as evidence", () => {
  render(
    <Evidence
      text={'Yes.\nEvidence: "swam the wide ocean"'}
      sectionText={SECTION}
    />,
  );
  expect(screen.queryByTestId("evidence")).toBeNull();
  expect(screen.getByTestId("evidence-none")).toBeTruthy();
  expect(screen.queryByText(/swam the wide ocean/)).toBeNull();
});

it("highlights the exact passage in the section when the link is used", () => {
  render(
    <>
      <Reader {...readerProps()} />
      <Evidence
        text={'Yes.\nEvidence: "crossed the old river"'}
        sectionText={SECTION}
      />
    </>,
  );
  expect(screen.queryByTestId("evidence-mark")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show in section text" }));
  expect(screen.getByTestId("evidence-mark").textContent).toBe(
    "crossed the old river",
  );
});
