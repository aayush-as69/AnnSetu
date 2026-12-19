"use client";
import "leaflet/dist/leaflet.css"; // PickupPoint needs it on pages without the map views (e.g. /report)
import { T, useT, useLang } from "@/components/Language";
import { useRef, useState, useEffect } from "react";
import { api, useQ, useAction } from "@/lib/api";
import { NCR_AREAS } from "@/lib/areas";
import { qrCode } from "@/lib/qr";
import { Btn, Card, Select, Input, Field, PageHeader } from "./ui";
export function Voice({ onText }) {
  const ref = useRef(null),
    [lang, setLang] = useState("en-IN"),
    [msg, set] = useState("");
  useEffect(() => () => ref.current?.abort(), []);
  function start() {
    if (ref.current) {
      ref.current.stop();
      return;
    }
    const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Speech) return set("Speech recognition unavailable. Type below instead.");
    const s = new Speech();
    ref.current = s;
    s.lang = lang;
    s.onresult = (e) => {
      onText(e.results[0][0].transcript);
      set("Review your transcript, then extract the fields.");
    };
    s.onerror = () => set("Could not hear speech. Check microphone access or type below.");
    s.onend = () => {
      ref.current = null;
      set((m) => (m === "Listening…" ? "Ready" : m));
    };
    try {
      s.start();
      set("Listening…");
    } catch {
      ref.current = null;
      set("Microphone unavailable");
    }
  }
  return (
    <div className="my-3 space-y-2">
      <p className="text-sm">Your browser may send speech to its recognition provider. Leave out personal details.</p>
      <div className="flex flex-wrap items-center gap-3">
        <select
          className="rounded border p-2"
          aria-label="Speech language"
          value={lang}
          onChange={(e) => setLang(e.target.value)}
        >
          <option value="en-IN">English</option>
          <option value="hi-IN">हिन्दी</option>
        </select>
        <Btn type="button" variant="ghost" onClick={start}>
          {msg === "Listening…" ? "Stop" : "Dictate donation"}
        </Btn>
        <span role="status">{msg}</span>
      </div>
    </div>
  );
}
export function Scanner({ id, kind, onCode }) {
  const t = useT();
  const tr = useRef(t);
  useEffect(() => {
    tr.current = t;
  }, [t]);
  const [active, setActive] = useState(false),
    [msg, set] = useState(""),
    video = useRef(null),
    cb = useRef(onCode);
  useEffect(() => {
    cb.current = onCode;
  }, [onCode]);
  useEffect(() => {
    if (!active) return;
    let closed = false,
      stream,
      timer;
    const stop = () => {
      closed = true;
      clearInterval(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
    (async () => {
      const { default: decode } = await import("jsqr");
      if (closed) return;
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      });
      if (closed) return stop();
      const v = video.current;
      v.srcObject = stream;
      await v.play();
      if (closed) return;
      const c = document.createElement("canvas"),
        ctx = c.getContext("2d", { willReadFrequently: true });
      timer = setInterval(() => {
        if (!v.videoWidth) return;
        c.width = 480;
        c.height = Math.round((480 * v.videoHeight) / v.videoWidth);
        ctx.drawImage(v, 0, 0, c.width, c.height);
        const result = decode(ctx.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
        if (!result) return;
        const code = qrCode(result.data, id, kind);
        if (!code) return set(tr.current("common.scan.wrong"));
        cb.current(code);
        set(tr.current("common.scan.filled"));
        setActive(false);
      }, 250);
    })().catch(() => {
      if (!closed) {
        setActive(false);
        set(tr.current("common.scan.noCamera"));
      }
    });
    return stop;
  }, [active, id, kind]);
  return (
    <div className="w-full">
      <Btn
        type="button"
        size="sm"
        variant="ghost"
        onClick={() => {
          set("");
          setActive(!active);
        }}
      >
        {active ? t("common.scan.close") : t("common.scan.open")}
      </Btn>
      {active && <video className="mt-2 w-full max-w-xs rounded" ref={video} muted playsInline />}
      <p role="status">{msg}</p>
    </div>
  );
}
export function Forecast({ demand = false }) {
  const { data, error } = useQ("/forecast", { refetch: 300000 });
  const t = useT();
  const what = t(demand ? "common.forecastNeed" : "common.forecastSurplus");
  return (
    <Card className="p-5">
      <h2 className="font-bold text-forest">{what}</h2>
      <p className="stat-value" aria-live="polite">
        {error ? (
          <span className="text-base font-semibold text-charcoal-70">{error.message}</span>
        ) : !data ? (
          <span className="skeleton inline-block h-8 w-28" aria-label={t("common.loading")} />
        ) : data.meals == null ? (
          <span className="text-base font-semibold text-charcoal-70">{t("common.forecastNone")}</span>
        ) : (
          t("common.forecastValue", { n: data.meals })
        )}
      </p>
      <p className="text-sm text-charcoal-70">
        {data?.meals == null
          ? t("common.forecastNoneHelp")
          : t(demand ? "common.forecastHelpNeed" : "common.forecastHelpSurplus", { w: data.weeks })}
      </p>
    </Card>
  );
}
export function BranchPicker({ value, onChange }) {
  const { data } = useQ("/kitchens");
  return (
    <Field id="kitchen" label="Pickup kitchen">
      <Select id="kitchen" value={value || ""} onChange={(e) => onChange(e.target.value)}>
        <option value="">
          <T>Main kitchen</T>
        </option>
        {data?.items
          .filter((x) => x.active)
          .map((x) => (
            <option key={x.id} value={x.id}>
              {x.name} · {x.area}
            </option>
          ))}
      </Select>
    </Field>
  );
}
export function Kitchens() {
  const [externalId, setId] = useState(""),
    [cancel, setCancel] = useState(false);
  const [pin, setPin] = useState({});
  const { data } = useQ("/kitchens"),
    { data: bill } = useQ("/billing"),
    { run, busy } = useAction();
  return (
    <div className="space-y-5">
      <PageHeader
        title={bill?.enabled ? "Kitchens & billing" : "Kitchens"}
        sub="Choose an active pickup kitchen when registering food. Locations use approximate locality centres."
      />
      <Card className="space-y-4 p-5">
        <form
          className="grid items-end gap-3 sm:grid-cols-3"
          onSubmit={async (e) => {
            e.preventDefault();
            const f = e.currentTarget;
            const body = {
              ...Object.fromEntries(new FormData(f)),
              ...(pin.lat != null ? { lat: pin.lat, lng: pin.lng } : {}),
              address: pin.address || undefined,
              landmark: pin.landmark || undefined,
            };
            if (
              await run("/kitchens", body, {
                success: "Kitchen added",
              })
            ) {
              f.reset();
              setPin({});
            }
          }}
        >
          <Field label="Kitchen name" id="kn">
            <Input id="kn" name="name" required minLength={2} maxLength={60} />
          </Field>
          <Field label="Area" id="ka">
            <Select id="ka" name="area">
              {NCR_AREAS.map((x) => (
                <option key={x.name}>{x.name}</option>
              ))}
            </Select>
          </Field>
          <Btn disabled={busy}>Add kitchen</Btn>
          <div className="sm:col-span-3">
            <PickupPoint value={pin} onChange={setPin} idPrefix="kitchen" />
          </div>
        </form>
        {data?.items.map((x) => (
          <div key={x.id} className="flex items-center justify-between gap-3 border-t border-ivory-300 pt-3">
            <span>
              {x.name} · {x.area}
              {x.lat == null && (
                <span className="block text-sm text-terracotta-700">Area only: volunteers navigate by address</span>
              )}
            </span>
            <Btn
              disabled={busy}
              size="sm"
              variant="ghost"
              onClick={() => run("/kitchens/" + x.id, { active: !x.active })}
            >
              {x.active ? "Archive" : "Restore"}
            </Btn>
          </div>
        ))}
      </Card>
      {/* Billing is hidden entirely unless BILLING_ENABLED=true and Razorpay is configured. */}
      {bill?.enabled && (
        <Card className="space-y-3 p-5">
          <h2 className="font-bold">Razorpay subscription</h2>
          {bill.status ? (
            <div className="space-y-3">
              <p>
                {bill.status} · {bill.access}
              </p>
              {bill.status === "pending_creation" ? (
                <>
                  <Field label="Subscription ID from Razorpay" id="sub">
                    <Input id="sub" value={externalId} onChange={(e) => setId(e.target.value.trim())} />
                  </Field>
                  <Btn
                    type="button"
                    disabled={!/^sub_[a-zA-Z0-9]+$/.test(externalId)}
                    onClick={() => run("/billing/reconcile", { externalId })}
                  >
                    Recover subscription
                  </Btn>
                </>
              ) : (
                <>
                  <Btn type="button" onClick={() => run("/billing/reconcile", {})}>
                    Refresh status
                  </Btn>
                  {!["cancelled", "completed", "expired"].includes(bill.status) &&
                    (cancel ? (
                      <div>
                        <p>End your subscription immediately?</p>
                        <Btn
                          type="button"
                          onClick={async () => {
                            setCancel(false);
                            await run("/billing/cancel", { confirm: true });
                          }}
                        >
                          Yes, end subscription
                        </Btn>
                        <Btn type="button" variant="ghost" onClick={() => setCancel(false)}>
                          Keep plan
                        </Btn>
                      </div>
                    ) : (
                      <Btn type="button" onClick={() => setCancel(true)}>
                        Cancel subscription
                      </Btn>
                    ))}
                </>
              )}
              {bill.url && (
                <a className="underline" href={bill.url}>
                  Continue checkout
                </a>
              )}
            </div>
          ) : (
            <>
              <p>12 billing cycles. Review the price and renewal terms on Razorpay before authorising.</p>
              <Btn
                disabled={busy}
                onClick={async () => {
                  const s = await run("/billing", {});
                  if (s?.url) location.assign(s.url);
                }}
              >
                Review subscription
              </Btn>
            </>
          )}
        </Card>
      )}
    </div>
  );
}
// Exact pickup point: tap or drag the pin, or use the device location. Leaflet loads lazily,
// as in MapView. value = { lat, lng, address, landmark }.
export function PickupPoint({ value, onChange, center, idPrefix = "pp" }) {
  const hi = useLang() === "hi";
  const [coords, setCoords] = useState(["", ""]);
  const [ready, setReady] = useState(false);
  const el = useRef(null),
    map = useRef(null),
    marker = useRef(null),
    latest = useRef({ value, onChange }),
    [msg, set] = useState("");
  useEffect(() => {
    latest.current = { value, onChange };
  });
  const place = (lat, lng) => {
    const { value: v, onChange: change } = latest.current;
    change({ ...v, lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6 });
  };
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const L = (await import("leaflet")).default;
      if (cancelled || !el.current || map.current) return;
      const start =
        latest.current.value?.lat != null
          ? [latest.current.value.lat, latest.current.value.lng]
          : center || [28.53, 77.42];
      const m = L.map(el.current, { center: start, zoom: latest.current.value?.lat != null ? 17 : center ? 15 : 11 });
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: "© OpenStreetMap contributors",
      }).addTo(m);
      m.on("click", (e) => place(e.latlng.lat, e.latlng.lng));
      map.current = { L, m };
      setReady(true);
    })().catch(() => set("Map unavailable. Use your current location instead."));
    return () => {
      cancelled = true;
      map.current?.m.remove();
      map.current = null;
      marker.current = null;
    };
  }, [center]);
  useEffect(() => {
    const cur = map.current;
    if (!cur || value?.lat == null) return;
    const at = [value.lat, value.lng];
    if (!marker.current) {
      marker.current = cur.L.marker(at, {
        icon: cur.L.divIcon({
          html: '<span style="display:block;background:firebrick;border:3px solid white;border-radius:50%;height:22px;width:22px;box-shadow:0 1px 5px black"></span>',
          className: "pickup-marker",
          iconSize: [22, 22],
        }),
        draggable: true,
        keyboard: true,
        title: hi ? "पिकअप" : "Pickup point",
      }).addTo(cur.m);
      marker.current.on("dragend", (e) => {
        const p = e.target.getLatLng();
        place(p.lat, p.lng);
      });
    } else marker.current.setLatLng(at);
    cur.m.setView(at, Math.max(cur.m.getZoom(), 16));
  }, [value?.lat, value?.lng, ready, hi]);
  const locate = () => {
    if (!navigator.geolocation) return set("Location unavailable");
    set("Finding your location…");
    navigator.geolocation.getCurrentPosition(
      (p) => {
        place(p.coords.latitude, p.coords.longitude);
        set(`Pin set to your location (±${Math.round(p.coords.accuracy)} m). Drag it if needed.`);
      },
      () => set("Location unavailable. Tap the map to place the pin."),
      { enableHighAccuracy: true, timeout: 10000 },
    );
  };
  return (
    <div className="space-y-3">
      <div ref={el} className="geo" role="application" aria-label="Pickup point map. Tap to place the pin." />
      <div className="flex flex-wrap items-center gap-3">
        <Btn type="button" variant="ghost" size="sm" onClick={locate}>
          {hi ? "मेरी लोकेशन लें" : "Use my current location"}
        </Btn>
        {value?.lat != null && (
          <span className="tabular text-sm">
            {value.lat}, {value.lng}
          </span>
        )}
        <span role="status" className="text-sm">
          {hi && msg
            ? msg.startsWith("Pin")
              ? "पिन लगाया गया"
              : msg.startsWith("Finding")
                ? "खोज रहे हैं…"
                : "नक्शे पर पिन लगाएँ या निर्देशांक भरें"
            : msg}
        </span>
      </div>
      <details>
        <summary>{hi ? "अक्षांश और देशांतर भरें" : "Enter coordinates manually"}</summary>
        {(hi ? ["अक्षांश", "देशांतर"] : ["Latitude", "Longitude"]).map((label, i) => (
          <label key={label}>
            {label}
            <Input
              type="number"
              step="any"
              value={coords[i]}
              onChange={(e) => setCoords(coords.map((v, j) => (j === i ? e.target.value : v)))}
            />
          </label>
        ))}
        <Btn
          type="button"
          disabled={!coords.every((v, i) => v !== "" && Math.abs(Number(v)) <= (i ? 180 : 90))}
          onClick={() => place(...coords.map(Number))}
        >
          {hi ? "पिन लगाएँ" : "Set pin"}
        </Btn>
      </details>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={hi ? "पता (निजी)" : "Street address (private)"} id={`${idPrefix}-addr`}>
          <Input
            id={`${idPrefix}-addr`}
            value={value?.address || ""}
            maxLength={200}
            onChange={(e) => onChange({ ...value, address: e.target.value })}
          />
        </Field>
        <Field label={hi ? "नज़दीकी पहचान (वैकल्पिक)" : "Landmark (optional)"} id={`${idPrefix}-lm`}>
          <Input
            id={`${idPrefix}-lm`}
            value={value?.landmark || ""}
            maxLength={120}
            onChange={(e) => onChange({ ...value, landmark: e.target.value })}
          />
        </Field>
      </div>
    </div>
  );
}
