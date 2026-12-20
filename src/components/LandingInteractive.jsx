"use client";
import { useClientNow } from "@/lib/clock";
import { useMemo, useState } from "react";
import { CheckCircle2, XCircle } from "lucide-react";
import { rankRecipients, planAllocation } from "@/lib/engine/matching";
import { DEFAULT_POLICY, screenDonation } from "@/lib/engine/policy";

// Uses the REAL engine (same code as the server) on illustrative fictional data.
const P = { lat: 28.469, lng: 77.509 };
const org = (id, name, lat, lng, o = {}) => ({
  id,
  name,
  verification: "verified",
  demandMeals: 80,
  capacityRemaining: 200,
  dietaryAccepts: ["veg"],
  allowsHotFood: true,
  requiresSealedPackaging: false,
  openFrom: "00:00",
  openTo: "23:59",
  lat,
  lng,
  reliability: 0.9,
  ...o,
});
const ORGS = [
  org("a", "Shelter A", 28.453, 77.519, { demandMeals: 90, reliability: 0.92 }),
  org("b", "Shelter B", 28.495, 77.542, { demandMeals: 60 }),
  org("c", "Children's home, Ghaziabad", 28.645, 77.34, { demandMeals: 80, dietaryAccepts: ["veg", "nonveg"] }),
  org("d", "Jain meals trust", 28.48, 77.52, { demandMeals: 70, dietaryAccepts: ["jain"] }),
  org("e", "Sealed-pack kitchen", 28.46, 77.5, { demandMeals: 50, requiresSealedPackaging: true }),
];

