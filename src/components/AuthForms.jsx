"use client";
import { T } from "@/components/Language";
import { useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { api } from "@/lib/api";
import { NCR_AREAS, DONOR_TYPES } from "@/lib/areas";
import { Btn, Field, Input, Select, Textarea, Notice, Card } from "./ui";

function useSubmit(fn) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [done, setDone] = useState(null);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      setDone(await fn(Object.fromEntries(new FormData(e.currentTarget))));
    } catch (x) {
      setErr(x.message);
    } finally {
      setBusy(false);
    }
  };
  return { busy, err, done, submit };
}
const Err = ({ err }) => (err ? <Notice tone="bad">{err}</Notice> : null);
const dest = (role) => `/${role}`;

export function LoginForm() {
  const router = useRouter();
  const { busy, err, submit } = useSubmit(async (f) => {
    const r = await api("/auth/login", { method: "POST", body: f });
    router.push(dest(r.role));
    router.refresh();
  });
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <Field label="Email" id="email">
        <Input id="email" name="email" type="email" autoComplete="email" required />
      </Field>
      <Field label="Password" id="password">
        <Input id="password" name="password" type="password" autoComplete="current-password" required />
      </Field>
      <Err err={err} />
      <Btn type="submit" disabled={busy} className="w-full">
        {busy ? "Signing in…" : "Sign in"}
      </Btn>
      <p className="text-sm">
        <Link className="font-bold text-forest underline" href="/forgot-password">
          Forgot password?
        </Link>{" "}
        ·{" "}
        <Link className="font-bold text-forest underline" href="/register">
          Create an account
        </Link>
      </p>
      <Notice>
        Just exploring? The{" "}
        <Link className="font-bold underline" href="/demo">
          demo
        </Link>{" "}
        uses separate fictional data and needs no account.
      </Notice>
    </form>
  );
}

