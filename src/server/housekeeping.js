// Nightly housekeeping, once per IST day: expired sessions and password-reset tokens.
import { and, eq, lt, or, isNotNull } from "drizzle-orm";
import { db } from "@/db";
import * as s from "@/db/schema";
import { istDay } from "@/lib/engine/ist";

export async function purgeExpiredSessions({ now = new Date(), force = false } = {}) {
  const day = istDay(now);
  const key = "sessions_purged_day";
  const [done] = await db
    .select()
    .from(s.settings)
    .where(and(eq(s.settings.mode, "live"), eq(s.settings.key, key)));
  if (!force && done?.value === day) return { skipped: "already ran today", day };
  const sessions = await db.delete(s.sessions).where(lt(s.sessions.expiresAt, now)).returning({ id: s.sessions.id });
  const resets = await db
    .delete(s.passwordResets)
    .where(or(lt(s.passwordResets.expiresAt, now), isNotNull(s.passwordResets.usedAt)))
    .returning({ id: s.passwordResets.id });
  await db
    .insert(s.settings)
    .values({ mode: "live", key, value: day })
    .onConflictDoUpdate({ target: [s.settings.mode, s.settings.key], set: { value: day, updatedAt: new Date() } });
  return { day, sessions: sessions.length, passwordResets: resets.length };
}