export function AllocationDemo() {
  const [meals, setMeals] = useState(150);
  const [diet, setDiet] = useState("veg");
  const [hours, setHours] = useState(1.5);
  const [cap, setCap] = useState(120);
  const now = useClientNow();

  const out = useMemo(() => {
    if (!now) return null;
    const donation = {
      mealsTotal: meals,
      mealsAvailable: meals,
      dietary: diet,
      storage: "hot_held",
      tempC: 68,
      packaging: "covered_containers",
      allergens: [],
      preparedAt: new Date(now.getTime() - hours * 3600000),
      useByAt: new Date(now.getTime() + 3 * 3600000),
      pickupFrom: now,
      pickupUntil: new Date(now.getTime() + 90 * 60000),
      pickupLat: P.lat,
      pickupLng: P.lng,
    };
    const screening = screenDonation(donation, DEFAULT_POLICY, now);
    const vols = [
      {
        id: "v1",
        name: "Volunteer 1",
        verification: "verified",
        available: true,
        busy: false,
        capacityMeals: cap,
        lat: 28.473,
        lng: 77.502,
        reliability: 0.94,
      },
    ];
    const { ranked, excluded } = rankRecipients(donation, ORGS, { now, policy: DEFAULT_POLICY, volunteers: vols });
    const { plan, unallocated } = planAllocation(meals, ranked, { maxVehicle: cap });
    return { screening, ranked, excluded, plan, unallocated };
  }, [now, meals, diet, hours, cap]);

  return (
    <div className="space-y-6">
      <div className="max-w-2xl">
        <p className="eyebrow">Try the matching</p>
        <h2 className="mt-2 font-editorial text-3xl font-medium text-forest sm:text-4xl">
          See how one batch is shared out.
        </h2>
        <p className="mt-3 text-charcoal">
          Move the sliders. This runs the same matching rules the app uses, on fictional shelters.
        </p>
      </div>
      <div className="grid gap-6 lg:grid-cols-[320px_1fr]">
        <form className="card space-y-5 p-5" onSubmit={(e) => e.preventDefault()} aria-label="Allocation inputs">
          <p className="text-[13px] font-bold uppercase tracking-wide text-terracotta-700">
            Illustrative scenario · fictional organisations
          </p>
          <label className="block">
            <span className="label">
              Surplus meals: <b className="tabular">{meals}</b>
            </span>
            <input
              type="range"
              min={30}
              max={300}
              step={10}
              value={meals}
              onChange={(e) => setMeals(+e.target.value)}
              className="w-full accent-forest"
            />
          </label>
          <label className="block">
            <span className="label">Dietary type</span>
            <select className="field" value={diet} onChange={(e) => setDiet(e.target.value)}>
              <option value="veg">Vegetarian</option>
              <option value="nonveg">Non-vegetarian</option>
              <option value="mixed">Mixed (veg + non-veg)</option>
            </select>
          </label>
          <label className="block">
            <span className="label">
              Hours since preparation: <b className="tabular">{hours.toFixed(1)}</b>
            </span>
            <input
              type="range"
              min={0}
              max={6}
              step={0.5}
              value={hours}
              onChange={(e) => setHours(+e.target.value)}
              className="w-full accent-forest"
            />
            <span className="hint">
              Illustrative hot-food window: {DEFAULT_POLICY.maxHoursSincePrep.hot_held} h (configurable, not
              professionally validated).
            </span>
          </label>
          <label className="block">
            <span className="label">
              Largest available vehicle: <b className="tabular">{cap}</b> meals
            </span>
            <input
              type="range"
              min={30}
              max={200}
              step={10}
              value={cap}
              onChange={(e) => setCap(+e.target.value)}
              className="w-full accent-forest"
            />
          </label>
        </form>
        <div aria-live="polite" className="space-y-4">
          {!out ? (
            <p className="p-6 text-charcoal-70">Running the engine…</p>
          ) : out.screening.outcome !== "ELIGIBLE" ? (
            <div className="card border-terracotta p-5">
              <p className="font-extrabold text-terracotta-700">
                Dispatch blocked at screening: {out.screening.outcome.replace("_", " ")}
              </p>
              <p className="mt-1">{out.screening.reason}</p>
            </div>
          ) : (
            <>
              <div className="card p-5">
                <p className="font-extrabold text-forest">
                  Allocation plan{" "}
                  <span className="font-semibold text-charcoal-70">
                    — {meals - out.unallocated} of {meals} meals placed
                    {out.unallocated ? `, ${out.unallocated} unallocated` : ""}
                  </span>
                </p>
                <ul className="mt-2 space-y-1 text-[15px]">
                  {out.plan.map((p, k) => (
                    <li key={k} className="tabular">
                      <b>{p.meals}</b> meals → {p.name}
                      {p.parts > 1 ? ` (load ${p.part} of ${p.parts}, separate volunteers)` : ""}
                    </li>
                  ))}
                  {!out.plan.length && <li>No eligible recipient. The donation stays in MATCHING and is retried.</li>}
                </ul>
              </div>
              {out.ranked.map((r) => (
                <div key={r.orgId} className="card p-5">
                  <div className="flex items-center justify-between gap-3">
                    <p className="flex items-center gap-2 font-extrabold text-forest">
                      <CheckCircle2 size={18} aria-hidden="true" /> {r.name}
                    </p>
                    <span
                      className="tabular rounded bg-forest-100 px-2 py-0.5 text-sm font-bold text-forest"
                      title={`Ranking score ${r.score}: need, distance, time left and capacity combined`}
                    >
                      {Math.round(r.score * 100)}% match
                    </span>
                  </div>
                  <ul className="mt-2 list-disc space-y-0.5 pl-5 text-[15px]">
                    {r.explanation.map((l) => (
                      <li key={l}>{l}</li>
                    ))}
                  </ul>
                </div>
              ))}
              {out.excluded.map((e) => (
                <div key={e.orgId} className="card bg-ivory-200/50 p-4">
                  <p className="flex items-center gap-2 font-bold text-charcoal-70">
                    <XCircle size={18} aria-hidden="true" /> {e.name} — excluded
                  </p>
                  <ul className="mt-1 list-disc pl-5 text-[14px] text-charcoal-70">
                    {e.reasons.map((x) => (
                      <li key={x}>{x}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
