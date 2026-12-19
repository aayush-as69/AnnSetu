"use client";
import { useNow } from "@/lib/clock";
import { token } from "@/lib/tokens";
import { useEffect, useMemo, useRef, useState } from "react";
import "leaflet/dist/leaflet.css";
import "leaflet.markercluster/dist/MarkerCluster.Default.css";
import { Search, List, MapIcon } from "lucide-react";
import { useQ, fmtTime } from "@/lib/api";
import { NCR_AREAS } from "@/lib/areas";
import { Btn, Card, Pill, Notice, cn } from "../ui";

const safe = (x) =>
  String(x ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
// Map colours come from the theme: forest = recipients and moving food, marigold = food waiting,
// terracotta = urgent, neutral grey = planned routes and volunteers.
const COLOR_TOKENS = {
  ngo: "forest",
  donation: "marigold-700",
  volunteer: "charcoal-70",
  urgent: "terracotta-700",
  delayed: "marigold-700",
  moving: "forest-700",
  planned: "charcoal-70",
};
const colorOf = (key) => token(COLOR_TOKENS[key]);
const MOVING = ["IN_TRANSIT", "HANDOVER_PENDING", "PICKUP_CONFIRMED"];
// Route status in plain words, from recorded handover steps (not from GPS).
const ROUTE_STATUS = {
  RESERVED: "Waiting for the recipient to accept",
  REASSIGNING: "Finding a volunteer",
  VOLUNTEER_ASSIGNED: "Volunteer assigned",
  PICKUP_CONFIRMED: "Picked up",
  IN_TRANSIT: "Picked up, on the way",
  HANDOVER_PENDING: "Arriving at the recipient",
  DISPUTED: "Problem reported",
};
export const routeStatus = (s) => ROUTE_STATUS[s] || "In progress";

export default function MapView({ height = 560, endpoint = "/map" }) {
  const { data, error, dataUpdatedAt, refetch } = useQ(endpoint, { refetch: 60000 });
  const clock = useNow(5000);
  const el = useRef(null);
  const state = useRef({});
  const [view, setView] = useState("map");
  const [f, setF] = useState({
    donation: true,
    ngo: true,
    volunteer: endpoint !== "/demo/map",
    routes: true,
    urgent: false,
    delayed: false,
    unfulfilled: false,
  });
  const [search, setSearch] = useState("");
  const [tick, setTick] = useState(0);
  const [selected, setSelected] = useState(null);
  const [mapErr, setMapErr] = useState(null);
  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 5000);
    return () => clearInterval(t);
  }, []);

  const markers = useMemo(
    () =>
      (data?.markers || []).filter((m) => {
        if (!f[m.type]) return false;
        if (f.urgent && !(m.type === "donation" && m.urgent)) return false;
        if (f.unfulfilled && !(m.type === "ngo" && m.unfulfilled)) return false;
        return true;
      }),
    [data, f],
  );
  const routes = useMemo(
    () => (data?.routes || []).filter((r) => f.routes && (!f.delayed || r.delayed) && (!f.urgent || r.urgent)),
    [data, f],
  );

  // init map once
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const L = (await import("leaflet")).default;
        const { MarkerClusterGroup } = await import("leaflet.markercluster");
        if (cancelled || !el.current || state.current.map) return;
        const map = L.map(el.current, { center: [28.53, 77.42], zoom: 10, zoomControl: true });
        L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
          maxZoom: 18,
          attribution: "© OpenStreetMap contributors",
        }).addTo(map);
        state.current = {
          L,
          map,
          cluster: new MarkerClusterGroup({ maxClusterRadius: 45 }).addTo(map),
          routeLayer: L.layerGroup().addTo(map),
          vehicles: L.layerGroup().addTo(map),
        };
        setTick((x) => x + 1);
      } catch (e) {
        setMapErr(e.message);
      }
    })();
    return () => {
      cancelled = true;
      state.current.map?.remove();
      state.current = {};
    };
  }, []);

  // draw
  useEffect(() => {
    const { L, map, cluster, routeLayer, vehicles } = state.current;
    if (!map || !data) return;
    cluster.clearLayers();
    routeLayer.clearLayers();
    vehicles.clearLayers();
    const icon = (m) => {
      const color = m.type === "donation" && m.urgent ? colorOf("urgent") : colorOf(m.type);
      const label = m.type === "ngo" ? "N" : m.type === "donation" ? "F" : "V";
      return L.divIcon({
        className: "",
        html: `<div class="annsetu-marker" style="width:30px;height:30px;background:${color}" aria-hidden="true">${label}</div>`,
        iconSize: [30, 30],
      });
    };
    for (const m of markers) {
      if (m.lat == null) continue;
      const mk = L.marker([m.lat, m.lng], { icon: icon(m), title: m.name, keyboard: true });
      const body =
        m.type === "ngo"
          ? `Demand ${m.demand} meals · capacity left ${m.capacity}<br/>Hours ${safe(m.hours)}`
          : m.type === "donation"
            ? `${m.meals} of ${m.total} meals unallocated · ${m.state}${m.urgent ? "<br/><b>Urgent: under 60 min to use-by</b>" : ""}`
            : `${safe(m.vehicle)} · capacity ${m.capacity} meals`;
      mk.bindPopup(`<strong>${safe(m.name)}</strong><br/>${safe(m.area || "")}<br/>${body}`);
      mk.on("click", () => setSelected({ kind: "marker", ...m }));
      cluster.addLayer(mk);
    }
    for (const r of routes) {
      if (r.from.lat == null || r.to.lat == null) continue;
      const color = r.delayed
        ? colorOf("delayed")
        : r.urgent
          ? colorOf("urgent")
          : MOVING.includes(r.state)
            ? colorOf("moving")
            : colorOf("planned");
      const line = L.polyline(
        [
          [r.from.lat, r.from.lng],
          [r.to.lat, r.to.lng],
        ],
        {
          color,
          weight: 4,
          opacity: 0.85,
          dashArray: ["IN_TRANSIT", "PICKUP_CONFIRMED", "HANDOVER_PENDING"].includes(r.state) ? undefined : "6 8",
        },
      ).addTo(routeLayer);
      line.bindPopup(
        `<strong>${r.meals} meals</strong><br/>${safe(r.from.label)} → ${safe(r.to.label)}<br/>${r.distanceKm} km · ETA ${r.etaMinutes} min (estimate; the line is not a GPS track)<br/>${routeStatus(r.state)}${r.volunteer ? `<br/>Volunteer ${safe(r.volunteer)}` : ""}${r.delayed ? `<br/><b>Delayed ~${r.delayMinutes} min</b>` : ""}`,
      );
      line.on("click", () => setSelected({ kind: "route", ...r }));
    }
  }, [data, markers, routes, tick]);

  const goTo = (e) => {
    e.preventDefault();
    const q = search.trim().toLowerCase();
    if (!q) return;
    const m = (data?.markers || []).find(
      (x) => x.name.toLowerCase().includes(q) || (x.area || "").toLowerCase().includes(q),
    );
    const a = NCR_AREAS.find((x) => x.name.toLowerCase().includes(q));
    const t = m ? [m.lat, m.lng] : a ? [a.lat, a.lng] : null;
    if (t && state.current.map) state.current.map.flyTo(t, 14);
  };
  const age = data ? Math.max(0, Math.round((clock - new Date(data.generatedAt).getTime()) / 1000)) : null;
  const toggle = (k) => setF((x) => ({ ...x, [k]: !x[k] }));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <form onSubmit={goTo} className="flex min-w-[240px] flex-1 gap-2" role="search">
          <label className="sr-only" htmlFor="geo">
            Search places or organisations
          </label>
          <input
            id="geo"
            className="field"
            placeholder="Search area or organisation (e.g. Pari Chowk)"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Btn type="submit" variant="ghost" aria-label="Search">
            <Search size={18} />
          </Btn>
        </form>
        <div className="flex gap-1" role="group" aria-label="View">
          <Btn
            variant={view === "map" ? "primary" : "ghost"}
            size="sm"
            onClick={() => setView("map")}
            aria-pressed={view === "map"}
          >
            <MapIcon size={15} aria-hidden="true" /> Map
          </Btn>
          <Btn
            variant={view === "list" ? "primary" : "ghost"}
            size="sm"
            onClick={() => setView("list")}
            aria-pressed={view === "list"}
          >
            <List size={15} aria-hidden="true" /> List
          </Btn>
        </div>
      </div>
      <fieldset className="flex flex-wrap gap-x-4 gap-y-1 text-[14px]">
        <legend className="sr-only">Map filters</legend>
        {[
          ["donation", "Donations"],
          ["ngo", "NGOs & shelters"],
          ["volunteer", "Volunteers"],
          ["routes", "Routes"],
          ["urgent", "Urgent only"],
          ["delayed", "Delayed only"],
          ["unfulfilled", "Unfulfilled demand"],
        ]
          .filter(([k]) => endpoint !== "/demo/map" || k !== "volunteer")
          .map(([k, l]) => (
            <label key={k} className="flex items-center gap-1.5 font-semibold">
              <input type="checkbox" checked={f[k]} onChange={() => toggle(k)} className="accent-forest" />
              {l}
            </label>
          ))}
      </fieldset>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-charcoal-70">
        <span>Data updated {age != null ? `${age}s ago` : "…"} (auto-refresh 60 s)</span>
        <button className="font-bold text-forest underline" onClick={() => refetch()}>
          Refresh now
        </button>
        {data && <span>Location precision: {data.precision}</span>}
        {data && <span>{data.availableVolunteers} verified volunteers available</span>}
        <span>
          Lines join pickup and recipient; they are not GPS tracks. Status comes from each handover step.
          {data?.degradedRouting ? " Arrival times are rough estimates right now." : ""}
        </span>
      </div>
      {error && <Notice tone="warn">{error.message}</Notice>}
      {mapErr && <Notice tone="warn">Map failed to load: {mapErr}. Use the list view.</Notice>}
      <div
        className={cn("grid gap-3", view === "map" ? (height < 400 ? "" : "lg:grid-cols-[minmax(0,1fr)_300px]") : "")}
      >
        <div
          ref={el}
          style={{ height, display: view === "map" ? "block" : "none" }}
          className="w-full rounded-lg border border-ivory-300"
          role="application"
          aria-label="Operations map"
        />
        {view === "map" && (
          <Card className="max-h-[560px] overflow-auto p-3 text-[14px]">
            <h3 className="mb-2 font-extrabold text-forest">Details</h3>
            {!selected ? (
              <p className="text-charcoal-70">Select a marker or route.</p>
            ) : selected.kind === "route" ? (
              <div className="space-y-1">
                <p className="font-bold">{selected.meals} meals</p>
                <p>
                  {selected.from.label} → {selected.to.label}
                </p>
                <p className="font-semibold">{routeStatus(selected.state)}</p>
                <p>
                  {selected.distanceKm} km · ETA {selected.etaMinutes} min
                </p>
                {selected.volunteer && <p>Volunteer: {selected.volunteer}</p>}
                {selected.delayed && (
                  <p className="font-bold text-terracotta-700">Delayed ~{selected.delayMinutes} min</p>
                )}
              </div>
            ) : (
              <div className="space-y-1">
                <p className="font-bold">{selected.name}</p>
                <p>{selected.area}</p>
                <p className="capitalize">{selected.type}</p>
              </div>
            )}
          </Card>
        )}
      </div>
      {view === "list" && (
        <div className="space-y-3">
          <Card className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-[15px]">
              <caption className="p-3 text-left font-extrabold text-forest">Active routes ({routes.length})</caption>
              <thead>
                <tr className="border-y border-ivory-300 bg-ivory-200/60 text-[13px] uppercase">
                  <th className="px-3 py-2">From</th>
                  <th className="px-3 py-2">To</th>
                  <th className="px-3 py-2">Meals</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">ETA</th>
                </tr>
              </thead>
              <tbody>
                {routes.map((r) => (
                  <tr key={r.id} className="border-b border-ivory-300">
                    <td className="px-3 py-2">{r.from.label}</td>
                    <td className="px-3 py-2">{r.to.label}</td>
                    <td className="tabular px-3 py-2">{r.meals}</td>
                    <td className="px-3 py-2">
                      {routeStatus(r.state)}
                      {r.delayed ? " · delayed" : ""}
                      {r.urgent ? " · urgent" : ""}
                    </td>
                    <td className="tabular px-3 py-2">{r.etaMinutes} min</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
          <Card className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-[15px]">
              <caption className="p-3 text-left font-extrabold text-forest">Places ({markers.length})</caption>
              <thead>
                <tr className="border-y border-ivory-300 bg-ivory-200/60 text-[13px] uppercase">
                  <th className="px-3 py-2">Type</th>
                  <th className="px-3 py-2">Name</th>
                  <th className="px-3 py-2">Area</th>
                  <th className="px-3 py-2">Details</th>
                </tr>
              </thead>
              <tbody>
                {markers.map((m) => (
                  <tr key={m.type + m.id} className="border-b border-ivory-300">
                    <td className="px-3 py-2 capitalize">{m.type}</td>
                    <td className="px-3 py-2 font-semibold">{m.name}</td>
                    <td className="px-3 py-2">{m.area}</td>
                    <td className="px-3 py-2">
                      {m.type === "ngo"
                        ? `Demand ${m.demand}, hours ${safe(m.hours)}`
                        : m.type === "donation"
                          ? `${m.meals} meals, ${m.state}${m.urgent ? ", URGENT" : ""}${m.useByAt ? `, use by ${fmtTime(m.useByAt)}` : ""}`
                          : `${safe(m.vehicle)}, ${m.capacity} meals`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </div>
      )}
    </div>
  );
}
