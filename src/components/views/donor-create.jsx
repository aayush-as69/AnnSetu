"use client";
// The donor's new-donation form: details, food safety checks and submission.
import { T } from "@/components/Language";
import { Voice, BranchPicker, PickupPoint } from "../Tools";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronDown, Sparkles, Upload } from "lucide-react";
import { api, useAction, useQ, toLocalInput } from "@/lib/api";
import { uploadFile } from "@/lib/upload";
import { Btn, Card, Field, Input, Loading, Notice, PageHeader, Pill, Select, Textarea } from "../ui";
import { VerificationBanner, useProfile } from "./shared";

const STEPS = [
  ["food", "Food"],
  ["safety", "Safety"],
  ["pickup", "Pickup"],
];
const STEP_OF = {
  branchId: 0,
  title: 0,
  mealsTotal: 0,
  weightKg: 0,
  dietary: 0,
  allergens: 0,
  itemsDescription: 0,
  preparedAt: 1,
  useByAt: 1,
  storage: 1,
  tempC: 1,
  packaging: 1,
  photoKey: 1,
  pickupFrom: 2,
  pickupUntil: 2,
  pickupLat: 2,
  pickupLng: 2,
  pickupAddress: 2,
};
const DEFAULT_HOURS = { hot_held: 4, ambient: 2, refrigerated: 12 };

const uploadPhoto = (file, onProgress) =>
  uploadFile(file, { purpose: "donation_photo", onProgress }).then((r) => r.key);

// Fields worth copying when a kitchen repeats a past donation. Times, photo and the pickup pin
// are left fresh: they describe this batch, not the last one.
const fromTemplate = (d) =>
  d
    ? {
        title: d.title || "",
        mealsTotal: d.mealsTotal || 50,
        weightKg: d.weightKg ?? "",
        storage: d.storage || "hot_held",
        tempC: d.tempC ?? "",
        packaging: d.packaging || "covered_containers",
        dietary: d.dietary || "veg",
        allergens: (d.allergens || []).join(", "),
        noAllergens: Array.isArray(d.allergens) && d.allergens.length === 0,
        itemsDescription: d.itemsDescription || "",
        ...(d.branchId ? { branchId: d.branchId } : {}),
      }
    : {};

// /donor/new/<donation id> starts the form from that donation.
export function CreateDonation({ fromId }) {
  const { data, error } = useQ(fromId ? `/donations/${fromId}` : null, { refetch: false, enabled: !!fromId });
  if (fromId && error) return <Notice tone="bad">{error.message}</Notice>;
  if (fromId && !data) return <Loading />;
  return <DonationForm key={fromId || "new"} template={data?.donation} />;
}

