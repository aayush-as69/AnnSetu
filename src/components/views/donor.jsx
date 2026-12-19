"use client";
import { T } from "@/components/Language";
import { Voice, Forecast, BranchPicker, PickupPoint } from "../Tools";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Download, Sparkles, Upload } from "lucide-react";
import { api, useAction, useQ, usePagedAllocations, fmtDateTime, fmtTime, toLocalInput } from "@/lib/api";
import { uploadFile } from "@/lib/upload";
import {
  useReasonSheet,
  Btn,
  Card,
  Empty,
  Field,
  Input,
  Loading,
  Notice,
  PageHeader,
  Pill,
  Select,
  Table,
  Td,
  Textarea,
  Stat,
} from "../ui";
import {
  AllocationCard,
  BasisNote,
  CodeBox,
  DownloadLinks,
  ImpactChart,
  MetricsGrid,
  Timeline,
  VerificationBanner,
  useMetrics,
  useProfile,
} from "./shared";

import { KitchenHome, ImpactBoard } from "../Overview";
export const DonorDashboard = KitchenHome;

function DonationTable({ rows, base = "/donor/track" }) {
  return (
    <Table head={["Donation", "Meals", "State", "Allocations", ""]}>
      {rows.map((d) => (
        <tr key={d.id}>
          <Td>
            <p className="font-bold">{d.title}</p>
            <p className="text-sm text-charcoal-70">
              {d.donorName ? `${d.donorName} · ` : ""}
              {fmtDateTime(d.createdAt)}
            </p>
          </Td>
          <Td className="tabular">
            <b>{d.mealsTotal}</b>
            <br />
            <span className="text-sm text-charcoal-70">{d.mealsAvailable} unallocated</span>
          </Td>
          <Td>
            <Pill state={d.state} />
            {d.holdReason && <p className="mt-1 max-w-xs text-sm text-terracotta-700">{d.holdReason}</p>}
          </Td>
          <Td className="text-sm">
            {d.allocationSummary.length
              ? d.allocationSummary.map((a) => (
                  <div key={a.id}>
                    <span className="tabular">{a.meals}</span> · <Pill state={a.state} />
                  </div>
                ))
              : "—"}
          </Td>
          <Td>
            <Link className="font-bold text-forest underline" href={`${base}/${d.id}`}>
              Track
            </Link>
          </Td>
        </tr>
      ))}
    </Table>
  );
}
export { DonationTable };

export function DonationList({ scope }) {
  const { data } = useQ(`/donations?scope=${scope}`);
  return (
    <>
      <PageHeader
        title={scope === "active" ? "Active donations" : "Donation history"}
        sub={
          scope === "active"
            ? "Donations that are still being screened, matched or delivered."
            : "Completed, cancelled, rejected and expired donations."
        }
        actions={
          scope === "history" ? (
            <DownloadLinks />
          ) : (
            <Btn as={Link} href="/donor/new">
              New donation
            </Btn>
          )
        }
      />
      {!data ? (
        <Loading />
      ) : data.donations.length === 0 ? (
        <Empty title={scope === "active" ? "No active donations" : "No finished donations yet"}>
          {scope === "active"
            ? "When you submit food, it is checked and matched straight away. You’ll follow each step here."
            : "Delivered, cancelled and expired donations move here, with receipts for completed ones."}
        </Empty>
      ) : (
        <DonationTable rows={data.donations} />
      )}
    </>
  );
}

const CHECK_LABEL = { pass: "Passed", fail: "Failed", missing: "Missing", review: "Needs review" };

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

