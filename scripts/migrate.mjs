import "dotenv/config";
// Applies the versioned SQL migrations in ./drizzle (replaces `drizzle-kit push` for deployments).
// Uses drizzle-orm's migrator, so it works in the production image without drizzle-kit.
//
// Databases created earlier with `npm run db:push` already have the tables but no migration
// history. Align them once with `npm run db:push`, then run
// `npm run db:migrate -- --adopt-push-db` to record the baseline as applied.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set (see .env.example)");
  process.exit(1);
}
const folder = path.resolve("drizzle");
const pool = new pg.Pool({ connectionString: url, max: 1 });
try {
  const q = (sql, params) => pool.query(sql, params).then((r) => r.rows);
  const [{ tables }] = await q(
    `select count(*)::int as tables from information_schema.tables where table_schema = 'public' and table_name = 'organizations'`,
  );
  const [{ history }] = await q(
    `select count(*)::int as history from information_schema.tables where table_schema = 'drizzle' and table_name = '__drizzle_migrations'`,
  );
  const applied = history ? (await q(`select count(*)::int as n from drizzle.__drizzle_migrations`))[0].n : 0;
  if (tables && !applied) {
    if (!process.argv.includes("--adopt-push-db")) {
      console.error(
        "This database was created with db:push and has no migration history.\nRun `npm run db:push` to align it with the schema, then `npm run db:migrate -- --adopt-push-db`.\n(For disposable demo data you can instead drop and recreate the database.)",
      );
      process.exit(1);
    }
    const journal = JSON.parse(fs.readFileSync(path.join(folder, "meta/_journal.json"), "utf8"));
    const first = journal.entries[0];
    // Only adopt when the push really produced the baseline schema: every foreign key must exist.
    const snapshot = JSON.parse(
      fs.readFileSync(path.join(folder, `meta/${String(first.idx).padStart(4, "0")}_snapshot.json`), "utf8"),
    );
    const wanted = Object.values(snapshot.tables).flatMap((tb) => Object.keys(tb.foreignKeys || {}));
    const present = new Set(
      (
        await q(
          `select constraint_name from information_schema.table_constraints where constraint_type = 'FOREIGN KEY' and table_schema = 'public'`,
        )
      ).map((r) => r.constraint_name),
    );
    const missing = wanted.filter((n) => !present.has(n));
    if (missing.length) {
      console.error(
        `Not adopting: ${missing.length} foreign key(s) are missing, usually because orphan rows blocked db:push:\n- ${missing.join("\n- ")}\nDelete the orphan rows (db:push prints the offending key), rerun db:push, then retry.`,
      );
      process.exit(1);
    }
    const sql = fs.readFileSync(path.join(folder, `${first.tag}.sql`), "utf8");
    await q(`create schema if not exists drizzle`);
    await q(
      `create table if not exists drizzle.__drizzle_migrations (id serial primary key, hash text not null, created_at bigint)`,
    );
    await q(`insert into drizzle.__drizzle_migrations (hash, created_at) values ($1, $2)`, [
      crypto.createHash("sha256").update(sql).digest("hex"),
      first.when,
    ]);
    console.log(`Recorded ${first.tag} as applied; continuing with later migrations.`);
  }
  await migrate(drizzle(pool), { migrationsFolder: folder });
  console.log("Migrations up to date.");
} finally {
  await pool.end();
}
