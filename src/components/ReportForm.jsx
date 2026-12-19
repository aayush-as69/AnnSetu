"use client";
import { NCR_AREAS } from "@/lib/areas";
import { useMemo, useState } from "react";
import Link from "next/link";
import { api, toLocalInput } from "@/lib/api";
import { PickupPoint } from "./Tools";
import { Btn, Card, Field, Input, Notice, Textarea } from "./ui";

import { useLang } from "./Language";

// Public quick report. The "website" field is a honeypot: hidden from people, filled by bots.
export function ReportForm({ locality, category } = {}) {
  const hi = useLang() === "hi";
  const [f, setF] = useState(() => ({
    phone: "",
    name: "",
    meals: 40,
    readyBy: toLocalInput(new Date(Date.now() + 60 * 60000)),
    note: category?.[hi ? 2 : 0] || "",
    website: "",
  }));
  const [pin, setPin] = useState({});
  const [state, setState] = useState({ busy: false, errors: {}, error: null, done: false });
  const center = useMemo(() => (locality ? [locality.lat, locality.lng] : undefined), [locality]);
  const km = (a) => Math.hypot((a.lat - pin.lat) * 111, (a.lng - pin.lng) * 98);
  const nearest = pin.lat == null ? null : [...NCR_AREAS].sort((a, b) => km(a) - km(b))[0];
  const area =
    pin.lat == null
      ? locality?.name
      : locality && km(locality) < 1
        ? locality.name
        : nearest && km(nearest) < 5
          ? nearest.name
          : undefined;
  const submit = async (e) => {
    e.preventDefault();
    if (pin.lat == null)
      return setState((s) => ({
        ...s,
        errors: { lat: hi ? "कृपया पिन लगाएँ" : "Put a pin where the food can be collected" },
      }));
    setState({ busy: true, errors: {}, error: null, done: false });
    try {
      const result = await api("/leads", {
        method: "POST",
        body: {
          ...f,
          meals: Number(f.meals),
          readyBy: new Date(f.readyBy).toISOString(),
          area,
          lat: pin.lat,
          lng: pin.lng,
          address: [pin.address, pin.landmark].filter(Boolean).join(" · ") || undefined,
        },
      });
      setState({ busy: false, errors: {}, error: null, done: true, ref: result?.id?.slice(0, 8) });
    } catch (err) {
      setState({
        busy: false,
        errors: err.fieldErrors || {},
        error: err.fieldErrors && Object.keys(err.fieldErrors).length ? null : err.message,
        done: false,
      });
    }
  };
  if (state.done)
    return (
      <Notice tone="ok">
        <b>
          {hi ? "रिपोर्ट मिली। संदर्भ" : "Report received. Reference"} {state.ref}
        </b>
        <p>
          {hi
            ? "टीम आपको फ़ोन कर सकती है। पिकअप की पुष्टि अभी नहीं हुई है।"
            : "An operator may call to verify the details. Pickup is not confirmed."}
        </p>
        <Link className="font-bold underline" href="/">
          {hi ? "होम पर वापस जाएँ" : "Back to home"}
        </Link>
      </Notice>
    );
  const err = hi
    ? Object.fromEntries(
        Object.keys(state.errors).map((k) => [
          k,
          {
            phone: "सही मोबाइल नंबर भरें",
            meals: "5 से 5000 तक भोजन की संख्या भरें",
            readyBy: "अगले दो दिनों का समय चुनें",
            lat: "सही जगह पर पिन लगाएँ",
          }[k] || "जानकारी जाँचें",
        ]),
      )
    : state.errors;
  return (
    <form onSubmit={submit} className="space-y-5" noValidate>
      <header>
        <h1 className="serif text-4xl font-semibold text-forest">
          {hi ? "बचे हुए भोजन की जानकारी दें" : "Report surplus food"}
        </h1>
        <p className="mt-3">
          {hi
            ? "खाता ज़रूरी नहीं है। पिकअप का स्थान और समय बताएँ।"
            : "No account needed. Tell us where and when the food is ready."}
        </p>
      </header>
      <Card className="grid gap-4 p-5 sm:grid-cols-2">
        <Field label={hi ? "मोबाइल नंबर" : "Your mobile number"} id="phone" error={err.phone}>
          <Input
            id="phone"
            type="tel"
            autoComplete="tel"
            inputMode="tel"
            required
            value={f.phone}
            onChange={(e) => setF({ ...f, phone: e.target.value })}
          />
        </Field>
        <Field label={hi ? "नाम (वैकल्पिक)" : "Your name (optional)"} id="name" error={err.name}>
          <Input id="name" autoComplete="name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </Field>
        <Field label={hi ? "लगभग कितने लोगों का भोजन है?" : "About how many meals?"} id="meals" error={err.meals}>
          <Input
            id="meals"
            type="number"
            min={5}
            max={5000}
            required
            value={f.meals}
            onChange={(e) => setF({ ...f, meals: e.target.value })}
          />
        </Field>
        <Field label={hi ? "भोजन कब तैयार होगा?" : "Ready to collect by"} id="readyBy" error={err.readyBy}>
          <Input
            id="readyBy"
            type="datetime-local"
            required
            value={f.readyBy}
            onChange={(e) => setF({ ...f, readyBy: e.target.value })}
          />
        </Field>
        <div className="sm:col-span-2">
          <h2 className="label">{hi ? "भोजन कहाँ है?" : "Where is the food?"}</h2>
          {(locality || area) && (
            <p className="mb-3 text-sm font-bold">
              {area || (hi ? "क्षेत्र से बाहर" : "Outside listed areas")} ·{" "}
              {hi ? "सही जगह पर पिन लगाएँ" : "Drop a pin at the exact pickup spot"}
            </p>
          )}
          <PickupPoint center={center} value={pin} onChange={setPin} idPrefix="report" />
          {err.lat && (
            <p className="field-error" role="alert">
              {err.lat}
            </p>
          )}
        </div>
        <div className="sm:col-span-2">
          <Field
            label={hi ? "अन्य जानकारी (वैकल्पिक)" : "Anything we should know? (optional)"}
            id="note"
            hint={hi ? "भोजन, पैकिंग और संपर्क की जानकारी दें।" : "What the food is, how it is packed, who to ask for."}
            error={err.note}
          >
            <Textarea
              id="note"
              rows={3}
              maxLength={500}
              value={f.note}
              onChange={(e) => setF({ ...f, note: e.target.value })}
            />
          </Field>
        </div>
        <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px overflow-hidden">
          <label htmlFor="website">Leave this empty</label>
          <input
            id="website"
            name="website"
            tabIndex={-1}
            autoComplete="off"
            value={f.website}
            onChange={(e) => setF({ ...f, website: e.target.value })}
          />
        </div>
      </Card>
      {(state.error || err.address || err.lng) && (
        <Notice tone="bad">
          {hi ? "रिपोर्ट नहीं भेजी गई। पता और जानकारी जाँच कर फिर प्रयास करें।" : state.error || err.address || err.lng}
        </Notice>
      )}
      <Btn type="submit" disabled={state.busy} className="w-full sm:w-auto">
        {hi ? (state.busy ? "भेज रहे हैं…" : "रिपोर्ट भेजें") : state.busy ? "Sending…" : "Send report"}
      </Btn>
      <p className="smallprint">
        {hi
          ? "इस भोजन के बारे में कॉल के लिए नंबर लिया जाता है। रिपोर्ट 180 दिनों बाद हटाई जाती है।"
          : "We use your number to call about this food. Reports are deleted after 180 days."}
      </p>
    </form>
  );
}
