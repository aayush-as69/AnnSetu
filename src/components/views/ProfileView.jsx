"use client";
import { useState } from "react";
import Link from "next/link";
import { useAction, useQ } from "@/lib/api";
import { NCR_AREAS } from "@/lib/areas";
import { Btn, Card, Field, Input, Loading, Notice, PageHeader, Pill, Select } from "../ui";
import { useT } from "../Language";
import { UploadField } from "../UploadField";

export default function ProfileView({ mode }) {
  const { data } = useQ("/profile", { refetch: 60000 });
  const ent = data?.org || data?.volunteer;
  const role = data?.user?.role;
  if (!data) return <Loading />;
  if (role === "admin")
    return (
      <Notice>
        Administrator accounts have no organisation profile.{" "}
        <Link className="font-bold underline" href="/admin">
          Go to operations
        </Link>
        .
      </Notice>
    );
  if (!ent) return <Loading />;
  // The form is initialised once from the loaded profile; `ent` keeps refreshing for status.
  return <ProfileForm key={ent.id} mode={mode} ent={ent} role={role} />;
}

function ProfileForm({ mode, ent, role }) {
  const t = useT();
  const { run, busy, fieldErrors } = useAction();
  const [f, setF] = useState(() => ({ ...ent, areaName: ent.area || NCR_AREAS[0].name }));
  const status = ent.verification;
  const save = (e) => {
    e.preventDefault();
    const a = NCR_AREAS.find((x) => x.name === f.areaName);
    const body = {
      phone: f.phone || undefined,
      area: a?.name,
      lat: a?.lat,
      lng: a?.lng,
      address: f.address || undefined,
    };
    if (role !== "donor") body.whatsappOptIn = !!f.whatsappOptIn;
    if (role === "volunteer") {
      if (f.licenceDocKey !== ent.licenceDocKey) body.licenceDocKey = f.licenceDocKey;
    } else {
      if (f.verificationDocKey !== ent.verificationDocKey) body.verificationDocKey = f.verificationDocKey;
      if (role === "ngo") body.darpanId = f.darpanId || "";
    }
    if (role === "volunteer")
      Object.assign(body, {
        vehicle: f.vehicle,
        capacityMeals: Number(f.capacityMeals),
        idType: f.idType || undefined,
        idLast4: f.idLast4 || undefined,
      });
    else {
      body.name = f.name;
      if (role === "donor") body.fssaiLicense = f.fssaiLicense || undefined;
    }
    run("/profile", body, { method: "PATCH", success: "Profile saved" });
  };
  const steps = [
    ["Account created", true],
    ["Profile completed", role === "volunteer" ? !!f.idLast4 : !!(f.area && (f.phone || f.address))],
    ["Document uploaded", !!(role === "volunteer" ? ent.licenceDocKey : ent.verificationDocKey)],
    ["Reviewed by an AnnSetu administrator", status === "verified"],
  ];
  return (
    <>
      <PageHeader
        title={mode === "verification" ? "Verification status" : "Complete your onboarding"}
        sub="An administrator checks registration details before you can submit or receive food."
        actions={<Pill state={status} />}
      />
      <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <form onSubmit={save} className="space-y-4">
          <Card className="grid gap-4 p-5 sm:grid-cols-2">
            {role !== "volunteer" && (
              <div className="sm:col-span-2">
                <Field label="Organisation name" id="n">
                  <Input id="n" value={f.name || ""} onChange={(e) => setF({ ...f, name: e.target.value })} />
                </Field>
              </div>
            )}
            <Field label="Area" id="a">
              <Select id="a" value={f.areaName} onChange={(e) => setF({ ...f, areaName: e.target.value })}>
                {NCR_AREAS.map((a) => (
                  <option key={a.name}>{a.name}</option>
                ))}
              </Select>
            </Field>
            <Field label="Mobile number" id="phone" error={fieldErrors?.phone}>
              <Input
                id="phone"
                type="tel"
                autoComplete="tel"
                value={f.phone || ""}
                onChange={(e) => setF({ ...f, phone: e.target.value })}
              />
            </Field>
            {role !== "volunteer" && (
              <div className="sm:col-span-2">
                <Field
                  label="Street address (private)"
                  id="ad"
                  hint="Shared only with the volunteer assigned to a delivery."
                >
                  <Input id="ad" value={f.address || ""} onChange={(e) => setF({ ...f, address: e.target.value })} />
                </Field>
              </div>
            )}
            {role === "donor" && (
              <Field label="FSSAI licence / registration" id="fs">
                <Input
                  id="fs"
                  value={f.fssaiLicense || ""}
                  onChange={(e) => setF({ ...f, fssaiLicense: e.target.value })}
                />
              </Field>
            )}
            {role === "volunteer" && (
              <>
                <Field label="Vehicle" id="v">
                  <Select id="v" value={f.vehicle} onChange={(e) => setF({ ...f, vehicle: e.target.value })}>
                    <option value="bike">Bike</option>
                    <option value="scooter">Scooter</option>
                    <option value="car">Car</option>
                    <option value="van">Van / tempo</option>
                  </Select>
                </Field>
                <Field label="Capacity (meals)" id="c">
                  <Input
                    id="c"
                    type="number"
                    min={1}
                    value={f.capacityMeals}
                    onChange={(e) => setF({ ...f, capacityMeals: e.target.value })}
                  />
                </Field>
                <Field label="Identity document" id="it">
                  <Select id="it" value={f.idType || ""} onChange={(e) => setF({ ...f, idType: e.target.value })}>
                    <option value="">Select…</option>
                    <option value="aadhaar">Aadhaar</option>
                    <option value="driving_licence">Driving licence</option>
                    <option value="voter_id">Voter ID</option>
                    <option value="passport">Passport</option>
                  </Select>
                </Field>
                <Field label="Last 4 digits only" id="il" hint="We never store the full number.">
                  <Input
                    id="il"
                    inputMode="numeric"
                    maxLength={4}
                    pattern="\d{4}"
                    value={f.idLast4 || ""}
                    onChange={(e) => setF({ ...f, idLast4: e.target.value.replace(/\D/g, "") })}
                  />
                </Field>
              </>
            )}
            <fieldset className="sm:col-span-2 space-y-3 rounded-lg border border-ivory-300 p-3">
              <legend className="label px-1">Verification document</legend>
              {role === "ngo" && (
                <Field
                  label="NGO Darpan ID"
                  id="darpanId"
                  hint="From ngodarpan.gov.in, for example UP/2017/0123456."
                  error={fieldErrors?.darpanId}
                >
                  <Input
                    id="darpanId"
                    value={f.darpanId || ""}
                    onChange={(e) => setF({ ...f, darpanId: e.target.value })}
                  />
                </Field>
              )}
              {role === "volunteer" ? (
                <UploadField
                  purpose="verification"
                  label="Photo of your driving licence"
                  hint="A clear photo of the front. Only AnnSetu administrators can see it."
                  accept="image/*"
                  capture="environment"
                  value={f.licenceDocKey}
                  previewUrl={f.licenceDocKey && `/api/evidence/${f.licenceDocKey}`}
                  onUploaded={(r) => setF({ ...f, licenceDocKey: r.key })}
                  error={fieldErrors?.licenceDocKey}
                />
              ) : (
                <UploadField
                  purpose="verification"
                  label={role === "ngo" ? "NGO registration certificate" : "FSSAI licence or registration"}
                  hint="Photo or PDF, up to 3 MB. Only AnnSetu administrators can see it."
                  accept="image/*,application/pdf"
                  value={f.verificationDocKey}
                  previewUrl={f.verificationDocKey && `/api/evidence/${f.verificationDocKey}`}
                  onUploaded={(r) => setF({ ...f, verificationDocKey: r.key })}
                  error={fieldErrors?.verificationDocKey}
                />
              )}
              <p className="hint">Uploading a new document sends your account back to review.</p>
            </fieldset>
            {role !== "donor" && (
              <fieldset className="sm:col-span-2 rounded-lg border border-ivory-300 p-3">
                <legend className="label px-1">{t("common.alerts.title")}</legend>
                <label className="flex items-start gap-2 text-[15px]">
                  <input
                    type="checkbox"
                    className="mt-1 h-5 w-5"
                    checked={!!f.whatsappOptIn}
                    onChange={(e) => setF({ ...f, whatsappOptIn: e.target.checked })}
                    aria-describedby="wa-hint"
                  />{" "}
                  {t("common.alerts.optIn")}
                </label>
                <p id="wa-hint" className="hint mt-1">
                  {f.whatsappOptIn && !f.phone ? t("common.alerts.phoneNeeded") : t("common.alerts.hint")}
                </p>
              </fieldset>
            )}
          </Card>
          <Btn type="submit" disabled={busy}>
            Save profile
          </Btn>
        </form>
        <Card className="h-fit p-5">
          <h2 className="font-extrabold text-forest">Progress</h2>
          <ol className="mt-3 space-y-3">
            {steps.map(([l, done]) => (
              <li key={l} className="flex items-center gap-2 text-[15px]">
                <span
                  className={`flex h-6 w-6 items-center justify-center rounded-full text-sm font-bold ${done ? "bg-forest text-white" : "bg-ivory-200"}`}
                  aria-hidden="true"
                >
                  {done ? "✓" : ""}
                </span>
                <span className={done ? "font-semibold" : "text-charcoal-70"}>
                  {l}
                  {done ? "" : " (pending)"}
                </span>
              </li>
            ))}
          </ol>
          {ent.verificationNote && (
            <p className="mt-3 text-sm">
              <b>Reviewer note:</b> {ent.verificationNote}
            </p>
          )}
          {status === "verified" && (
            <Btn as={Link} href={`/${role}`} className="mt-4 w-full">
              Go to dashboard
            </Btn>
          )}
        </Card>
      </div>
    </>
  );
}
