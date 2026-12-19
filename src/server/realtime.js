// Realtime fan-out: one LISTEN connection per server process, shared by every SSE client.
// Writers call pg_notify inside their transaction (core.recordTransition, core.notify), so an
// event is delivered only if the change commits. Each event is filtered per subscriber by mode
// and by whether the viewer is a party, so nobody learns about other organisations' food.
import pg from "pg";
import { pool } from "@/db";
import { logger } from "./log";

export const CHANNEL = "annsetu_changes";
const g = globalThis;
const state = (g.__annsetuRealtime ??= { client: null, connecting: null, subscribers: new Set(), retryMs: 1000 });

// Which events a viewer receives. Volunteers also hear about allocations that open up or close
// for pickup, because those change their "nearby" list even though they are not yet a party.
const OPEN_STATES = new Set(["VOLUNTEER_ASSIGNED", "REASSIGNING", "EXPIRED", "CANCELLED", "REJECTED"]);
export function visibleTo(session, ev) {
  if (!ev || ev.mode !== session.mode) return false;
  if (session.role === "admin") return true;
  const orgs = ev.orgIds || [],
    vols = ev.volunteerIds || [];
  if (ev.entity === "notification")
    return ev.role
      ? ev.role === session.role
      : (!!session.orgId && orgs.includes(session.orgId)) ||
          (!!session.volunteerId && vols.includes(session.volunteerId));
  if (session.volunteerId && vols.includes(session.volunteerId)) return true;
  if (session.orgId && orgs.includes(session.orgId)) return true;
  return session.role === "volunteer" && ev.entity === "allocation" && OPEN_STATES.has(ev.to);
}

function dispatch(raw) {
  let ev;
  try {
    ev = JSON.parse(raw);
  } catch {
    return;
  }
  ev.orgIds = (ev.orgIds || []).filter(Boolean);
  ev.volunteerIds = (ev.volunteerIds || []).filter(Boolean);
  for (const sub of state.subscribers) {
    if (!visibleTo(sub.session, ev)) continue;
    try {
      sub.send({ entity: ev.entity, id: ev.id, donationId: ev.donationId });
    } catch {
      /* client gone */
    }
  }
}

async function connect() {
  if (state.client) return state.client;
  if (state.connecting) return state.connecting;
  state.connecting = (async () => {
    const client = new pg.Client({ connectionString: pool.options.connectionString });
    client.on("notification", (m) => m.channel === CHANNEL && dispatch(m.payload));
    client.on("error", (err) => {
      logger.warn("realtime.listener_error", { err });
      state.client = null;
      try {
        client.end();
      } catch {}
      if (state.subscribers.size)
        setTimeout(() => connect().catch(() => {}), (state.retryMs = Math.min(state.retryMs * 2, 30000)));
    });
    await client.connect();
    await client.query(`LISTEN ${CHANNEL}`);
    state.client = client;
    state.retryMs = 1000;
    return client;
  })();
  try {
    return await state.connecting;
  } finally {
    state.connecting = null;
  }
}

// Registers a subscriber; returns an unsubscribe function. The listener closes when nobody listens.
export async function subscribe(session, send) {
  const sub = { session, send };
  state.subscribers.add(sub);
  await connect();
  return () => {
    state.subscribers.delete(sub);
    if (!state.subscribers.size && state.client) {
      const c = state.client;
      state.client = null;
      c.end().catch(() => {});
    }
  };
}

export const subscriberCount = () => state.subscribers.size;

// Shutdown: drop every stream and the LISTEN connection.
export async function closeRealtime() {
  state.subscribers.clear();
  const c = state.client;
  state.client = null;
  if (c) await c.end().catch(() => {});
}
