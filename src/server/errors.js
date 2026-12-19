export class AppError extends Error {
  constructor(code, message, status = 400, extra = undefined) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.status = status;
    this.extra = extra;
  }
}
export const notFound = (what = "Resource") => new AppError("NOT_FOUND", `${what} not found`, 404);
export const forbidden = (msg = "You do not have permission to do this") => new AppError("FORBIDDEN", msg, 403);
export const conflict = (msg, code = "CONFLICT", extra) => new AppError(code, msg, 409, extra);
export const badRequest = (msg, code = "BAD_REQUEST", extra) => new AppError(code, msg, 400, extra);

// Redact sensitive values before logging or storing details.
const SENSITIVE = /(password|token|secret|code|otp|authorization|cookie|phone|idLast4|address)/i;
export function redact(value, depth = 0) {
  if (value == null || depth > 4) return value;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, SENSITIVE.test(k) ? "[redacted]" : redact(v, depth + 1)]),
    );
  }
  return value;
}
