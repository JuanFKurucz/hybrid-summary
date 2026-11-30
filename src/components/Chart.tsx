import { useId } from "react";

export interface ChartProps {
  readonly title: string;
  readonly labels: readonly string[];
  readonly values: readonly number[];
}

const WIDTH = 360;
const LABEL_WIDTH = 120;
const VALUE_WIDTH = 36;
const ROW = 24;
const BAR = 14;
const MAX_LABEL = 16;

const TAIL = 10;

/** Shorten in the middle so a trailing number ("section 2") survives. */
function short(label: string): string {
  if (label.length <= MAX_LABEL) return label;
  return `${label.slice(0, MAX_LABEL - 1 - TAIL)}…${label.slice(-TAIL)}`;
}

/** A small horizontal bar chart in plain SVG, with the same numbers in a table. */
export function Chart({ title, labels, values }: ChartProps) {
  const id = useId();
  const lowest = Math.min(0, ...values);
  const highest = Math.max(0, ...values);
  const span = highest - lowest || 1;
  const plot = WIDTH - LABEL_WIDTH - VALUE_WIDTH;
  const scale = plot / span;
  const zero = LABEL_WIDTH + (0 - lowest) * scale;

  return (
    <figure className="chart" data-testid="chart">
      <figcaption id={`${id}-title`} className="chart-title">
        {title}
      </figcaption>
      <svg
        role="img"
        aria-labelledby={`${id}-title`}
        viewBox={`0 0 ${WIDTH} ${labels.length * ROW}`}
        className="chart-svg"
      >
        <title>{title}</title>
        {labels.map((label, i) => {
          const value = values[i];
          const width = Math.abs(value) * scale;
          const x = value >= 0 ? zero : zero - width;
          const y = i * ROW;
          return (
            <g key={`${i}:${label}`}>
              <text
                x={LABEL_WIDTH - 6}
                y={y + ROW / 2}
                textAnchor="end"
                dominantBaseline="central"
                className="chart-label"
              >
                <title>{label}</title>
                {short(label)}
              </text>
              <rect
                x={x}
                y={y + (ROW - BAR) / 2}
                width={width}
                height={BAR}
                rx="2"
                className="chart-bar"
              />
              <text
                x={Math.max(x + width, zero) + 4}
                y={y + ROW / 2}
                dominantBaseline="central"
                className="chart-value"
              >
                {value}
              </text>
            </g>
          );
        })}
      </svg>
      <details className="chart-table">
        <summary>Show as a table</summary>
        <table>
          <caption className="visually-hidden">{title}</caption>
          <thead>
            <tr>
              <th scope="col">Item</th>
              <th scope="col">Value</th>
            </tr>
          </thead>
          <tbody>
            {labels.map((label, i) => (
              <tr key={`${i}:${label}`}>
                <th scope="row">{label}</th>
                <td>{values[i]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
