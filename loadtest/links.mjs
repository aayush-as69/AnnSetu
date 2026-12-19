import "dotenv/config";
// Mints one-tap accept links for open load-test proposals (what the WhatsApp alert would carry),
// so k6 can exercise /a/<token>. Run while the donor scenario is creating food:
//   DATABASE_URL=... APP_URL=https://staging.example node --import ./scripts/register.mjs loadtest/links.mjs > loadtest/links.json
import { and, eq, isNull, like } from "drizzle-orm";
import { db, pool } from "../src/db/index.js";
import * as s from "../src/db/schema.js";
import { decisionLink } from "../src/server/onetap.js";

try {
  const rows = await db
    .select({ a: s.allocations })
    .from(s.allocations)
    .innerJoin(s.organizations, eq(s.organizations.id, s.allocations.recipientOrgId))
    .where(
      and(
        eq(s.allocations.mode, "live"),
        eq(s.allocations.state, "RESERVED"),
        isNull(s.allocations.recipientAcceptedAt),
        like(s.organizations.name, "Load test ngo %"),
      ),
    )
    .limit(500);
  const base = (process.env.APP_URL || "http://localhost:3000").replace(/\/$/, "");
  const links = [];
  for (const { a } of rows) links.push((await decisionLink("live", a, base)).slice(base.length + 3)); // the token after /a/
  process.stdout.write(JSON.stringify(links));
} finally {
  await pool.end();
}
