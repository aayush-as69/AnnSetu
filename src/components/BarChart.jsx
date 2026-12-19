// Small accessible SVG bar chart (replaces Recharts for the one chart the app draws).
// Each bar is focusable and labelled; a visually hidden table carries the same numbers.
export function BarChart({ data, x, y, label, unit = "", height = 200 }) {
  const W = 640,
    H = height,
    pad = { t: 12, r: 8, b: 26, l: 34 };
  const max = Math.max(1, ...data.map((d) => d[y]));
  const step = Math.pow(10, Math.floor(Math.log10(max)));
  const top = Math.ceil(max / step) * step;
  const ticks = [0, top / 2, top];
  const bw = (W - pad.l - pad.r) / Math.max(1, data.length);
  const yPos = (v) => pad.t + (H - pad.t - pad.b) * (1 - v / top);
  return (
    <figure>
      <svg
        className="barchart w-full"
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={label}
        preserveAspectRatio="none"
      >
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={W - pad.r} y1={yPos(t)} y2={yPos(t)} />
            <text x={pad.l - 6} y={yPos(t) + 4} textAnchor="end">
              {t}
            </text>
          </g>
        ))}
        {data.map((d, i) => {
          const h = Math.max(0, H - pad.b - yPos(d[y]));
          return (
            <g key={d[x]}>
              <rect
                className="bar"
                x={pad.l + i * bw + bw * 0.15}
                y={yPos(d[y])}
                width={bw * 0.7}
                height={h}
                rx={4}
                tabIndex={0}
                aria-label={`${d[x]}: ${d[y]}${unit}`}
              >
                <title>{`${d[x]}: ${d[y]}${unit}`}</title>
              </rect>
              {(data.length <= 14 || i % 2 === 0) && (
                <text x={pad.l + i * bw + bw / 2} y={H - 8} textAnchor="middle">
                  {d[x]}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      {/* Tables ignore sr-only's 1px width, so the clipping wrapper is a div. */}
      <div className="sr-only">
        <table>
          <caption>{label}</caption>
          <tbody>
            {data.map((d) => (
              <tr key={d[x]}>
                <th scope="row">{d[x]}</th>
                <td>
                  {d[y]}
                  {unit}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </figure>
  );
}
