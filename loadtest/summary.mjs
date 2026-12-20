// Raw k6 exports contain setup_data including session cookies. Emit only known aggregates.
import { readFileSync } from "node:fs";
const { metrics } = JSON.parse(readFileSync(0, "utf8"));
const summary = {};
for (const key of [
  "vus_max",
  "http_reqs",
  "http_req_failed",
  "checks",
  "rescues_completed",
  "http_req_duration{kind:read}",
  "http_req_duration{kind:write}",
  "handover_step_ms",
]) {
  if (!metrics[key]) throw Error("Missing metric " + key);
  const { thresholds, ...values } = metrics[key];
  summary[key] = {
    ...values,
    ...(thresholds ? { failedThresholds: Object.keys(thresholds).filter((t) => thresholds[t]) } : {}),
  };
}
console.log(JSON.stringify(summary, null, 2));