function DonationForm({ template }) {
  const router = useRouter();
  const { run, busy, fieldErrors } = useAction();
  const { data: prof } = useProfile();
  const { data: defaults } = useQ("/policy/defaults", { refetch: false });
  const [step, setStep] = useState(0);
  const [f, setF] = useState(() => {
    const now = new Date();
    return {
      title: "",
      mealsTotal: 50,
      weightKg: "",
      storage: "hot_held",
      tempC: "",
      packaging: "covered_containers",
      dietary: "veg",
      allergens: "",
      noAllergens: false,
      preparedAt: toLocalInput(now),
      useByAt: toLocalInput(new Date(now.getTime() + DEFAULT_HOURS.hot_held * 3600000)),
      useByTouched: false,
      pickupFrom: toLocalInput(now),
      pickupUntil: toLocalInput(new Date(now.getTime() + 90 * 60000)),
      itemsDescription: "",
      photoKey: null,
      ...fromTemplate(template),
      ...(template?.storage
        ? { useByAt: toLocalInput(new Date(now.getTime() + (DEFAULT_HOURS[template.storage] || 4) * 3600000)) }
        : {}),
    };
  });
  const [pin, setPin] = useState({});
  const { data: kitchens } = useQ("/kitchens");
  const kitchen = kitchens?.items?.find((k) => k.id === f.branchId);
  const precise = pin.lat != null || kitchen?.lat != null;
  const orgCenter = prof?.org?.lat != null ? [prof.org.lat, prof.org.lng] : null;
  const [nl, setNl] = useState("");
  const [nlNote, setNlNote] = useState(null);
  const [res, setRes] = useState(null);
  const [up, setUp] = useState({ progress: null, error: null, file: null });
  const hours = (storage) => (defaults?.maxHoursSincePrep || DEFAULT_HOURS)[storage] ?? DEFAULT_HOURS[storage];
  // Use-by follows the policy default for the storage type until the donor edits it.
  const withUseBy = (x) =>
    x.useByTouched || !x.preparedAt
      ? x
      : { ...x, useByAt: toLocalInput(new Date(new Date(x.preparedAt).getTime() + hours(x.storage) * 3600000)) };
  const set = (k) => (e) =>
    setF((x) => {
      const v = e.target.type === "checkbox" ? e.target.checked : e.target.value;
      const next = { ...x, [k]: v, ...(k === "useByAt" ? { useByTouched: true } : {}) };
      return k === "storage" || k === "preparedAt" ? withUseBy(next) : next;
    });
  const err = (k) => fieldErrors[k];

  const extract = async () => {
    try {
      const r = await api("/ai/extract", { method: "POST", body: { text: nl } });
      const x = r.fields,
        patch = {};
      if (x.mealsTotal) patch.mealsTotal = x.mealsTotal;
      if (x.dietary) patch.dietary = x.dietary;
      if (x.storage) patch.storage = x.storage;
      if (x.packaging) patch.packaging = x.packaging;
      if (x.tempC != null) patch.tempC = x.tempC;
      if (x.title) patch.title = x.title;
      if (x.hoursSincePrep != null) patch.preparedAt = toLocalInput(new Date(Date.now() - x.hoursSincePrep * 3600000));
      if (x.allergens) patch.allergens = x.allergens.join(", ");
      setF((s) => withUseBy({ ...s, ...patch }));
      setNlNote(
        `Filled in ${Object.keys(patch).length} field(s) from your description. Check every step before you submit.`,
      );
    } catch (e) {
      setNlNote(e.message);
    }
  };
  const startUpload = async (file) => {
    if (!file) return;
    setUp({ progress: 0, error: null, file });
    try {
      const key = await uploadPhoto(file, (p) => setUp((u) => ({ ...u, progress: p })));
      setF((x) => ({ ...x, photoKey: key }));
      setUp({ progress: null, error: null, file: null });
    } catch (e) {
      setUp({ progress: null, error: e.message, file });
    }
  };
  const submit = async (submitNow) => {
    const body = {
      branchId: f.branchId || undefined,
      title: f.title,
      mealsTotal: Number(f.mealsTotal),
      weightKg: f.weightKg === "" ? null : Number(f.weightKg),
      storage: f.storage || null,
      tempC: f.tempC === "" ? null : Number(f.tempC),
      packaging: f.packaging || null,
      dietary: f.dietary || null,
      allergens: f.noAllergens
        ? []
        : f.allergens.trim()
          ? f.allergens
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
          : null,
      preparedAt: f.preparedAt ? new Date(f.preparedAt).toISOString() : null,
      useByAt: f.useByAt ? new Date(f.useByAt).toISOString() : null,
      pickupFrom: f.pickupFrom ? new Date(f.pickupFrom).toISOString() : null,
      pickupUntil: f.pickupUntil ? new Date(f.pickupUntil).toISOString() : null,
      itemsDescription: f.itemsDescription || undefined,
      photoKey: f.photoKey,
      submit: submitNow,
      ...(pin.lat != null ? { pickupLat: pin.lat, pickupLng: pin.lng } : {}),
      pickupAddress:
        [pin.address, pin.landmark]
          .map((x) => (x || "").trim())
          .filter(Boolean)
          .join(" · ") || undefined,
    };
    const out = await run("/donations", body, { success: submitNow ? "Donation submitted" : "Draft saved" });
    if (out) {
      if (submitNow) setRes(out);
      else router.push(`/donor/track/${out.donation.id}`);
    }
  };
  // After a failed submit, open the first step that has an error.
  const errorStep = Object.keys(fieldErrors)
    .map((k) => STEP_OF[k.split(".")[0]])
    .filter((s) => s != null)
    .sort()[0];
  const [shownErrors, setShownErrors] = useState(fieldErrors);
  if (shownErrors !== fieldErrors) {
    setShownErrors(fieldErrors);
    if (errorStep != null) setStep(errorStep);
  }
  const canNext = step !== 0 || (f.title.trim().length >= 3 && Number(f.mealsTotal) >= 1);

  if (res) return <SubmitResult res={res} />;
  return (
    <>
      <PageHeader
        title="Create a donation"
        sub={
          template
            ? `Started from “${template.title}”. Check the quantity and times: they are set for this batch, not copied.`
            : "Three short steps. Anything you leave out puts the donation on hold until you add it."
        }
      />
      <div className="space-y-6">
        <VerificationBanner status={prof?.org?.verification} />
        {/* Quick fill stays folded so the form itself is the first thing on a phone screen. */}
        <details className="card quick-fill p-0" open={nl.length > 0 || undefined}>
          <summary className="flex cursor-pointer list-none items-center gap-3 p-4 sm:p-5">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-marigold-100 text-marigold-700">
              <Sparkles size={18} aria-hidden="true" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block font-extrabold text-forest">
                <T>Quick fill: describe it in your own words</T>
              </span>
              <span className="block text-sm text-charcoal-70">
                <T>Optional. Type or speak in English or Hindi and we fill in the form for you to check.</T>
              </span>
            </span>
            <ChevronDown size={18} className="quick-fill-chevron shrink-0 text-charcoal-70" aria-hidden="true" />
          </summary>
          <div className="border-t border-ivory-300 p-4 sm:p-5">
            <p className="hint mt-0">
              Example: “150 plates veg dal paneer, गरम 68 degrees, covered containers, made 2 hours ago, contains dairy
              and nuts”.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Voice onText={(text) => setNl((before) => [before, text].filter(Boolean).join(" "))} />
              <Textarea
                value={nl}
                onChange={(e) => setNl(e.target.value)}
                className="field min-w-[240px] flex-1"
                aria-label="Describe your donation"
              />
              <Btn variant="ghost" onClick={extract} disabled={nl.length < 3}>
                Fill in the form
              </Btn>
            </div>
            {nlNote && (
              <p className="mt-2 text-sm text-charcoal-70" role="status">
                {nlNote}
              </p>
            )}
          </div>
        </details>
        <ol className="flex flex-wrap gap-2" aria-label="Steps">
          {STEPS.map(([k, label], i) => (
            <li key={k}>
              <button
                type="button"
                className={`btn btn-sm ${i === step ? "btn-primary" : "btn-ghost"}`}
                aria-current={i === step ? "step" : undefined}
                onClick={() => (i <= step || canNext) && setStep(i)}
              >
                {i + 1}. <T>{label}</T>
              </button>
            </li>
          ))}
        </ol>
        <form
          className="space-y-6"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (step < 2) {
              if (canNext) setStep(step + 1);
            } else submit(true);
          }}
        >
          {step === 0 && (
            <Card className="grid gap-4 p-5 sm:grid-cols-2">
              <h2 className="font-extrabold text-forest sm:col-span-2">
                <T>Food</T>
              </h2>
              <BranchPicker value={f.branchId} onChange={(branchId) => setF((x) => ({ ...x, branchId }))} />
              <div className="sm:col-span-2">
                <Field label="Title" id="title" error={err("title")} hint="At least 3 characters.">
                  <Input
                    id="title"
                    value={f.title}
                    onChange={set("title")}
                    required
                    minLength={3}
                    placeholder="e.g. Wedding dinner — dal, paneer, rice, roti"
                  />
                </Field>
              </div>
              <Field
                label="Estimated meals (portions)"
                id="mealsTotal"
                error={err("mealsTotal")}
                hint="An estimate. Recipients confirm the accepted quantity on delivery."
              >
                <Input
                  id="mealsTotal"
                  type="number"
                  min={1}
                  max={5000}
                  value={f.mealsTotal}
                  onChange={set("mealsTotal")}
                  required
                />
              </Field>
              <Field
                label="Total weight (kg, optional)"
                id="weightKg"
                error={err("weightKg")}
                hint="Used only for the weight figure in your reports."
              >
                <Input id="weightKg" type="number" min={0} step="0.1" value={f.weightKg} onChange={set("weightKg")} />
              </Field>
              <Field label="Dietary type" id="dietary" error={err("dietary")}>
                <Select id="dietary" value={f.dietary} onChange={set("dietary")}>
                  <option value="veg">
                    <T>Vegetarian</T>
                  </option>
                  <option value="nonveg">
                    <T>Non-vegetarian</T>
                  </option>
                  <option value="jain">Jain</option>
                  <option value="mixed">Mixed (veg and non-veg)</option>
                </Select>
              </Field>
              <Field
                label="Allergens"
                id="allergens"
                error={err("allergens")}
                hint="Comma-separated, e.g. nuts, dairy, gluten."
              >
                <Input id="allergens" value={f.allergens} onChange={set("allergens")} disabled={f.noAllergens} />
                <label className="mt-2 flex min-h-11 items-center gap-2 text-sm font-semibold">
                  <input
                    type="checkbox"
                    checked={f.noAllergens}
                    onChange={set("noAllergens")}
                    className="h-5 w-5 accent-forest"
                  />{" "}
                  No known allergens (my declaration)
                </label>
              </Field>
              <div className="sm:col-span-2">
                <Field label="Items (optional)" id="itemsDescription" error={err("itemsDescription")}>
                  <Input id="itemsDescription" value={f.itemsDescription} onChange={set("itemsDescription")} />
                </Field>
              </div>
            </Card>
          )}
          {step === 1 && (
            <Card className="grid gap-4 p-5 sm:grid-cols-2">
              <h2 className="font-extrabold text-forest sm:col-span-2">
                <T>Safety</T>
              </h2>
              <Field label="Prepared at" id="preparedAt" error={err("preparedAt")}>
                <Input id="preparedAt" type="datetime-local" value={f.preparedAt} onChange={set("preparedAt")} />
              </Field>
              <Field
                label="Last time of consumption (use by)"
                id="useByAt"
                error={err("useByAt")}
                hint={
                  f.useByTouched
                    ? "Your declared limit."
                    : `Suggested: ${hours(f.storage)} h after preparation for this storage type. Change it if your limit is different.`
                }
              >
                <Input id="useByAt" type="datetime-local" value={f.useByAt} onChange={set("useByAt")} />
              </Field>
              <Field label="Storage condition" id="storage" error={err("storage")}>
                <Select id="storage" value={f.storage} onChange={set("storage")}>
                  <option value="hot_held">Hot-held</option>
                  <option value="ambient">Ambient</option>
                  <option value="refrigerated">Refrigerated</option>
                </Select>
              </Field>
              <Field
                label="Temperature record (°C)"
                id="tempC"
                error={err("tempC")}
                hint="Needed for hot-held and refrigerated food."
              >
                <Input id="tempC" type="number" step="0.1" value={f.tempC} onChange={set("tempC")} />
              </Field>
              <Field label="Packaging" id="packaging" error={err("packaging")}>
                <Select id="packaging" value={f.packaging} onChange={set("packaging")}>
                  <option value="sealed">Sealed packs</option>
                  <option value="covered_containers">Clean covered containers</option>
                  <option value="open">Open / uncovered</option>
                </Select>
              </Field>
              <Field
                label="Photo (optional)"
                id="photo"
                error={up.error || err("photoKey")}
                hint="JPEG, PNG or WebP up to 3 MB. Stored privately. A photo supports your record; it never certifies food."
              >
                <label className="btn btn-ghost cursor-pointer">
                  <Upload size={16} aria-hidden="true" />
                  {f.photoKey ? "Photo attached ✓ (replace)" : "Choose photo"}
                  <input
                    id="photo"
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    className="sr-only"
                    onChange={(e) => startUpload(e.target.files?.[0])}
                  />
                </label>
                {up.progress != null && (
                  <div className="mt-2" role="status">
                    <progress className="w-full" max={100} value={up.progress} aria-label="Upload progress" />{" "}
                    <span className="tabular text-sm">{up.progress}%</span>
                  </div>
                )}
                {up.error && up.file && (
                  <Btn type="button" size="sm" variant="ghost" className="mt-2" onClick={() => startUpload(up.file)}>
                    Retry upload
                  </Btn>
                )}
              </Field>
            </Card>
          )}
          {step === 2 && (
            <Card className="grid gap-4 p-5 sm:grid-cols-2">
              <h2 className="font-extrabold text-forest sm:col-span-2">
                <T>Pickup</T>
              </h2>
              <Field label="Available from" id="pickupFrom" error={err("pickupFrom")}>
                <Input id="pickupFrom" type="datetime-local" value={f.pickupFrom} onChange={set("pickupFrom")} />
              </Field>
              <Field label="Available until" id="pickupUntil" error={err("pickupUntil")}>
                <Input id="pickupUntil" type="datetime-local" value={f.pickupUntil} onChange={set("pickupUntil")} />
              </Field>
              <div className="sm:col-span-2">
                <h3 className="label">Pickup point</h3>
                <PickupPoint value={pin} onChange={setPin} center={orgCenter} />
                {(err("pickupLat") || err("pickupAddress")) && (
                  <p className="field-error">{err("pickupLat") || err("pickupAddress")}</p>
                )}
              </div>
              {!precise && (
                <div className="sm:col-span-2">
                  <Notice tone="warn">
                    Only the area is known ({kitchen ? kitchen.area : prof?.org?.area || "your registered area"}). Place
                    the pin or use your current location so the volunteer reaches the right gate; otherwise they
                    navigate by the street address.
                  </Notice>
                </div>
              )}
            </Card>
          )}
          <div className="flex flex-wrap gap-3">
            {step > 0 && (
              <Btn type="button" variant="ghost" onClick={() => setStep(step - 1)}>
                Back
              </Btn>
            )}
            {step < 2 ? (
              <Btn type="submit" disabled={!canNext}>
                Next: {STEPS[step + 1][1]}
              </Btn>
            ) : (
              <Btn type="submit" disabled={busy}>
                {busy ? "Working…" : "Submit for screening & matching"}
              </Btn>
            )}
            <Btn type="button" variant="ghost" disabled={busy || !canNext} onClick={() => submit(false)}>
              Save as draft
            </Btn>
          </div>
        </form>
      </div>
    </>
  );
}

function SubmitResult({ res }) {
  const d = res.donation;
  return (
    <>
      <PageHeader title="Donation submitted" />
      <div className="space-y-4">
        <Card className="p-5">
          <p className="flex items-center gap-2 text-lg font-extrabold">
            Result: <Pill state={d.state} />
          </p>
          {d.state === "ON_HOLD" && (
            <p className="mt-2 text-[15px]">
              <b>Hold reason:</b> {d.holdReason}.{" "}
              {d.holdKind === "missing_info"
                ? "Add the missing declarations on the tracking page to resume screening."
                : "An administrator will review this exception."}
            </p>
          )}
          {d.state === "REJECTED" && <p className="mt-2 text-[15px]">{d.holdReason}</p>}
          {res.match && (
            <p className="mt-2 text-[15px]">
              Matching reserved {res.match.created.length} allocation(s). A volunteer is assigned to each one as soon as
              the recipient accepts.
            </p>
          )}
        </Card>
        <Notice>Screening is software eligibility checking, not a professional food-safety assessment.</Notice>
        <Btn as={Link} href={`/donor/track/${d.id}`}>
          Track this donation
        </Btn>
      </div>
    </>
  );
}
