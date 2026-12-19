// Structured logs: one JSON object per line on stdout, so a log drain can filter by level,
// route or correlationId. Never pass request bodies, cookies or secrets in `fields`.
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const threshold = () => LEVELS[process.env.LOG_LEVEL] ?? LEVELS.info;

export function log(level, msg, fields = {}) {
  if ((LEVELS[level] ?? LEVELS.info) < threshold()) return;
  const { err, ...rest } = fields;
  const entry = { time: new Date().toISOString(), level, msg, ...rest };
  if (err) entry.err = { name: err.name, message: err.message, code: err.code, stack: err.stack };
  console.log(JSON.stringify(entry));
}

export const logger = {
  debug: (msg, f) => log("debug", msg, f),
  info: (msg, f) => log("info", msg, f),
  warn: (msg, f) => log("warn", msg, f),
  error: (msg, f) => log("error", msg, f),
};
