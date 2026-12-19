// Data retention, run by the jobs: contact messages and quick reports are deleted 180 days
// after they were received. The privacy page states exactly this.
import { lt } from "drizzle-orm";
import { db } from "@/db";
import * as s from "@/db/schema";

export const RETENTION_DAYS = 180;

export async function applyRetention({ now = new Date() } = {}) {
  const cutoff = new Date(now.getTime() - RETENTION_DAYS * 86400000);
  const messages = await db
    .delete(s.contactMessages)
    .where(lt(s.contactMessages.createdAt, cutoff))
    .returning({ id: s.contactMessages.id });
  const leads = await db.delete(s.leads).where(lt(s.leads.createdAt, cutoff)).returning({ id: s.leads.id });
  return { contactMessages: messages.length, leads: leads.length };
}
