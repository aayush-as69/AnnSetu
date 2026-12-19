// k6 load test: 50 concurrent sessions across roles against a STAGING deployment.
// Not run in CI. See loadtest/README.md for the steps (accounts, optional one-tap links).
//
//   k6 run -e BASE_URL=https://staging.example -e PASSWORD=... loadtest/k6.js
//
// Scenarios (VUs): browse 15, donors 10, NGOs 10, volunteers 10, one-tap 5 (only with LINKS).
// Each VU signs in as its own account, so per-user rate limits apply as in real use.
import http from "k6/http";
import { check, group, sleep } from "k6";
import { Counter, Trend } from "k6/metrics";
import { SharedArray } from "k6/data";

const BASE = (__ENV.BASE_URL || "http://localhost:3000").replace(/\/$/, "");
const PASSWORD = __ENV.PASSWORD;
const users = JSON.parse(open("./users.json"));
const links = new SharedArray("links", () => (__ENV.LINKS ? JSON.parse(open(__ENV.LINKS)) : []));
const DURATION = __ENV.DURATION || "3m";

const rescues = new Counter("rescues_completed");
const handover = new Trend("handover_step_ms", true);

// 409 means another session won a race (two volunteers, two taps) and 410 an offer that expired
// before its link was tapped: both are expected under concurrency.
http.setResponseCallback(http.expectedStatuses({ min: 200, max: 399 }, 409, 410));

export const options = {
  scenarios: {
    browse: { executor: "constant-vus", vus: 15, duration: DURATION, exec: "browse" },
    donors: { executor: "constant-vus", vus: 10, duration: DURATION, exec: "donor" },
    ngos: { executor: "constant-vus", vus: 10, duration: DURATION, exec: "ngo" },
    volunteers: { executor: "constant-vus", vus: 10, duration: DURATION, exec: "volunteer" },
    ...(__ENV.LINKS
      ? { onetap: { executor: "per-vu-iterations", vus: 5, iterations: 20, maxDuration: DURATION, exec: "onetap" } }
      : {}),
  },
  thresholds: {
    http_req_failed: ["rate<0.02"],
    "http_req_duration{kind:read}": ["p(95)<800"],
    "http_req_duration{kind:write}": ["p(95)<1500"],
    checks: ["rate>0.98"],
  },
};

const json = { "Content-Type": "application/json", Origin: BASE };
const jar = {};
function session(role) {
  const list = users[role];
  const email = list[(__VU - 1) % list.length];
  if (jar[email]) return jar[email];
  const res = http.post(`${BASE}/api/auth/login`, JSON.stringify({ email, password: PASSWORD }), {
    headers: json,
    tags: { kind: "write", name: "login" },
  });
  check(res, { "signed in": (r) => r.status === 200 });
  const cookie = res.cookies.annsetu_session?.[0]?.value;
  jar[email] = { headers: { ...json, Cookie: `annsetu_session=${cookie}` } };
  return jar[email];
}
const get = (s, path, name) => http.get(`${BASE}/api${path}`, { headers: s.headers, tags: { kind: "read", name } });
const post = (s, path, body, name) =>
  http.post(`${BASE}/api${path}`, JSON.stringify(body), {
    headers: { ...s.headers, "Idempotency-Key": `${__VU}-${__ITER}-${name}-${Date.now()}` },
    tags: { kind: "write", name },
  });
const iso = (mins) => new Date(Date.now() + mins * 60000).toISOString();

export function browse() {
  const role = ["donor", "ngo", "volunteer"][__ITER % 3];
  const s = session(role);
  group("browse", () => {
    for (const [p, n] of [
      ["/auth/me", "me"],
      ["/notifications", "notifications"],
      ["/analytics", "analytics"],
      ["/map", "map"],
      [role === "volunteer" ? "/volunteer/nearby" : "/allocations?limit=20", "list"],
    ]) {
      check(get(s, p, n), { [`${n} ok`]: (r) => r.status === 200 });
    }
  });
  sleep(2 + Math.random() * 3);
}

export function donor() {
  const s = session("donor");
  group("create donation", () => {
    const res = post(
      s,
      "/donations",
      {
        title: `Load test dinner ${__VU}-${__ITER}`,
        mealsTotal: 20 + (__ITER % 5) * 10,
        weightKg: 15,
        storage: "hot_held",
        tempC: 68,
        packaging: "covered_containers",
        dietary: "veg",
        allergens: [],
        preparedAt: iso(-45),
        useByAt: iso(240),
        pickupFrom: iso(0),
        pickupUntil: iso(120),
        submit: true,
      },
      "create_donation",
    );
    check(res, { "donation created": (r) => r.status === 201 });
    if (res.status === 201)
      check(get(s, `/donations/${res.json("donation.id")}`, "donation_detail"), {
        "detail ok": (r) => r.status === 200,
      });
  });
  sleep(8 + Math.random() * 8);
}

