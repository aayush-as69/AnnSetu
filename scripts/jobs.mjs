import "dotenv/config";
// Development runner: `npm run jobs -- live|demo`. Production calls POST /api/internal/jobs.
import { runJobs } from "../src/server/jobs.js";
import { pool } from "../src/db/index.js";
try {
  console.log(await runJobs(process.argv[2] || "live"));
} finally {
  await pool.end();
}
