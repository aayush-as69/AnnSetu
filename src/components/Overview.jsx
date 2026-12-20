"use client";
import { useState, useEffect, useRef, useMemo, useSyncExternalStore } from "react";
import Link from "next/link";
import {
  ArrowUpRight,
  Plus,
  MapPinned,
  Utensils,
  Clock3,
  HandHeart,
  Store,
  Bike,
  ChevronRight,
  Soup,
  CircleCheck,
  Circle,
  X,
  MapPin,
  HeartHandshake,
  TrendingUp,
  Scale,
  Truck,
  Timer,
} from "lucide-react";
import { useQ, fmtDateTime } from "@/lib/api";
import { Pill, Btn, Loading, PageHeader } from "./ui";
import { T } from "./Language";
import { ImpactChart, MetricsGrid, VerificationBanner, useProfile, useMetrics } from "./views/shared";
import { Forecast } from "./Tools";
import { Slip, SlipList } from "./Slip";

const DIET = { veg: "vegetarian", nonveg: "non-vegetarian", jain: "Jain", mixed: "mixed veg and non-veg" };
const earliest = (xs) => xs.filter(Boolean).sort()[0] || null;
const latest = (xs) => xs.filter(Boolean).sort().slice(-1)[0] || null;
export function DonationSlip({ d }) {
  const s = d.allocationSummary || [];
  return (
    <Slip
      title={d.title}
      meals={d.mealsTotal}
      summary={d.itemsDescription || DIET[d.dietary]}
      state={d.state}
      preparedAt={d.preparedAt}
      useByAt={d.useByAt}
      pickedAt={earliest(s.map((a) => a.pickedAt))}
      deliveredAt={latest(s.filter((a) => a.state === "COMPLETED").map((a) => a.deliveredAt))}
      href={"/donor/track/" + d.id}
    />
  );
}
import "leaflet/dist/leaflet.css";

// Workspace intro: a page title, one line and the primary action. No photography, no quick-link row.
const PRIMARY = {
  donor: ["/donor/new", "New donation", Plus],
  volunteer: ["/volunteer/nearby", "Nearby assignments", MapPin],
  ngo: ["/ngo/review", "Allocation review", CircleCheck],
  admin: ["/admin/map", "Operations map", MapPinned],
};
export function Cover({ role, title, sub }) {
  const [href, label, Icon] = PRIMARY[role];
  return (
    <>
      <div className="meal-banner" data-role={role}>
        <PageHeader
          title={title}
          sub={sub}
          actions={
            <Btn as={Link} href={href}>
              <Icon size={17} aria-hidden="true" />
              <T>{label}</T>
            </Btn>
          }
        />
      </div>
      <FirstSteps role={role} />
    </>
  );
}

// Three things to try first on each role's dashboard, so someone new (or a judge in the demo)
// can find the main journey without a walkthrough. Ticks and dismissal are remembered per browser.
const FIRST_STEPS = {
  donor: [
    ["/donor/new", "Offer surplus food", "Fill in what, how much, and when it can be collected."],
    ["/donor/active", "Follow it to a shelter", "See which shelters accept it and who picks it up."],
    ["/donor/impact", "See your impact", "Verified meals, receipts and your monthly CSR statement."],
  ],
  ngo: [
    ["/ngo/demand", "Tell us what you need", "Today's meals needed and your serving hours."],
    ["/ngo/review", "Accept or decline food", "Check each offer before a volunteer is sent."],
    ["/ngo/confirm", "Confirm the delivery", "Use the handover code when food arrives."],
  ],
  volunteer: [
    ["/volunteer", "Set your vehicle and go online", "Your capacity decides which pickups you're offered."],
    ["/volunteer/nearby", "Take a nearby pickup", "Shelters have already accepted this food."],
    ["/volunteer/mission", "Verify pickup and delivery", "Codes at both ends prove the food arrived."],
  ],
  admin: [
    ["/admin/map", "Watch live operations", "Every donation, shelter and volunteer on one map."],
    ["/admin/verification", "Approve new partners", "Check documents before anyone can donate or receive."],
    ["/admin/safety", "Clear safety holds", "Food that failed a check waits here for a decision."],
  ],
};
// Remembered per browser; the server render shows nothing, so hydration never mismatches.
const stepListeners = new Set();
const readSteps = (key) => {
  try {
    return window.localStorage.getItem(key) || "";
  } catch {
    return "";
  }
};
const writeSteps = (key, value) => {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {}
  stepListeners.forEach((fn) => fn());
};
const subscribeSteps = (fn) => {
  stepListeners.add(fn);
  return () => stepListeners.delete(fn);
};
const HIDDEN = JSON.stringify({ done: [], hidden: true });