// Deliveries are confirmed by the volunteer scenario using this NGO's session (sessionFor).
export function ngo() {
  const s = session("ngo");
  group("review and accept", () => {
    const list = get(s, "/allocations?states=RESERVED&limit=10", "proposals");
    check(list, { "proposals ok": (r) => r.status === 200 });
    const open = (list.json("allocations") || []).filter((a) => !a.recipientAcceptedAt);
    if (open.length)
      check(post(s, `/allocations/${open[0].id}/actions`, { action: "accept" }, "accept"), {
        "accepted (or already)": (r) => r.status === 200 || r.status === 409,
      });
  });
  sleep(3 + Math.random() * 3);
}

// Plays a full handover for allocations assigned to this volunteer: the donor's pickup code
// (fetched with the donor's session, as if shown on the donor's screen), transit, arrival,
// and the recipient confirming with the volunteer's delivery code.
export function volunteer() {
  const v = session("volunteer");
  const mine =
    get(
      v,
      "/allocations?states=VOLUNTEER_ASSIGNED,PICKUP_CONFIRMED,IN_TRANSIT,HANDOVER_PENDING&limit=5",
      "my_pickups",
    ).json("allocations") || [];
  if (!mine.length) {
    const nearby = get(v, "/volunteer/nearby", "nearby").json("assignments") || [];
    if (nearby.length) post(v, `/allocations/${nearby[0].id}/actions`, { action: "claim" }, "claim");
    sleep(3);
    return;
  }
  const a = mine[0];
  const donorSession = sessionFor("donor", a.donor?.name);
  const ngoSession = sessionFor("ngo", a.recipient?.name);
  if (!donorSession || !ngoSession) {
    sleep(3);
    return;
  }
  const t0 = Date.now();
  if (a.state === "VOLUNTEER_ASSIGNED") {
    const code = get(donorSession, `/allocations/${a.id}/code?kind=pickup`, "pickup_code").json("code");
    check(post(v, `/allocations/${a.id}/actions`, { action: "pickup", code, collectedMeals: a.meals }, "pickup"), {
      "pickup confirmed": (r) => r.status === 200 || r.status === 409,
    });
  } else if (a.state === "PICKUP_CONFIRMED") {
    post(v, `/allocations/${a.id}/actions`, { action: "transit" }, "transit");
  } else if (a.state === "IN_TRANSIT") {
    post(v, `/allocations/${a.id}/actions`, { action: "arrive" }, "arrive");
  } else if (a.state === "HANDOVER_PENDING") {
    const code = get(v, `/allocations/${a.id}/code?kind=delivery`, "delivery_code").json("code");
    const res = post(
      ngoSession,
      `/allocations/${a.id}/actions`,
      { action: "deliver", code, acceptedMeals: a.meals, rejectedMeals: 0 },
      "deliver",
    );
    if (check(res, { "delivery confirmed": (r) => r.status === 200 || r.status === 409 }) && res.status === 200)
      rescues.add(1);
  }
  handover.add(Date.now() - t0);
  sleep(1 + Math.random() * 2);
}

// The load-test organisations are named "Load test donor N" / "Load test ngo N" and own
// donorN@ / ngoN@ accounts, so the counterpart's session can be found from the name.
function sessionFor(role, name) {
  const m = /Load test \w+ (\d+)/.exec(name || "");
  if (!m) return null;
  const email = `${role}${m[1]}@loadtest.annsetu.invalid`;
  if (jar[email]) return jar[email];
  const res = http.post(`${BASE}/api/auth/login`, JSON.stringify({ email, password: PASSWORD }), {
    headers: json,
    tags: { kind: "write", name: "login" },
  });
  if (res.status !== 200) return null;
  jar[email] = { headers: { ...json, Cookie: `annsetu_session=${res.cookies.annsetu_session[0].value}` } };
  return jar[email];
}

// One-tap accept links, as an NGO would open them from WhatsApp: no session needed.
export function onetap() {
  if (!links.length) return;
  const token = links[(__VU * 20 + __ITER) % links.length];
  const view = http.get(`${BASE}/api/a/${token}`, { headers: json, tags: { kind: "read", name: "onetap_view" } });
  check(view, { "link opens (or already used)": (r) => [200, 409, 410].includes(r.status) });
  if (view.status === 200) {
    const res = http.post(`${BASE}/api/a/${token}`, JSON.stringify({ action: "accept" }), {
      headers: json,
      tags: { kind: "write", name: "onetap_accept" },
    });
    check(res, { "accepted by link (or already)": (r) => [200, 409].includes(r.status) });
  }
  sleep(1);
}
