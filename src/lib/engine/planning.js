// Same-weekday average: what usually happens on this weekday. byAge maps "days ago" (1 =
// yesterday) to meals; today's weekday falls on ages 7, 14, 21 and 28. A day inside the recorded
// history with no record counts as 0; at least two weeks of history are needed.
export function weekdayAverage(byAge, { weeks = 4, minWeeks = 2 } = {}) {
  const ages = [...byAge.keys()];
  if (!ages.length) return { method: "same-weekday average", weeks: 0, meals: null };
  const oldest = Math.max(...ages);
  const samples = [];
  for (let w = 1; w <= weeks; w++) if (w * 7 <= oldest) samples.push(byAge.get(w * 7) || 0);
  if (samples.length < minWeeks) return { method: "same-weekday average", weeks: samples.length, meals: null };
  return {
    method: "same-weekday average",
    weeks: samples.length,
    meals: Math.round(samples.reduce((a, b) => a + b, 0) / samples.length),
  };
}

// Ridge regression on daily meal counts, with trend and weekly seasonality (kept for reference;
// the dashboards use weekdayAverage, which is easier to explain).
// The intercept is unpenalised. Missing days are zero only after the first recorded day.
export function forecast(values) {
  const n = values.length;
  if (n < 7) return { method: "insufficient", days: n, meals: null };
  if (n < 21)
    return {
      method: "7-day mean",
      days: n,
      meals: Math.round(values.slice(-7).reduce((a, b) => a + b, 0) / 7),
    };
  const x = (i) => [1, i / n, Math.sin((2 * Math.PI * i) / 7), Math.cos((2 * Math.PI * i) / 7)];
  const matrix = x(0).map((_, j) =>
    [0, 1, 2, 3, 4].map((k) =>
      values.reduce((sum, v, i) => sum + x(i)[j] * (k === 4 ? v : x(i)[k]), j === k && k > 0 ? 1 : 0),
    ),
  );
  for (let j = 0; j < 4; j++) {
    const denom = matrix[j][j];
    matrix[j] = matrix[j].map((v) => v / denom);
    for (let i = 0; i < 4; i++)
      if (i !== j) {
        const f = matrix[i][j];
        matrix[i] = matrix[i].map((v, k) => v - f * matrix[j][k]);
      }
  }
  return {
    method: "weekly ridge regression",
    days: n,
    meals: Math.max(0, Math.round(x(n).reduce((s, v, j) => s + v * matrix[j][4], 0))),
  };
}
