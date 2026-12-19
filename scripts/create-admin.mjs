import "dotenv/config";
// Usage: ADMIN_EMAIL=... ADMIN_PASSWORD=... npm run create-admin
// Admin accounts are never self-registered. Creates (or resets the password of) a LIVE-mode admin.
import { eq, and } from "drizzle-orm";
import { db } from "../src/db/index.js";
import * as s from "../src/db/schema.js";
import { hashPassword } from "../src/server/auth.js";
const email = (process.env.ADMIN_EMAIL || "").toLowerCase();
const password = process.env.ADMIN_PASSWORD || "";
if (!email || password.length < 12) {
  console.error("Set ADMIN_EMAIL and ADMIN_PASSWORD (>= 12 chars)");
  process.exit(1);
}
const passwordHash = await hashPassword(password);
const [u] = await db
  .select()
  .from(s.users)
  .where(and(eq(s.users.mode, "live"), eq(s.users.email, email)))
  .limit(1);
if (u) await db.update(s.users).set({ passwordHash, role: "admin" }).where(eq(s.users.id, u.id));
else await db.insert(s.users).values({ mode: "live", email, name: "Administrator", role: "admin", passwordHash });
console.log("Admin ready:", email);
process.exit(0);
