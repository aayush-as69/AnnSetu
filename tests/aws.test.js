import { afterEach, expect, it, vi } from "vitest";
import { inArray } from "drizzle-orm";
import { db } from "@/db";
import { outbox } from "@/db/schema";
import { queueTransition, flushAws, send } from "@/server/aws";
import { extractDonation } from "@/server/adapters";
const mocks = vi.hoisted(() => ({ event: vi.fn(), workflow: vi.fn(), ai: vi.fn(), sns: vi.fn() }));
vi.mock("@aws-sdk/client-eventbridge", async (importOriginal) => ({
  ...(await importOriginal()),
  EventBridgeClient: class {
    send = mocks.event;
  },
}));
vi.mock("@aws-sdk/client-sfn", async (importOriginal) => ({
  ...(await importOriginal()),
  SFNClient: class {
    send = mocks.workflow;
  },
}));
vi.mock("@aws-sdk/client-bedrock-runtime", async (importOriginal) => ({
  ...(await importOriginal()),
  BedrockRuntimeClient: class {
    send = mocks.ai;
  },
}));
vi.mock("@aws-sdk/client-sns", async (importOriginal) => ({
  ...(await importOriginal()),
  SNSClient: class {
    send = mocks.sns;
  },
}));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});
it("queues live reservations only and ignores demo worlds", async () => {
  vi.stubEnv("ANNSETU_EVENT_BUS", "bus");
  vi.stubEnv("ANNSETU_STATE_MACHINE", "machine");
  const values = vi.fn(),
    tx = { insert: () => ({ values }) };
  const event = { entityType: "allocation", to: "RESERVED" };
  for (const mode of ["demo", "demo:123"]) await queueTransition(tx, { mode }, event);
  expect(values).not.toHaveBeenCalled();
  await queueTransition(tx, { mode: "live" }, event);
  expect(values.mock.calls[0][0].map((r) => r.kind)).toEqual(["aws.event", "aws.workflow"]);
  await queueTransition(tx, { mode: "live" }, { ...event, to: "DELIVERED" });
  expect(values.mock.calls[1][0]).toHaveLength(1);
});
it("delivers live AWS rows, retries rejected events and leaves demo records alone", async () => {
  vi.stubEnv("ANNSETU_EVENT_BUS", "bus");
  vi.stubEnv("ANNSETU_STATE_MACHINE", "machine");
  const rows = await db
    .insert(outbox)
    .values(
      ["aws.event", "aws.workflow", "aws.event"].map((kind, i) => ({
        mode: i === 2 ? "demo" : "live",
        kind,
        payload: { to: "RESERVED" },
      })),
    )
    .returning();
  const where = inArray(
    outbox.id,
    rows.map((r) => r.id),
  );
  try {
    mocks.event.mockResolvedValueOnce({ FailedEntryCount: 1 });
    await flushAws();
    const saved = await db.select().from(outbox).where(where);
    expect(saved.find((r) => r.id === rows[0].id)).toMatchObject({ status: "pending", attempts: 1 });
    expect(saved.find((r) => r.id === rows[1].id).status).toBe("sent");
    expect(saved.find((r) => r.id === rows[2].id).attempts).toBe(0);
    expect(mocks.workflow.mock.calls[0][0].input.name).toBe("rescue-" + rows[1].id);
    expect(JSON.parse(mocks.event.mock.calls[0][0].input.Entries[0].Detail).eventId).toBe(rows[0].id);
  } finally {
    await db.delete(outbox).where(where);
  }
});
it("uses the selected SNS topic", async () => {
  vi.stubEnv("NOTIFY_DRIVER", "sns");
  vi.stubEnv("SNS_TOPIC_ARN", "topic");
  await send({ kind: "aws.sns", payload: { role: "admin" }, id: "abc" });
  expect(mocks.sns.mock.calls[0][0].input.TopicArn).toBe("topic");
});
it("validates live Bedrock drafts, falls back on bad data, and keeps demos local", async () => {
  vi.stubEnv("AI_DRIVER", "bedrock");
  vi.stubEnv("BEDROCK_MODEL_ID", "model");
  const run = (mode) => extractDonation("40 veg meals", mode);
  expect((await run("demo")).source).toBe("rules");
  expect(mocks.ai).not.toHaveBeenCalled();
  for (const mealsTotal of [12, 99999])
    mocks.ai.mockResolvedValueOnce({
      output: { message: { content: [{ text: JSON.stringify({ mealsTotal, approved: true }) }] } },
    });
  expect(await run("live")).toEqual({ source: "bedrock", fields: { mealsTotal: 12 } });
  expect((await run("live")).source).toBe("rules");
});
