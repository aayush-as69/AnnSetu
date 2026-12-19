import "dotenv/config";
// Creates load-test accounts in a STAGING database (never production): verified donors, NGOs and
// volunteers in Greater Noida with one password, and writes loadtest/users.json for k6.
//   DATABASE_URL=postgres://.../staging LOADTEST_PASSWORD=... node --import ./scripts/register.mjs loadtest/setup.mjs
// Re-running reuses the accounts. Remove them with: node --import ./scripts/register.mjs loadtest/setup.mjs --remove
import fs from "node:fs";
import { and, eq, like } from "drizzle-orm";
import { db, pool } from "../src/db/index.js";
import * as s from "../src/db/schema.js";
import { hashPassword } from "../src/server/auth.js";

if (process.env.ANNSETU_ENV === "production")
  throw Error("Refusing to create load-test accounts with ANNSETU_ENV=production");
const password = process.env.LOADTEST_PASSWORD || "";
if (password.length < 12) throw Error("Set LOADTEST_PASSWORD (12+ characters)");
const DOMAIN = "loadtest.annsetu.invalid"; // .invalid never resolves, so nothing can be emailed
const COUNTS = { donor: 10, ngo: 10, volunteer: 15 };
const jitter = (n) => n + (Math.random() - 0.5) * 0.04;

try {
  if (process.argv.includes("--remove")) {
    const users = await db
      .select()
      .from(s.users)
      .where(like(s.users.email, `%@${DOMAIN}`));
    for (const u of users) {
      await db.delete(s.volunteers).where(eq(s.volunteers.userId, u.id));
      await db.delete(s.users).where(eq(s.users.id, u.id));
      if (u.orgId)
        await db
          .delete(s.organizations)
          .where(eq(s.organizations.id, u.orgId))
          .catch(() => {});
    }
    console.log(`removed ${users.length} load-test users`);
  } else {
    const passwordHash = await hashPassword(password);
    const out = { password: "(LOADTEST_PASSWORD)", donor: [], ngo: [], volunteer: [] };
    for (const [role, n] of Object.entries(COUNTS)) {
      for (let i = 1; i <= n; i++) {
        const email = `${role}${i}@${DOMAIN}`;
        let [u] = await db
          .select()
          .from(s.users)
          .where(and(eq(s.users.mode, "live"), eq(s.users.email, email)));
        if (!u) {
          let orgId = null;
          if (role !== "volunteer") {
            const [o] = await db
              .insert(s.organizations)
              .values({
                mode: "live",
                kind: role,
                subtype: role === "donor" ? "restaurant" : "shelter",
                name: `Load test ${role} ${i}`,
                area: "Knowledge Park II, Greater Noida",
                city: "Greater Noida",
                lat: jitter(28.4625),
                lng: jitter(77.4905),
                verification: "verified",
                ...(role === "ngo"
                  ? {
                      capacityMealsPerDay: 100000,
                      capacityRemaining: 100000,
                      demandMeals: 100000,
                      openFrom: "00:00",
                      openTo: "23:59",
                      dietaryAccepts: ["veg", "nonveg", "jain"],
                    }
                  : {}),
              })
              .returning();
            orgId = o.id;
          }
          [u] = await db
            .insert(s.users)
            .values({ mode: "live", email, name: `Load ${role} ${i}`, role, orgId, passwordHash })
            .returning();
          if (orgId) await db.update(s.organizations).set({ ownerUserId: u.id }).where(eq(s.organizations.id, orgId));
          if (role === "volunteer") {
            await db.insert(s.volunteers).values({
              mode: "live",
              userId: u.id,
              name: `Load volunteer ${i}`,
              vehicle: "car",
              capacityMeals: 200,
              verifiedCapacityMeals: 200,
              area: "Knowledge Park II, Greater Noida",
              lat: jitter(28.4625),
              lng: jitter(77.4905),
              verification: "verified",
              available: true,
              reliability: 0.95,
            });
          }
        }
        out[role].push(email);
      }
    }
    fs.writeFileSync("loadtest/users.json", JSON.stringify(out, null, 2));
    console.log(
      `users ready: ${Object.entries(COUNTS)
        .map(([r, n]) => `${n} ${r}`)
        .join(", ")}; wrote loadtest/users.json`,
    );
  }
} finally {
  await pool.end();
}
