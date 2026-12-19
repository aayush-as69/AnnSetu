// Handover QR codes encode annsetu://verify?a=<allocation>&k=<pickup|delivery>&c=<6 digits>.
// Returns the code only when the QR belongs to this allocation and handover kind.
export function qrCode(data, id, kind) {
  try {
    const u = new URL(data),
      p = u.searchParams;
    if (
      u.protocol === "annsetu:" &&
      u.hostname === "verify" &&
      p.get("a") === id &&
      p.get("k") === kind &&
      /^\d{6}$/.test(p.get("c"))
    )
      return p.get("c");
  } catch {}
  return null;
}
