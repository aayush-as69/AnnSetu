import "dotenv/config";
import { pool } from "@/db";
import { getPolicy } from "@/server/core";
import { policyId } from "@/server/release";
const policy = await getPolicy("live");
console.log(JSON.stringify({ policy, digest: policyId(policy) }, null, 2));
await pool.end();
