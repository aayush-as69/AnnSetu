import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { outbox } from "@/db/schema";
const env = process.env;

export async function queueTransition(tx, ctx, event) {
  if (ctx.mode !== "live") return;
  const rows = [];
  const reservation = event.entityType === "allocation" && event.to === "RESERVED";
  const viaBus = env.ANNSETU_WORKFLOW_DRIVER === "eventbridge";
  if (env.ANNSETU_EVENT_BUS)
    rows.push({ mode: "live", kind: "aws.event", payload: viaBus && reservation ? { ...event, watch: true } : event });
  if (env.ANNSETU_STATE_MACHINE && !viaBus && reservation)
    rows.push({ mode: "live", kind: "aws.workflow", payload: event });
  if (rows.length) await tx.insert(outbox).values(rows);
}
export async function send({ kind, payload, id }) {
  if (kind === "aws.event" && env.ANNSETU_EVENT_BUS) {
    const { EventBridgeClient, PutEventsCommand } = await import("@aws-sdk/client-eventbridge");
    const result = await new EventBridgeClient({}).send(
      new PutEventsCommand({
        Entries: [
          {
            EventBusName: env.ANNSETU_EVENT_BUS,
            Source: "annsetu.rescue",
            DetailType: "Rescue transition",
            Detail: JSON.stringify({ ...payload, eventId: id }),
          },
        ],
      }),
      { abortSignal: AbortSignal.timeout(5000) },
    );
    if (result.FailedEntryCount) throw Error("event rejected");
  } else if (kind === "aws.workflow" && env.ANNSETU_STATE_MACHINE) {
    const { SFNClient, StartExecutionCommand } = await import("@aws-sdk/client-sfn");
    try {
      await new SFNClient({}).send(
        new StartExecutionCommand({
          stateMachineArn: env.ANNSETU_STATE_MACHINE,
          name: "rescue-" + id,
          input: JSON.stringify(payload),
        }),
        { abortSignal: AbortSignal.timeout(5000) },
      );
    } catch (err) {
      // A retry can arrive after a Standard execution has completed.
      if (err.name !== "ExecutionAlreadyExists") throw err;
    }
  } else if (kind === "aws.sns" && env.NOTIFY_DRIVER === "sns" && env.SNS_TOPIC_ARN) {
    const { SNSClient, PublishCommand } = await import("@aws-sdk/client-sns");
    await new SNSClient({}).send(
      new PublishCommand({ TopicArn: env.SNS_TOPIC_ARN, Message: JSON.stringify({ ...payload, eventId: id }) }),
      { abortSignal: AbortSignal.timeout(5000) },
    );
  } else throw Error("AWS destination unavailable");
}

// Lease only enabled destinations. Leave disabled records pending for later resumption.
export async function flushAws(limit = 30, budgetMs = 12000) {
  const deadline = Date.now() + budgetMs;
  const enabled = [];
  if (env.ANNSETU_EVENT_BUS) enabled.push("aws.event");
  if (env.ANNSETU_STATE_MACHINE) enabled.push("aws.workflow");
  if (env.NOTIFY_DRIVER === "sns" && env.SNS_TOPIC_ARN) enabled.push("aws.sns");
  if (!enabled.length) return 0;
  let processed = 0;
  for (; processed < limit && Date.now() < deadline; processed++) {
    const [job] = await db
      .update(outbox)
      .set({ attempts: sql`attempts + 1`, due: sql`now() + interval '5 minutes'` })
      .where(
        sql`id = (select id from integration_outbox where mode='live' and status='pending' and kind in (${sql.join(
          enabled.map((k) => sql`${k}`),
          sql`, `,
        )}) and due <= now() order by due for update skip locked limit 1)`,
      )
      .returning();
    if (!job) break;
    let result;
    try {
      await send(job);
      result = { status: "sent", sent: new Date(), error: null };
    } catch {
      result = { status: job.attempts >= 5 ? "dead" : "pending", error: "AWS delivery failed" };
    }
    await db
      .update(outbox)
      .set(result)
      .where(and(eq(outbox.id, job.id), eq(outbox.attempts, job.attempts)));
  }
  return processed;
}
