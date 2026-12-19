import "dotenv/config";
import { pool } from "@/db";
import { emailSender } from "@/server/messaging";
import { sendMonthlyStatements } from "@/server/statement";
const [requestedMonth, resendOrg, reason, flag] = process.argv.slice(2);
try {
  const send = emailSender();
  if (!send || !requestedMonth || !resendOrg || !reason || flag !== "--send")
    throw Error("Configure SMTP and specify month, donor UUID, ticket reference, --send");
  console.info("statement.manual", { requestedMonth, resendOrg, reason });
  const result = await sendMonthlyStatements("live", { requestedMonth, resendOrg, send, catchUp: true });
  if (result.emailed !== 1) throw Error("No confirmed send. Check eligibility, lease and SMTP logs before retrying.");
  console.info("statement.resent", { requestedMonth, resendOrg, reason });
} finally {
  await pool.end();
}
