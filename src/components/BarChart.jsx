// Small accessible bar chart drawn with HTML, so its labels stay readable at any width
// (an SVG viewBox shrinks text on a phone). Each bar is focusable and labelled; a visually
// hidden table carries the same numbers.
const DAY = /^(?:\d{4}-)?(\d{2})-(\d{2})$/;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const short = (v) => {
  const m = DAY.exec(String(v));
  return m ? `${Number(m[2])} ${MONTHS[Number(m[1]) - 1]}` : String(v);
};

export function BarChart({ data, x, y, label, unit = "", height = 180 }) {
  const max = Math.max(1, ...data.map((d) => d[y]));
  const step = Math.pow(10, Math.floor(Math.log10(max)));
  const top = Math.ceil(max / step) * step;
  // On a phone every third day is labelled; wider screens label every day (every other past 14).
  const every = data.length > 14 ? 2 : 1;
  return (
    <figure className="barchart" aria-label={label}>
      <div className="flex gap-2">
        <div
          className="flex shrink-0 flex-col justify-between pb-6 text-right text-xs text-charcoal-70 tabular"
          style={{ height }}
          aria-hidden="true"
        >
          <span>{top}</span>
          <span>{top / 2}</span>
          <span>0</span>
        </div>
        <div className="min-w-0 flex-1">
          <div className="barchart-plot relative flex items-end gap-[3px] sm:gap-1.5" style={{ height: height - 24 }}>
            {data.map((d) => {
              const v = d[y];
              const text = `${short(d[x])}: ${v}${unit}`;
              return (
                <div key={d[x]} className="flex h-full min-w-0 flex-1 items-end">
                  <span
                    className="bar block w-full rounded-t-md"
                    style={{ height: `${(v / top) * 100}%`, minHeight: v > 0 ? 3 : 0 }}
                    tabIndex={0}
                    role="img"
                    aria-label={text}
                    title={text}
                  />
                </div>
              );
            })}
          </div>
          <div className="mt-1.5 flex gap-[3px] text-xs text-charcoal-70 sm:gap-1.5" aria-hidden="true">
            {data.map((d, i) => (
              <span
                key={d[x]}
                className={`min-w-0 flex-1 overflow-visible whitespace-nowrap text-center ${
                  i % 3 === 0 ? "" : "max-sm:invisible"
                } ${i % every === 0 ? "" : "invisible"}`}
              >
                {short(d[x])}
              </span>
            ))}
          </div>
        </div>
      </div>
      {/* Tables ignore sr-only's 1px width, so the clipping wrapper is a div. */}
      <div className="sr-only">
        <table>
          <caption>{label}</caption>
          <tbody>
            {data.map((d) => (
              <tr key={d[x]}>
                <th scope="row">{short(d[x])}</th>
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
