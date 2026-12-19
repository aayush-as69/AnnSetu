import "dotenv/config";
// Reset and reseed the isolated demo dataset (mode = 'demo'). Never touches live data.
import { resetDemoFull } from "../src/server/demo.js";
const r = await resetDemoFull();
console.log("Demo reset:", r);
process.exit(0);
