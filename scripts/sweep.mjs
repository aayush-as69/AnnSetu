import "dotenv/config";
// Runs the scheduled sweep once (what the EventBridge rule triggers in AWS).
import { sweep } from "../src/server/rescue.js";
console.log(await sweep(process.argv[2] || "live"));
process.exit(0);
