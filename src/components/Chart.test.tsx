import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { Chart } from "./Chart";

afterEach(cleanup);

it("draws one bar per item, named by its title, with a table of the same numbers", () => {
  const { container } = render(
    <Chart title="Who appears" labels={["Alice", "Rabbit"]} values={[3, 1]} />,
  );
  const svg = screen.getByRole("img", { name: "Who appears" });
  expect(svg.tagName.toLowerCase()).toBe("svg");
  expect(container.querySelectorAll("rect")).toHaveLength(2);
  const table = screen.getByRole("table", { hidden: true });
  const rows = within(table).getAllByRole("row", { hidden: true });
  expect(rows.map((r) => r.textContent)).toEqual([
    "ItemValue",
    "Alice3",
    "Rabbit1",
  ]);
});

it("scales bars to the largest value and survives zeros and negatives", () => {
  const { container } = render(
    <Chart title="Mixed" labels={["a", "b", "c"]} values={[0, 4, -2]} />,
  );
  const widths = [...container.querySelectorAll("rect")].map((r) =>
    Number(r.getAttribute("width")),
  );
  expect(widths[0]).toBe(0);
  expect(widths[1]).toBeCloseTo(widths[2] * 2);
  for (const w of widths) expect(Number.isFinite(w)).toBe(true);
});

it("keeps the section number when a long label is shortened", () => {
  const { container } = render(
    <Chart
      title="Sections"
      labels={["Chapter 1, section 1", "Chapter 1, section 2"]}
      values={[3, 1]}
    />,
  );
  const labels = [...container.querySelectorAll("text.chart-label")].map(
    (t) => t.lastChild?.textContent,
  );
  expect(labels[0]).not.toBe(labels[1]);
  expect(labels[0]).toMatch(/section 1$/);
  expect(labels[1]).toMatch(/section 2$/);
  expect(labels[0]?.length).toBeLessThanOrEqual(16);
});

it("renders all-zero data without NaN", () => {
  const { container } = render(
    <Chart title="Zeros" labels={["a"]} values={[0]} />,
  );
  expect(container.innerHTML).not.toContain("NaN");
});