export function RegisterForm() {
  const router = useRouter();
  const sp = useSearchParams();
  const [role, setRole] = useState(["donor", "ngo", "volunteer"].includes(sp.get("role")) ? sp.get("role") : "donor");
  const { busy, err, submit } = useSubmit(async (f) => {
    const area = NCR_AREAS.find((a) => a.name === f.area);
    const body = { ...f, role, lat: area?.lat, lng: area?.lng, city: area?.city };
    Object.keys(body).forEach((k) => (body[k] === "" || body[k] === undefined) && delete body[k]);
    await api("/auth/register", { method: "POST", body });
    router.push("/onboarding");
    router.refresh();
  });
  return (
    <form onSubmit={submit} className="space-y-4">
      <fieldset>
        <legend className="label">I am registering as</legend>
        <div className="grid grid-cols-3 gap-2">
          {[
            ["donor", "Food donor"],
            ["ngo", "NGO / shelter"],
            ["volunteer", "Volunteer"],
          ].map(([v, l]) => (
            <label
              key={v}
              className={`cursor-pointer rounded-lg border px-3 py-2.5 text-center text-[15px] font-bold ${role === v ? "border-marigold-700 bg-marigold-700 text-white" : "border-ivory-300 bg-white"}`}
            >
              <input
                type="radio"
                name="roleSel"
                value={v}
                checked={role === v}
                onChange={() => setRole(v)}
                className="sr-only"
              />
              {l}
            </label>
          ))}
        </div>
      </fieldset>
      <Field label="Your name" id="name">
        <Input id="name" name="name" required minLength={2} autoComplete="name" />
      </Field>
      {role !== "volunteer" && (
        <Field label={role === "donor" ? "Organisation / business name" : "NGO or shelter name"} id="orgName">
          <Input id="orgName" name="orgName" required />
        </Field>
      )}
      {role === "donor" && (
        <Field
          label="Report code (optional)"
          id="inviteCode"
          hint="Use the code from your callback to claim your draft. Complete verification before submitting."
        >
          <Input id="inviteCode" name="inviteCode" autoComplete="off" />
        </Field>
      )}
      {role === "donor" && (
        <Field label="Donor type" id="orgSubtype">
          <Select id="orgSubtype" name="orgSubtype">
            {DONOR_TYPES.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </Select>
        </Field>
      )}
      {role === "ngo" && <input type="hidden" name="orgSubtype" value="ngo" />}
      {role === "volunteer" && (
        <Field label="Vehicle" id="vehicle">
          <Select id="vehicle" name="vehicle">
            <option value="bike">Bike</option>
            <option value="scooter">Scooter</option>
            <option value="car">Car</option>
            <option value="van">Van / tempo</option>
          </Select>
        </Field>
      )}
      <Field label="Area" id="area" hint="Choose the nearest locality. Exact addresses are never shown publicly.">
        <Select id="area" name="area" required>
          {NCR_AREAS.map((a) => (
            <option key={a.name}>{a.name}</option>
          ))}
        </Select>
      </Field>
      {role !== "volunteer" && (
        <Field label="FSSAI licence / registration no. (if any)" id="fssaiLicense">
          <Input id="fssaiLicense" name="fssaiLicense" />
        </Field>
      )}
      <Field label="Mobile number" id="phone">
        <Input id="phone" name="phone" type="tel" autoComplete="tel" />
      </Field>
      <Field label="Email" id="email">
        <Input id="email" name="email" type="email" required autoComplete="email" />
      </Field>
      <Field label="Password" id="password" hint="At least 10 characters.">
        <Input id="password" name="password" type="password" required minLength={10} autoComplete="new-password" />
      </Field>
      <Err err={err} />
      <Btn type="submit" disabled={busy} className="w-full">
        {busy ? "Creating account…" : "Create account"}
      </Btn>
      <p className="text-sm text-charcoal-70">
        New organisations and volunteers are reviewed by an AnnSetu administrator before they can take part.
        Administrator accounts cannot be self-registered.
      </p>
    </form>
  );
}

export function ForgotForm() {
  const { busy, err, done, submit } = useSubmit((f) => api("/auth/forgot", { method: "POST", body: f }));
  return (
    <form onSubmit={submit} className="space-y-4">
      <Field label="Account email" id="email">
        <Input id="email" name="email" type="email" required />
      </Field>
      <Err err={err} />
      <Btn type="submit" disabled={busy} className="w-full">
        Send reset link
      </Btn>
      {done && (
        <Notice>
          {done.message}{" "}
          {done.devResetLink && (
            <>
              <br />
              <b>Local development mailbox:</b>{" "}
              <Link className="underline" href={done.devResetLink}>
                open reset link
              </Link>{" "}
              ({done.delivery}).
            </>
          )}
        </Notice>
      )}
    </form>
  );
}

export function ResetForm() {
  const sp = useSearchParams();
  const router = useRouter();
  const { busy, err, submit } = useSubmit(async (f) => {
    await api("/auth/reset", { method: "POST", body: { token: sp.get("token"), password: f.password } });
    router.push("/login");
  });
  return (
    <form onSubmit={submit} className="space-y-4">
      <Field label="New password" id="password" hint="At least 10 characters.">
        <Input id="password" name="password" type="password" required minLength={10} autoComplete="new-password" />
      </Field>
      <Err err={err} />
      <Btn type="submit" disabled={busy} className="w-full">
        Set new password
      </Btn>
    </form>
  );
}

export function ContactForm() {
  const { busy, err, done, submit } = useSubmit((f) => api("/contact", { method: "POST", body: f }));
  if (done)
    return <Notice>Thank you — your message has been recorded. We will reply to the email you provided.</Notice>;
  return (
    <form onSubmit={submit} className="space-y-4">
      <Field label="Name" id="name">
        <Input id="name" name="name" required />
      </Field>
      <Field label="Email" id="email">
        <Input id="email" name="email" type="email" required />
      </Field>
      <Field label="I am a…" id="kind">
        <Select id="kind" name="kind">
          <option>Restaurant / hotel / caterer</option>
          <option>Wedding or event venue</option>
          <option>NGO or shelter</option>
          <option>Volunteer</option>
          <option>Food-safety adviser</option>
          <option>Other</option>
        </Select>
      </Field>
      <Field label="Message" id="message">
        <Textarea id="message" name="message" required minLength={10} rows={5} />
      </Field>
      <Err err={err} />
      <Btn type="submit" disabled={busy}>
        Send message
      </Btn>
    </form>
  );
}

export function DemoEntry() {
  const router = useRouter();
  const [busy, setBusy] = useState(null);
  const [err, setErr] = useState(null);
  const go = async (role, target) => {
    setBusy(role);
    setErr(null);
    try {
      await api("/demo/enter", { method: "POST", body: { role } });
      router.push(target || `/${role}`);
      router.refresh();
    } catch (e) {
      setErr(e.message);
      setBusy(null);
    }
  };
  const roles = [
    ["admin", "Administrator", "Operations centre, map, queues, audit log"],
    ["donor", "Donor", "Anand Vatika Banquets, Greater Noida"],
    ["ngo", "NGO / shelter", "Asha Night Shelter (Shelter A)"],
    ["volunteer", "Volunteer", "Rohit Chauhan, van, 120-meal capacity"],
  ];
  return (
    <div className="space-y-6">
      <Card className="demo-cover p-5">
        <h2 className="text-xl font-extrabold text-forest">
          <T>The 10 PM Wedding Rescue</T>
        </h2>
        <p className="mt-1 text-[15px]">
          150 surplus meals from a winter wedding in Greater Noida. Shelter A needs 90, Shelter B needs 60. Assign
          volunteers, handle a cancellation and verify both deliveries.
        </p>
        <Btn className="mt-4" variant="accent" disabled={!!busy} onClick={() => go("admin", "/rescue-demo")}>
          {busy === "admin" ? "Preparing demo…" : "Start the guided scenario"}
        </Btn>
      </Card>
      <div>
        <h2 className="mb-3 font-extrabold text-forest">
          <T>Or explore a role</T>
        </h2>
        <div className="grid gap-3 sm:grid-cols-2">
          {roles.map(([r, t, d]) => (
            <button
              key={r}
              onClick={() => go(r)}
              disabled={!!busy}
              data-role={r}
              className="demo-choice card p-4 text-left transition-colors hover:border-forest disabled:opacity-60"
            >
              <span className="block text-lg font-extrabold text-forest">
                <T>{t}</T>
              </span>
              <span className="text-[15px] text-charcoal-70">{d}</span>
              {busy === r && <span className="mt-1 block text-sm font-bold text-terracotta-700">Opening…</span>}
            </button>
          ))}
        </div>
      </div>
      <Err err={err} />
      <Notice tone="warn">
        Demo mode is a separate, simulated environment with fictional data. Switching roles never grants production
        privileges, and nothing here touches real organisations.
      </Notice>
    </div>
  );
}