export function CreateDonation() {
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
        sub="Three short steps. Anything you leave out puts the donation on hold until you add it."
      />
      <div className="space-y-6">
        <VerificationBanner status={prof?.org?.verification} />
        <Card className="p-5">
          <h2 className="flex items-center gap-2 font-extrabold text-forest">
            <Sparkles size={18} aria-hidden="true" /> Describe it in your own words (optional)
          </h2>
          <p className="hint">
            English or Hindi. Example: “150 plates veg dal paneer, गरम 68 degrees, covered containers, made 2 hours ago,
            contains dairy and nuts”. This fills in the steps below for you to check.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Voice onText={(text) => setNl((before) => [before, text].filter(Boolean).join(" "))} />
            <Textarea
              value={nl}
              onChange={(e) => setNl(e.target.value)}
              className="field min-w-[260px] flex-1"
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
        </Card>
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

const DONOR_DISPUTE_REASONS = [
  "The volunteer collected fewer meals than recorded",
  "Nobody came to collect",
  "The wrong person tried to collect",
  "Something else went wrong at pickup",
];

export function Tracking({ id }) {
  const [sheet, ask] = useReasonSheet();
  const { data, error } = useQ(`/donations/${id}`, { refetch: 60000 });
  const { run, busy } = useAction();
  const [patch, setPatch] = useState({});
  const [note, setNote] = useState("");
  if (error) return <Notice tone="bad">{error.message}</Notice>;
  if (!data) return <Loading />;
  const { donation: d, allocations, transitions, conservation } = data;
  const draft = d.state === "DRAFT";
  const missing = draft || (d.state === "ON_HOLD" && d.holdKind === "missing_info");
  const checks = d.screening?.checks || [];
  return (
    <>
      {sheet}
      <PageHeader
        title={d.title}
        eyebrow="Delivery tracking"
        sub={`${d.mealsTotal} meals · prepared ${fmtDateTime(d.preparedAt)} · use by ${fmtDateTime(d.useByAt)}`}
        actions={
          <>
            <Pill state={d.state} />
            {[
              "DRAFT",
              "ELIGIBLE",
              "MATCHING",
              "PARTIALLY_ALLOCATED",
              "RESERVED",
              "VOLUNTEER_ASSIGNED",
              "ON_HOLD",
            ].includes(d.state) && (
              <Btn
                variant="danger"
                size="sm"
                disabled={busy}
                onClick={async () =>
                  (await ask({
                    title: "Cancel this donation?",
                    description: "Any reserved meals are released and recipients are told.",
                    reasons: [],
                    allowOther: false,
                    confirmLabel: "Cancel donation",
                    cancelLabel: "Keep it",
                    tone: "danger",
                  })) && run(`/donations/${id}/actions`, { action: "cancel" }, { success: "Donation cancelled" })
                }
              >
                Cancel donation
              </Btn>
            )}
          </>
        }
      />
      <div className="space-y-6">
        {draft && (
          <Btn
            disabled={busy || Object.keys(patch).length > 0}
            onClick={() => run(`/donations/${id}/actions`, { action: "submit" }, { success: "Submitted" })}
          >
            Submit for screening
          </Btn>
        )}
        {d.state === "ON_HOLD" && (
          <Notice tone="warn">
            <b>On hold:</b> {d.holdReason}
          </Notice>
        )}
        {d.state === "REJECTED" && (
          <Notice tone="bad">
            <b>Rejected:</b> {d.holdReason}
          </Notice>
        )}
        {missing && (
          <Card className="space-y-3 p-5">
            <h2 className="font-extrabold text-forest">Supply the missing information</h2>
            <div className="grid gap-3 sm:grid-cols-3">
              {draft && (
                <>
                  <p>Save changes and finish donor verification before submitting.</p>
                  {Object.entries({
                    storage: ["hot_held", "refrigerated", "ambient"],
                    dietary: ["veg", "nonveg", "jain", "mixed"],
                  }).map(([k, list]) => (
                    <Field key={k} id={k} label={k}>
                      <Select
                        id={k}
                        value={patch[k] ?? d[k] ?? ""}
                        onChange={(e) => setPatch({ ...patch, [k]: e.target.value })}
                      >
                        <option disabled value="">
                          Choose
                        </option>
                        {list.map((x) => (
                          <option key={x}>{x}</option>
                        ))}
                      </Select>
                    </Field>
                  ))}
                  {["pickupFrom", "pickupUntil"].map((k) => (
                    <Field key={k} id={k} label={k}>
                      <Input
                        id={k}
                        type="datetime-local"
                        defaultValue={d[k] ? toLocalInput(new Date(d[k])) : ""}
                        onChange={(e) =>
                          setPatch({ ...patch, [k]: e.target.value ? new Date(e.target.value).toISOString() : null })
                        }
                      />
                    </Field>
                  ))}
                </>
              )}
              <Field label="Temperature (°C)" id="mt">
                <Input
                  id="mt"
                  type="number"
                  step="0.1"
                  onChange={(e) =>
                    setPatch((p) => ({ ...p, tempC: e.target.value === "" ? undefined : Number(e.target.value) }))
                  }
                />
              </Field>
              <Field label="Prepared at" id="mp">
                <Input
                  id="mp"
                  type="datetime-local"
                  onChange={(e) =>
                    setPatch((p) => ({
                      ...p,
                      preparedAt: e.target.value ? new Date(e.target.value).toISOString() : undefined,
                    }))
                  }
                />
              </Field>
              <Field label="Use by" id="mu">
                <Input
                  id="mu"
                  type="datetime-local"
                  onChange={(e) =>
                    setPatch((p) => ({
                      ...p,
                      useByAt: e.target.value ? new Date(e.target.value).toISOString() : undefined,
                    }))
                  }
                />
              </Field>
              <Field label="Allergens (comma-separated, or 'none')" id="ma">
                <Input
                  id="ma"
                  onChange={(e) =>
                    setPatch((p) => ({
                      ...p,
                      allergens:
                        e.target.value.trim().toLowerCase() === "none"
                          ? []
                          : e.target.value
                              .split(",")
                              .map((s) => s.trim())
                              .filter(Boolean),
                    }))
                  }
                />
              </Field>
              <Field label="Packaging" id="mk">
                <Select
                  id="mk"
                  defaultValue=""
                  onChange={(e) => setPatch((p) => ({ ...p, packaging: e.target.value || undefined }))}
                >
                  <option value="">Unchanged</option>
                  <option value="sealed">Sealed</option>
                  <option value="covered_containers">Covered containers</option>
                  <option value="open">Open</option>
                </Select>
              </Field>
            </div>
            <Btn
              disabled={busy || !Object.keys(patch).length}
              onClick={() =>
                run(
                  `/donations/${id}/actions`,
                  { action: "update", patch },
                  { success: draft ? "Draft saved" : "Updated; re-screening" },
                ).then((out) => {
                  if (out) setPatch({});
                })
              }
            >
              {draft ? "Save draft" : "Update and re-screen"}
            </Btn>
          </Card>
        )}
        <div className="grid gap-4 sm:grid-cols-4">
          <Stat label="Total" value={conservation.total} />
          <Stat label="Reserved / moving" value={conservation.allocated} />
          <Stat label="Unallocated" value={conservation.available} />
          <Stat label="Written off" value={conservation.writtenOff} sub="Shortfalls / unmatched at close" />
        </div>
        <section>
          <h2 className="mb-3 text-lg font-extrabold text-forest">Allocations</h2>
          {!allocations.length ? (
            <Empty title="No allocations yet">
              {d.matchSummary
                ? `Last matching run found ${d.matchSummary.ranked.length} eligible recipient(s).`
                : "Allocations appear after screening and matching."}
            </Empty>
          ) : (
            <div className="space-y-3">
              {allocations.map((a) => (
                <AllocationCard key={a.id} a={a} showDonor={false}>
                  {a.state === "VOLUNTEER_ASSIGNED" && (
                    <div className="w-full">
                      <p className="mb-2 text-sm">
                        Show this one-time code to <b>{a.volunteer?.name}</b> only after checking their identity.
                      </p>
                      <CodeBox allocationId={a.id} kind="pickup" label="Pickup verification code" />
                    </div>
                  )}
                  {["PICKUP_CONFIRMED", "IN_TRANSIT", "HANDOVER_PENDING", "DELIVERED", "COMPLETED"].includes(
                    a.state,
                  ) && (
                    <Btn
                      variant="danger"
                      size="sm"
                      onClick={async () => {
                        const r = await ask({
                          title: "Report a problem",
                          description: "An AnnSetu administrator reviews every report.",
                          reasons: DONOR_DISPUTE_REASONS,
                          minLength: 5,
                          confirmLabel: "Report problem",
                          tone: "danger",
                        });
                        if (r)
                          run(
                            `/allocations/${a.id}/actions`,
                            { action: "dispute", reason: r },
                            { success: "Dispute opened" },
                          );
                      }}
                    >
                      Report a problem
                    </Btn>
                  )}
                </AllocationCard>
              ))}
            </div>
          )}
        </section>
        {d.matchSummary && (
          <section>
            <h2 className="mb-3 text-lg font-extrabold text-forest">Who gets the food, and why</h2>
            <Card className="space-y-3 p-4 text-[15px]">
              {d.matchSummary.ranked.map((r) => (
                <div key={r.orgId}>
                  <p className="font-bold text-forest">{r.name}</p>
                  <ul className="list-disc pl-5">
                    {r.explanation.map((l) => (
                      <li key={l}>{l}</li>
                    ))}
                  </ul>
                </div>
              ))}
              {d.matchSummary.excluded.map((e) => (
                <p key={e.orgId} className="text-charcoal-70">
                  <b>Not chosen: {e.name}.</b> {e.reasons.join("; ")}
                </p>
              ))}
              <p className="text-xs text-charcoal-70">
                Policy {d.matchSummary.policyVersion}: illustrative thresholds, not professionally validated.
              </p>
            </Card>
          </section>
        )}
        {checks.length > 0 && (
          <section>
            <h2 className="mb-3 text-lg font-extrabold text-forest">Screening checks</h2>
            <Card className="divide-y divide-ivory-300">
              {checks.map((c) => (
                <div key={c.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-[15px]">
                  <span>
                    <b>{c.label}</b> — {c.detail}
                  </span>
                  <Pill state={c.result === "pass" ? "verified" : c.result === "fail" ? "rejected" : "pending"}>
                    {CHECK_LABEL[c.result] || "Checked"}
                  </Pill>
                </div>
              ))}
            </Card>
            <p className="mt-2 text-xs text-charcoal-70">
              Software eligibility screening only. Not a food-safety assessment.
            </p>
          </section>
        )}
        <section>
          <h2 className="mb-3 text-lg font-extrabold text-forest">Traceability timeline</h2>
          <Card className="p-5">
            <Timeline transitions={transitions} />
          </Card>
        </section>
        {!["COMPLETED", "CANCELLED", "REJECTED", "EXPIRED"].includes(d.state) && d.state !== "DRAFT" && (
          <Card className="p-4">
            <h2 className="font-extrabold text-forest">Raise a food-safety concern</h2>
            <div className="mt-2 flex flex-wrap gap-2">
              <Input
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Describe the concern"
                aria-label="Safety concern"
              />
              <Btn
                variant="danger"
                disabled={busy || note.length < 5}
                onClick={() =>
                  run(
                    `/donations/${id}/actions`,
                    { action: "raise_safety", note },
                    { success: "Donation placed on hold for review" },
                  )
                }
              >
                Place on hold
              </Btn>
            </div>
          </Card>
        )}
      </div>
    </>
  );
}

// Monthly statements for CSR records: one PDF per closed IST month with confirmed handovers.
function Statements() {
  const { data } = useQ("/csr", { refetch: false });
  return (
    <section>
      <h2 className="mb-1 text-lg font-extrabold text-forest">Monthly statements</h2>
      <p className="mb-3 text-[15px] text-charcoal-70">
        For your CSR records: meals per kitchen, who received them and when. A new one appears on the 1st of each month{" "}
        and is emailed to you when email is set up.
      </p>
      {!data ? (
        <Loading kind="list" />
      ) : data.items.length ? (
        <ul className="divide-y divide-ivory-300 rounded-lg border border-ivory-300 bg-white">
          {data.items.map((x) => (
            <li key={x.month} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <span className="font-semibold tabular">
                {new Date(`${x.month}-15T00:00:00Z`).toLocaleString("en-IN", {
                  month: "long",
                  year: "numeric",
                  timeZone: "UTC",
                })}{" "}
                · {x.summary.accepted} verified meals
              </span>
              <Btn as="a" size="sm" variant="ghost" href={`/api/csr?month=${x.month}`}>
                <Download size={15} aria-hidden="true" /> PDF
              </Btn>
            </li>
          ))}
        </ul>
      ) : (
        <Empty title="No statements yet">
          Your first statement appears after a month with confirmed handovers ends.
        </Empty>
      )}
    </section>
  );
}

export function ImpactReports() {
  const { data: m } = useMetrics();
  const list = usePagedAllocations("states=COMPLETED");
  return (
    <>
      <PageHeader
        title="Impact reports"
        sub="Track verified meals, delivery times and the communities you serve."
        actions={<DownloadLinks />}
      />
      <div className="space-y-6">
        <ImpactBoard m={m} />
        <BasisNote m={m} />
        <Statements />
        <section>
          <h2 className="mb-3 text-lg font-extrabold text-forest">Delivery receipts</h2>
          <Table head={["Date", "Food", "Recipient", "Accepted", "Receipt"]}>
            {(list.rows || []).map((a) => (
              <tr key={a.id}>
                <Td>{fmtDateTime(a.completedAt)}</Td>
                <Td>{a.donation.title}</Td>
                <Td>{a.recipient.name}</Td>
                <Td className="tabular">
                  {a.acceptedMeals} / {a.meals}
                </Td>
                <Td>
                  {a.receiptNo ? (
                    <a
                      className="font-bold text-forest underline"
                      href={`/api/receipts/${a.id}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {a.receiptNo}
                    </a>
                  ) : (
                    "—"
                  )}
                </Td>
              </tr>
            ))}
          </Table>
          {list.more && (
            <Btn variant="ghost" size="sm" className="mt-3" disabled={list.loading} onClick={list.loadMore}>
              Show older receipts
            </Btn>
          )}
        </section>
      </div>
    </>
  );
}
