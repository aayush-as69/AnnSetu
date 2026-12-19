"use client";
import { useState, useEffect, useRef, useMemo } from "react";
import Link from "next/link";
import {
  ArrowUpRight,
  Plus,
  History,
  PieChart,
  MapPinned,
  Utensils,
  Clock3,
  HandHeart,
  Store,
  ChartNoAxesCombined,
  Bike,
  ChevronRight,
  Soup,
  FileText,
  CircleCheck,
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
