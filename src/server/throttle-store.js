// PostgreSQL is the shared clock and serialization point. Bucket names never contain
// account names, addresses, IPs or pieces of one-time credentials in plaintext.
import { createHmac } from "node:crypto";
import { pool } from "@/db";
import { tokenSecret } from "./config";
import { AppError } from "./errors";

export async function sharedHit(action, key, limit, ms, connection = pool) {
  const id = createHmac("sha256", tokenSecret()).update(key).digest("hex");
  try {
    if (action === "clear") {
      await connection.query("DELETE FROM throttle_buckets WHERE bucket=$1", [id]);
      return 0;
    }
    const window = "($2::bigint * interval '1 millisecond')";
    const cutoff = `statement_timestamp() - ${window}`;
    if (action === "take" || action === "failure") {
      // ON CONFLICT locks the row before evaluating the predicate. A denied hit
      // does not extend the window. Count only the still-active timestamps.
      const result = await connection.query(
        `
        INSERT INTO throttle_buckets AS b (bucket,hits,expires)
        VALUES ($1, ARRAY[statement_timestamp()],statement_timestamp()+${window})
        ON CONFLICT (bucket) DO UPDATE SET
          hits = array_append(ARRAY(SELECT h FROM unnest(b.hits) h WHERE h > ${cutoff}),statement_timestamp()),
          expires = greatest(b.expires,EXCLUDED.expires)
        WHERE (SELECT count(*) FROM unnest(b.hits) h WHERE h > ${cutoff}) < $3
        RETURNING 1`,
        [id, ms, limit],
      );
      if (result.rowCount || action === "failure") return 0;
    }
    const { rows } = await connection.query(
      `
      SELECT ceil(extract(epoch from min(h) + ${window} - statement_timestamp()))::int AS retry
      FROM throttle_buckets b, unnest(b.hits) h WHERE bucket=$1 AND h > ${cutoff}
      HAVING count(*) >= $3`,
      [id, ms, limit],
    );
    return rows.length ? Math.max(1, rows[0].retry) : action === "take" ? 1 : 0;
  } catch {
    // Never silently switch a public deployment to replica-local counters.
    throw new AppError("THROTTLE_UNAVAILABLE", "Request limits unavailable. Please retry shortly.", 503, {
      retryAfter: 5,
    });
  }
}

export async function purgeThrottleBuckets() {
  const result = await pool.query("DELETE FROM throttle_buckets WHERE expires <= now()");
  return result.rowCount;
}