export function FirstSteps({ role }) {
  const steps = FIRST_STEPS[role];
  const { data: prof } = useProfile();
  const key = `annsetu.firstSteps.${role}`;
  const raw = useSyncExternalStore(
    subscribeSteps,
    () => readSteps(key),
    () => HIDDEN,
  );
  const state = useMemo(() => {
    try {
      return { done: [], hidden: false, ...JSON.parse(raw || "{}") };
    } catch {
      return { done: [], hidden: false };
    }
  }, [raw]);
  if (!steps || state.hidden) return null;
  const save = (next) => writeSteps(key, next);
  const doneCount = steps.filter(([href]) => state.done.includes(href)).length;
  return (
    <section className="first-steps" aria-labelledby={`first-steps-${role}`}>
      <div className="first-steps-head">
        <div>
          <h2 id={`first-steps-${role}`}>
            <T>Start here</T>
          </h2>
          <p>
            {doneCount}/{steps.length} <T>done</T>
            {prof?.user?.isDemo && (
              <>
                {" · "}
                <Link href="/rescue-demo">
                  <T>or watch a whole rescue in the guided scenario</T>
                </Link>
              </>
            )}
          </p>
        </div>
        <button type="button" className="first-steps-close" onClick={() => save({ ...state, hidden: true })}>
          <X size={16} aria-hidden="true" />
          <span className="sr-only">
            <T>Hide these tips</T>
          </span>
        </button>
      </div>
      <ol>
        {steps.map(([href, title, hint], i) => {
          const done = state.done.includes(href);
          return (
            <li key={href}>
              <Link
                href={href}
                data-done={done || undefined}
                onClick={() => done || save({ ...state, done: [...state.done, href] })}
              >
                {done ? <CircleCheck size={20} aria-hidden="true" /> : <Circle size={20} aria-hidden="true" />}
                <span>
                  <b>
                    {i + 1}. <T>{title}</T>
                  </b>
                  <small>
                    <T>{hint}</T>
                  </small>
                </span>
                {done && (
                  <span className="sr-only">
                    <T>Done</T>
                  </span>
                )}
              </Link>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
function DeliveryMap({ places }) {
  const el = useRef(null),
    [fail, setFail] = useState(false);
  useEffect(() => {
    let map,
      closed = false;
    const coords = places.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
    if (!coords.length) return;
    import("leaflet")
      .then(({ default: L }) => {
        if (closed) return;
        map = L.map(el.current, { scrollWheelZoom: false, zoomControl: false, attributionControl: true });
        L.control.zoom({ position: "topright" }).addTo(map);
        map.fitBounds(
          coords.map((p) => [p.lat, p.lng]),
          { padding: [34, 34], maxZoom: 13 },
        );
        const tiles = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
          attribution: "© OpenStreetMap contributors",
          maxZoom: 18,
        }).addTo(map);
        let loaded = false;
        tiles.on("tileload", () => {
          loaded = true;
          setFail(false);
        });
        tiles.on("tileerror", () => {
          if (!loaded) setFail(true);
        });
        for (const p of coords) {
          const tip = document.createElement("span");
          tip.textContent = p.name + " · " + p.total + " accepted";
          L.marker([p.lat, p.lng], {
            title: p.name,
            icon: L.divIcon({
              className: "delivery-pin",
              html: "<b>" + p.total + "</b>",
              iconSize: [44, 36],
              iconAnchor: [22, 36],
            }),
          })
            .bindPopup(tip)
            .addTo(map);
        }
      })
      .catch(() => setFail(true));
    return () => {
      closed = true;
      map?.remove();
    };
  }, [places]);
  return (
    <section className="sheet">
      <div className="sheet-top">
        <h2>
          <MapPinned />
          Communities served
        </h2>
        <small>
          {places.length} recipient{places.length === 1 ? "" : "s"}
        </small>
      </div>
      {places.some((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng)) ? (
        <div className="geo-frame">
          <div ref={el} className="geo" />
          <span className="geo-key">{fail ? "Map tiles unavailable" : "Verified meals · Approximate locations"}</span>
        </div>
      ) : (
        <p className="smallprint">Completed rescues with location data will appear here.</p>
      )}
    </section>
  );
}
export function ImpactBoard({ m, rows }) {
  const places = useMemo(() => {
    if (m?.recipients) return m.recipients; // aggregated on the server
    const grouped = new Map();
    for (const a of rows || []) {
      const r = a.recipient;
      if (!r || a.state !== "COMPLETED" || !a.acceptedMeals) continue;
      if (!grouped.has(r.id)) grouped.set(r.id, { ...r, total: 0 });
      grouped.get(r.id).total += a.acceptedMeals;
    }
    return [...grouped.values()].sort((a, b) => b.total - a.total);
  }, [rows, m]);
  if (!m) return <Loading kind="stats" label="Loading your impact" />;
  return (
    <div className="board">
      <MetricsGrid m={m} compact />
      <div className="impact-strip">
        {[
          [Scale, "Weight redistributed", m.kgRedistributed, "kg"],
          [Timer, "Avg matching time", m.avgMatchingMinutes, "min"],
          [Truck, "Avg delivery time", m.avgDeliveryMinutes, "min"],
          [CircleCheck, "Allocation success", m.allocationSuccessRatePct, "%"],
        ].map(([Icon, label, n, unit]) => (
          <div key={label}>
            <Icon />
            <div>
              <strong>{n == null ? "—" : n + " " + unit}</strong>
              <span>{label}</span>
            </div>
          </div>
        ))}
      </div>
      <DeliveryMap places={places} />
      <div className="paired">
        <ImpactChart m={m} />
        <section className="sheet">
          <div className="sheet-top">
            <h2>
              <HeartHandshake />
              Top recipients
            </h2>
          </div>
          <p className="smallprint">Verified meals per recipient, all time</p>
          {places.slice(0, 5).map((p) => (
            <div className="rank" key={p.id}>
              <div>
                {p.name}
                <b>{p.total.toLocaleString("en-IN")}</b>
              </div>
              <meter min="0" max={places[0].total} value={p.total} aria-label={p.name} />
            </div>
          ))}
          {!places.length && <p>No verified deliveries yet.</p>}
        </section>
      </div>
      <details className="sheet">
        <summary className="cursor-pointer font-bold">All performance metrics</summary>
        <div className="mt-4">
          <MetricsGrid m={m} />
        </div>
      </details>
    </div>
  );
}
export function KitchenHome() {
  const { data: prof } = useProfile(),
    { data: m } = useMetrics(),
    { data } = useQ("/donations?scope=all"),
    { data: notes } = useQ("/notifications");
  const [filter, set] = useState("Recent");
  const recent = data?.donations || [];
  const active = recent.filter((d) => !["COMPLETED", "REJECTED", "FAILED", "CANCELLED", "EXPIRED"].includes(d.state));
  const rows = filter === "Recent" ? recent : active;
  return (
    <div className="board">
      <Cover
        role="donor"
        title={prof?.org?.name || "Donor dashboard"}
        sub="Manage surplus food, track pickups and review your impact."
      />
      <VerificationBanner status={prof?.org?.verification} />
      <section aria-labelledby="today-food">
        <h2 id="today-food" className="mb-3 text-lg font-extrabold text-forest">
          Food on its way
        </h2>
        {!data ? (
          <Loading kind="slip" label="Loading your donations" />
        ) : (
          <SlipList
            items={active.slice(0, 4).map((d) => (
              <DonationSlip key={d.id} d={d} />
            ))}
            empty="No food is waiting for collection. When you create a donation, its slip appears here."
          />
        )}
      </section>
      <div className="paired donor-overview">
        <section className="sheet">
          <div className="sheet-top">
            <h2>
              <Soup />
              Donations
            </h2>
            <div className="seg">
              {["Recent", "Active"].map((x) => (
                <button key={x} aria-pressed={filter === x} onClick={() => set(x)}>
                  {x}
                </button>
              ))}
            </div>
          </div>
          {!data ? (
            <Loading />
          ) : (
            rows.slice(0, 4).map((d) => (
              <Link key={d.id} className="donation-row" href={"/donor/track/" + d.id}>
                <div className="food-icon">{d.state === "COMPLETED" ? <HandHeart /> : <Utensils />}</div>
                <div className="don-name">
                  <strong>{d.title}</strong>
                  <small>{fmtDateTime(d.createdAt)}</small>
                </div>
                <b>{d.mealsTotal} meals</b>
                <Pill state={d.state} />
                <ChevronRight size={16} />
              </Link>
            ))
          )}
          {data && !rows.length && (
            <p className="smallprint">
              No {filter.toLowerCase()} donations.{" "}
              <Link className="underline" href="/donor/new">
                Create a donation
              </Link>
            </p>
          )}
          <Link className="see-all" href={filter === "Recent" ? "/donor/history" : "/donor/active"}>
            {filter === "Recent" ? "Donation history" : "All active donations"} <ArrowUpRight size={16} />
          </Link>
        </section>
        <div className="forecast-panel">
          <div className="forecast-head">
            <TrendingUp /> Kitchen planning
          </div>
          <Forecast />
          <div className="next-up">
            <Clock3 size={18} />
            {active.length ? active.length + " active donations" : "No pending pickups"}
          </div>
          <Link href="/donor/kitchens">
            <Store size={18} /> Manage kitchens <ArrowUpRight size={16} />
          </Link>
        </div>
      </div>
      <div className="paired">
        <ImpactChart m={m} />
        <section className="sheet">
          <div className="sheet-top">
            <h2>
              <Bike />
              Recent updates
            </h2>
          </div>
          {notes?.notifications?.slice(0, 4).map((n) => (
            <p key={n.id} className="update">
              {n.message}
              <small>{fmtDateTime(n.createdAt)}</small>
            </p>
          ))}
          {!notes?.notifications?.length && <p className="smallprint">Pickup and delivery updates will appear here.</p>}
        </section>
      </div>
    </div>
  );
}
