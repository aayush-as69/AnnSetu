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
it("sends only a single watched reservation through EventBridge, even during a direct-mode migration", async () => {
  vi.stubEnv("ANNSETU_WORKFLOW_DRIVER", "eventbridge");
  vi.stubEnv("ANNSETU_EVENT_BUS", "bus");
  vi.stubEnv("ANNSETU_STATE_MACHINE", "legacy");
  const values = vi.fn(),
    tx = { insert: () => ({ values }) };
  for (const [entityType, to, watch] of [
    ["allocation", "RESERVED", true],
    ["donation", "RESERVED", undefined],
    ["allocation", "DELIVERED", undefined],
  ]) {
    await queueTransition(tx, { mode: "live" }, { entityType, to });
    const [rows] = values.mock.lastCall;
    expect(rows).toHaveLength(1);
    expect(rows[0].kind).toBe("aws.event");
    expect(rows[0].payload.watch).toBe(watch);
  }
});
it("requires the cron secret before delivering real outbox rows to mocked services", async () => {
  const { systemRoutes } = await import("@/server/http/system");
  const { notify } = await import("@/server/core");
  const h = systemRoutes.find((r) => r.p === "/internal/aws").h;
  vi.stubEnv("INTERNAL_CRON_SECRET", "test-cron-secret-xyz");
  vi.stubEnv("NOTIFY_DRIVER", "sns");
  vi.stubEnv("SNS_TOPIC_ARN", "topic");
  const call = (secret) => h({ req: { headers: new Headers({ "x-cron-secret": secret }) } });
  await expect(call("bad")).rejects.toMatchObject({ status: 403 });
  const rows = [];
  await notify(
    {
      execute: vi.fn(),
      insert: (table) => ({
        values: (value) => {
          if (table === outbox) rows.push(value);
        },
      }),
    },
    { mode: "live", correlationId: "test-correlation" },
    { role: "admin", message: "private" },
  );
  expect(rows[0].payload).toEqual({ role: "admin", correlationId: "test-correlation" });
  const [row] = await db.insert(outbox).values(rows).returning();
  try {
    const response = await call("test-cron-secret-xyz");
    expect((await response.json()).processed).toBeGreaterThan(0);
    expect(JSON.parse(mocks.sns.mock.calls[0][0].input.Message)).toEqual({ ...row.payload, eventId: row.id });
  } finally {
    await db.delete(outbox).where(inArray(outbox.id, [row.id]));
  }
});
it("handles duplicate direct executions, rejects missing destinations and falls back on Bedrock timeouts", async () => {
  vi.stubEnv("ANNSETU_STATE_MACHINE", "machine");
  mocks.workflow.mockRejectedValueOnce({ name: "ExecutionAlreadyExists" }).mockRejectedValueOnce(Error("denied"));
  const run = () => send({ kind: "aws.workflow", id: "job", payload: {} });
  await expect(run()).resolves.toBeUndefined();
  await expect(run()).rejects.toThrow("denied");
  await expect(send({ kind: "unknown" })).rejects.toThrow("unavailable");
  vi.stubEnv("AI_DRIVER", "bedrock");
  vi.stubEnv("BEDROCK_MODEL_ID", "model");
  mocks.ai.mockRejectedValueOnce(Error("timeout"));
  expect((await extractDonation("50 veg meals", "live")).source).toBe("rules");
  expect(mocks.ai.mock.calls[0][0].input.modelId).toBe("model");
});
it("derives non-secret runtime settings from one stack and an explicit model", async () => {
  const { settings } = await import("../scripts/aws-settings.mjs");
  const Outputs = Object.entries({
    ApiEndpoint: "https://abc.execute-api.ap-south-1.amazonaws.com",
    RescueEventBus: "rescues",
    RescueWorkflowArn: "machine",
    NotificationTopicArn: "arn:aws:sns:ap-south-1:123456789012:test",
    OtherSecret: "private",
  }).map(([OutputKey, OutputValue]) => ({ OutputKey, OutputValue }));
  const snapshot = { Stacks: [{ Outputs }] };
  expect(settings(snapshot, "model")).toMatchObject({
    AI_DRIVER: "bedrock",
    AWS_REGION: "ap-south-1",
    ANNSETU_WORKFLOW_DRIVER: "eventbridge",
    NOTIFY_DRIVER: "sns",
  });
  expect(JSON.stringify(settings(snapshot, "model"))).not.toContain("private");
  expect(() => settings(snapshot, "model\nOTHER=value")).toThrow();
  expect(() => settings({ Stacks: [] }, "model")).toThrow();
});
