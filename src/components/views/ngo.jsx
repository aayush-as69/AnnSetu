"use client";
import { Cover } from "../Overview";
import { Scanner, Forecast } from "../Tools";
import { Slip, SlipList } from "../Slip";
import { useState } from "react";
import { useT } from "../Language";
import { HeartHandshake, PackageCheck, Truck } from "lucide-react";
import { UploadField } from "../UploadField";
import { DAY_KEYS, describeDays, hasDay, toggleDay } from "@/lib/weekdays";
import Link from "next/link";
import { useAction, useQ, usePagedAllocations, fmtDateTime } from "@/lib/api";
import {
  useReasonSheet,
  Btn,
  Card,
  Empty,
  Field,
  Input,
  LinkBtn,
  Loading,
  PageHeader,
  Pill,
  Stat,
  Table,
  Td,
  Textarea,
} from "../ui";
import {
  AllocationCard,
  BasisNote,
  DownloadLinks,
  MetricsGrid,
  VerificationBanner,
  useMetrics,
  useProfile,
} from "./shared";

const ACTIVE = "RESERVED,VOLUNTEER_ASSIGNED,REASSIGNING,PICKUP_CONFIRMED,IN_TRANSIT,HANDOVER_PENDING,DISPUTED";

const REJECT_REASONS = ["full", "time", "unsuitable", "staff"];
const DISPUTE_REASONS = ["fewer", "condition", "packaging", "code"];
const reasonsFor = (t, keys) => keys.map((k) => t(`ngo.reasons.${k}`));

function Proposals({ rows }) {
  const { run, busy } = useAction();
  const [sheet, ask] = useReasonSheet();
  const t = useT();
  if (!rows.length)
    return (
      <Empty
        title={t("ngo.review.emptyTitle")}
        action={
          <LinkBtn href="/ngo/demand" size="sm" variant="ghost">
            {t("nav.ngo.demand")}
          </LinkBtn>
        }
      >
        {t("ngo.review.empty")}
      </Empty>
    );
  return (
    <div className="space-y-3">
      {sheet}
      {rows.map((a) => (
        <AllocationCard key={a.id} a={a}>
          <Btn
            size="sm"
            disabled={busy}
            onClick={() =>
              run(`/allocations/${a.id}/actions`, { action: "accept" }, { success: t("ngo.review.accepted") })
            }
          >
            {t("ngo.review.accept", { meals: a.meals })}
          </Btn>
          <Btn
            size="sm"
            variant="danger"
            disabled={busy}
            onClick={async () => {
              const r = await ask({
                title: t("ngo.review.sheetTitle"),
                description: t("ngo.review.sheetBody"),
                reasons: reasonsFor(t, REJECT_REASONS),
                minLength: 3,
                confirmLabel: t("ngo.review.sheetConfirm"),
                tone: "danger",
              });
              if (r)
                run(
                  `/allocations/${a.id}/actions`,
                  { action: "reject", reason: r },
                  { success: t("ngo.review.rejected") },
                );
            }}
          >
            {t("ngo.review.reject")}
          </Btn>
        </AllocationCard>
      ))}
    </div>
  );
}

export function NgoDashboard() {
  const t = useT();
  const { data: prof } = useProfile();
  const { data: m } = useMetrics();
  const { data } = useQ(`/allocations?states=${ACTIVE}`);
  const o = prof?.org;
  const rows = data?.allocations || [];
  const proposals = rows.filter(
    (a) => !a.recipientAcceptedAt && ["RESERVED", "VOLUNTEER_ASSIGNED", "REASSIGNING"].includes(a.state),
  );
  return (
    <>
      <Cover role="ngo" title={o?.name || t("ngo.home.title")} sub={t("ngo.home.sub")} />
      <div className="space-y-6">
        <Forecast demand />
        <VerificationBanner status={o?.verification} />
        <div className="card flex items-center gap-3 p-4">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-marigold-100 text-marigold-700">
            <HeartHandshake size={19} aria-hidden="true" />
          </span>
          <p className="tabular text-[15px] font-semibold">
            {t("ngo.home.needs", { demand: o?.demandMeals ?? "—", capacity: o?.capacityRemaining ?? "—" })}
          </p>
        </div>
        <section aria-labelledby="ngo-incoming">
          <h2 id="ngo-incoming" className="mb-3 text-lg font-extrabold text-forest">
            {t("ngo.home.coming")}
          </h2>
          {!data ? (
            <Loading kind="slip" label={t("ngo.home.loadingIncoming")} />
          ) : (
            <SlipList
              items={rows
                .filter((a) => a.recipientAcceptedAt)
                .map((a) => (
                  <Slip
                    key={a.id}
                    title={a.donation.title}
                    meals={a.meals}
                    summary={a.donor?.name}
                    state={a.state}
                    preparedAt={a.donation.preparedAt}
                    useByAt={a.donation.useByAt}
                    pickedAt={a.pickedAt}
                    deliveredAt={a.deliveredAt}
                  />
                ))}
              empty={t("ngo.home.comingEmpty")}
            />
          )}
        </section>
        {proposals.length > 0 && (
          <section>
            <h2 className="mb-3 text-lg font-extrabold text-forest">{t("ngo.home.decide")}</h2>
            <Proposals rows={proposals} />
          </section>
        )}
        <div className="card flex flex-wrap items-center gap-3 p-4">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-leaf-100 text-leaf-700">
            <PackageCheck size={19} aria-hidden="true" />
          </span>
          <p className="tabular min-w-0 flex-1 text-[15px] font-semibold">
            {t("ngo.home.delivered", { n: m?.mealsAccepted ?? "—" })}
          </p>
          <Link className="font-bold text-marigold-700 underline" href="/ngo/history">
            {t("ngo.home.history")}
          </Link>
        </div>
      </div>
    </>
  );
}

export function NgoDemand() {
  const { data } = useProfile();
  const o = data?.org;
  if (!o) return <Loading kind="list" />;
  return <NgoDemandForm key={o.id} o={o} />;
}

// Form state is initialised once from the loaded profile; the key resets it for another organisation.
function NgoDemandForm({ o }) {
  const t = useT();
  const { run, busy } = useAction();
  const [f, setF] = useState(() => ({
    demandMeals: o.demandMeals,
    dietaryAccepts: o.dietaryAccepts,
    allowsHotFood: o.allowsHotFood,
    requiresSealedPackaging: o.requiresSealedPackaging,
    maxHoursSincePrep: o.maxHoursSincePrep ?? "",
    requirementsNote: o.requirementsNote || "",
  }));
  const toggleDiet = (d) =>
    setF((x) => ({
      ...x,
      dietaryAccepts: x.dietaryAccepts.includes(d) ? x.dietaryAccepts.filter((y) => y !== d) : [...x.dietaryAccepts, d],
    }));
  return (
    <>
      <PageHeader title={t("ngo.demand.title")} sub={t("ngo.demand.sub")} />
      <form
        className="max-w-2xl space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          run(
            "/profile",
            {
              ...f,
              demandMeals: Number(f.demandMeals),
              maxHoursSincePrep: f.maxHoursSincePrep === "" ? null : Number(f.maxHoursSincePrep),
            },
            { method: "PATCH", success: t("ngo.demand.saved") },
          );
        }}
      >
        <Card className="space-y-4 p-5">
          <Field label={t("ngo.demand.outstanding")} id="dm" hint={t("ngo.demand.outstandingHint")}>
            <Input
              id="dm"
              type="number"
              min={0}
              value={f.demandMeals}
              onChange={(e) => setF({ ...f, demandMeals: e.target.value })}
            />
          </Field>
          <fieldset>
            <legend className="label">{t("ngo.demand.accept")}</legend>
            <div className="flex gap-4">
              {[
                ["veg", t("ngo.demand.veg")],
                ["nonveg", t("ngo.demand.nonveg")],
                ["jain", t("ngo.demand.jain")],
              ].map(([v, l]) => (
                <label key={v} className="flex items-center gap-2 font-semibold">
                  <input
                    type="checkbox"
                    className="accent-forest"
                    checked={f.dietaryAccepts.includes(v)}
                    onChange={() => toggleDiet(v)}
                  />
                  {l}
                </label>
              ))}
            </div>
          </fieldset>
          <label className="flex items-center gap-2 font-semibold">
            <input
              type="checkbox"
              className="accent-forest"
              checked={f.allowsHotFood}
              onChange={(e) => setF({ ...f, allowsHotFood: e.target.checked })}
            />{" "}
            {t("ngo.demand.hot")}
          </label>
          <label className="flex items-center gap-2 font-semibold">
            <input
              type="checkbox"
              className="accent-forest"
              checked={f.requiresSealedPackaging}
              onChange={(e) => setF({ ...f, requiresSealedPackaging: e.target.checked })}
            />{" "}
            {t("ngo.demand.sealed")}
          </label>
          <Field label={t("ngo.demand.maxHours")} id="mh">
            <Input
              id="mh"
              type="number"
              min={1}
              max={24}
              value={f.maxHoursSincePrep}
              onChange={(e) => setF({ ...f, maxHoursSincePrep: e.target.value })}
            />
          </Field>
          <Field label={t("ngo.demand.other")} id="rn">
            <Textarea
              id="rn"
              value={f.requirementsNote}
              onChange={(e) => setF({ ...f, requirementsNote: e.target.value })}
            />
          </Field>
        </Card>
        <Btn type="submit" disabled={busy}>
          {t("common.save")}
        </Btn>
      </form>
      <RecurringNeeds />
    </>
  );
}

function RecurringNeeds() {
  const t = useT();
  const { data } = useQ("/ngo/recurring");
  const { run, busy, fieldErrors } = useAction();
  const [f, setF] = useState({ weekdays: 63, meals: 80, windowStart: "19:00", windowEnd: "22:00" });
  const dayName = (i) => t(`ngo.recurring.day.${DAY_KEYS[i]}`);
  const sentence = (n) =>
    t("ngo.recurring.summary", {
      meals: n.meals,
      days: describeDays(n.weekdays, dayName, t("ngo.recurring.everyDay")),
      from: n.windowStart,
      to: n.windowEnd,
    });
  return (
    <Card className="mt-6 max-w-2xl space-y-4 p-5">
      <div>
        <h2 className="font-extrabold text-forest">{t("ngo.recurring.title")}</h2>
        <p className="text-[15px] text-charcoal-70">{t("ngo.recurring.sub")}</p>
      </div>
      {!data ? (
        <Loading />
      ) : data.items.length === 0 ? (
        <p className="smallprint">{t("ngo.recurring.empty")}</p>
      ) : (
        <ul className="divide-y divide-ivory-300">
          {data.items.map((n) => (
            <li key={n.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span className={n.active ? "font-semibold tabular" : "tabular text-charcoal-70 line-through"}>
                {sentence(n)}
                {!n.active && <span className="sr-only"> ({t("ngo.recurring.paused")})</span>}
              </span>
              <span className="flex gap-2">
                <Btn
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() =>
                    run(
                      `/ngo/recurring/${n.id}`,
                      { active: !n.active },
                      { method: "PATCH", success: t("ngo.recurring.updated") },
                    )
                  }
                >
                  {n.active ? t("ngo.recurring.pause") : t("ngo.recurring.resume")}
                </Btn>
                <Btn
                  size="sm"
                  variant="danger"
                  disabled={busy}
                  onClick={() =>
                    run(`/ngo/recurring/${n.id}`, undefined, { method: "DELETE", success: t("ngo.recurring.removed") })
                  }
                >
                  {t("ngo.recurring.remove")}
                </Btn>
              </span>
            </li>
          ))}
        </ul>
      )}
      <form
        className="space-y-3 border-t border-ivory-300 pt-4"
        onSubmit={(e) => {
          e.preventDefault();
          run("/ngo/recurring", { ...f, meals: Number(f.meals) }, { success: t("ngo.recurring.added") });
        }}
      >
        <fieldset aria-describedby={fieldErrors?.weekdays ? "weekdays-error" : undefined}>
          <legend className="label">{t("ngo.recurring.days")}</legend>
          <div className="flex flex-wrap gap-2">
            {DAY_KEYS.map((k, i) => (
              <button
                key={k}
                type="button"
                className="day-chip"
                aria-pressed={hasDay(f.weekdays, i)}
                onClick={() => setF((x) => ({ ...x, weekdays: toggleDay(x.weekdays, i) }))}
              >
                {dayName(i)}
              </button>
            ))}
          </div>
          {fieldErrors?.weekdays && (
            <p id="weekdays-error" className="field-error">
              {fieldErrors.weekdays}
            </p>
          )}
        </fieldset>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label={t("ngo.recurring.meals")} id="meals" error={fieldErrors?.meals}>
            <Input
              id="meals"
              type="number"
              min={1}
              value={f.meals}
              onChange={(e) => setF({ ...f, meals: e.target.value })}
            />
          </Field>
          <Field label={t("ngo.recurring.from")} id="windowStart" error={fieldErrors?.windowStart}>
            <Input
              id="windowStart"
              type="time"
              value={f.windowStart}
              onChange={(e) => setF({ ...f, windowStart: e.target.value })}
            />
          </Field>
          <Field label={t("ngo.recurring.to")} id="windowEnd" error={fieldErrors?.windowEnd}>
            <Input
              id="windowEnd"
              type="time"
              value={f.windowEnd}
              onChange={(e) => setF({ ...f, windowEnd: e.target.value })}
            />
          </Field>
        </div>
        <p className="text-[15px] font-semibold text-forest tabular" aria-live="polite">
          {f.weekdays ? sentence({ ...f, meals: f.meals || 0 }) : ""}
        </p>
        <Btn type="submit" disabled={busy || !f.weekdays}>
          {t("ngo.recurring.add")}
        </Btn>
      </form>
    </Card>
  );
}

export function NgoIncoming() {
  const t = useT();
  const { data } = useQ(`/allocations?states=${ACTIVE}`);
  const rows = (data?.allocations || []).filter((a) => a.recipientAcceptedAt);
  return (
    <>
      <PageHeader title={t("ngo.incoming.title")} sub={t("ngo.incoming.sub")} />
      {!data ? (
        <Loading label={t("common.loading")} />
      ) : rows.length === 0 ? (
        <Empty title={t("ngo.incoming.emptyTitle")} icon={Truck}>
          {t("ngo.incoming.empty")}
        </Empty>
      ) : (
        <div className="space-y-3">
          {rows.map((a) => (
            <AllocationCard key={a.id} a={a}>
              {a.state === "HANDOVER_PENDING" && <Pill state="HANDOVER_PENDING">{t("ngo.incoming.arrived")}</Pill>}
            </AllocationCard>
          ))}
        </div>
      )}
    </>
  );
}

export function NgoReview() {
  const t = useT();
  const { data } = useQ(`/allocations?states=RESERVED,VOLUNTEER_ASSIGNED,REASSIGNING`);
  const rows = (data?.allocations || []).filter((a) => !a.recipientAcceptedAt);
  return (
    <>
      <PageHeader title={t("ngo.review.title")} sub={t("ngo.review.sub")} />
      {!data ? <Loading label={t("common.loading")} /> : <Proposals rows={rows} />}
    </>
  );
}

export function NgoCapacity() {
  const { data } = useProfile();
  const o = data?.org;
  if (!o) return <Loading kind="list" />;
  return <NgoCapacityForm key={o.id} o={o} />;
}

function NgoCapacityForm({ o }) {
  const t = useT();
  const { run, busy } = useAction();
  const [f, setF] = useState(() => ({
    capacityMealsPerDay: o.capacityMealsPerDay,
    openFrom: o.openFrom,
    openTo: o.openTo,
  }));
  return (
    <>
      <PageHeader title={t("ngo.capacity.title")} sub={t("ngo.capacity.sub")} />
      <div className="grid max-w-3xl gap-4 sm:grid-cols-3">
        <Stat label={t("ngo.capacity.daily")} value={o.capacityMealsPerDay} />
        <Stat label={t("ngo.capacity.remaining")} value={o.capacityRemaining} />
        <Stat label={t("ngo.capacity.reliability")} value={`${Math.round(o.reliability * 100)}%`} />
      </div>
      <form
        className="mt-6 max-w-2xl space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          run(
            "/profile",
            { capacityMealsPerDay: Number(f.capacityMealsPerDay), openFrom: f.openFrom, openTo: f.openTo },
            { method: "PATCH", success: t("ngo.capacity.saved") },
          );
        }}
      >
        <Card className="grid gap-4 p-5 sm:grid-cols-3">
          <Field label={t("ngo.capacity.perDay")} id="c">
            <Input
              id="c"
              type="number"
              min={0}
              value={f.capacityMealsPerDay}
              onChange={(e) => setF({ ...f, capacityMealsPerDay: e.target.value })}
            />
          </Field>
          <Field label={t("ngo.capacity.from")} id="of">
            <Input id="of" type="time" value={f.openFrom} onChange={(e) => setF({ ...f, openFrom: e.target.value })} />
          </Field>
          <Field label={t("ngo.capacity.until")} id="ot" hint={t("ngo.capacity.untilHint")}>
            <Input id="ot" type="time" value={f.openTo} onChange={(e) => setF({ ...f, openTo: e.target.value })} />
          </Field>
        </Card>
        <Btn type="submit" disabled={busy}>
          {t("common.save")}
        </Btn>
      </form>
    </>
  );
}

export function NgoConfirm() {
  const t = useT();
  const { data } = useQ(`/allocations?states=HANDOVER_PENDING`);
  const { run, busy } = useAction();
  const [sheet, ask] = useReasonSheet();
  const [form, setForm] = useState({});
  const rows = data?.allocations || [];
  const upd = (id, k, v) => setForm((f) => ({ ...f, [id]: { ...(f[id] || {}), [k]: v } }));
  return (
    <>
      {sheet}
      <PageHeader title={t("ngo.confirm.title")} sub={t("ngo.confirm.sub")} />
      {!data ? (
        <Loading label={t("common.loading")} />
      ) : rows.length === 0 ? (
        <Empty title={t("ngo.confirm.emptyTitle")} icon={PackageCheck}>
          {t("ngo.confirm.empty")}
        </Empty>
      ) : (
        <div className="space-y-4">
          {rows.map((a) => {
            const v = form[a.id] || {};
            const accepted = v.accepted ?? a.meals;
            const rejected = a.meals - Number(accepted || 0);
            return (
              <AllocationCard key={a.id} a={a}>
                <form
                  className="grid w-full gap-3 sm:grid-cols-4"
                  onSubmit={(e) => {
                    e.preventDefault();
                    run(
                      `/allocations/${a.id}/actions`,
                      {
                        action: "deliver",
                        code: v.code || "",
                        acceptedMeals: Number(accepted),
                        rejectedMeals: rejected,
                        rejectionReason: v.reason,
                        ...(v.photo ? { evidenceKey: v.photo } : {}),
                      },
                      { success: t("ngo.confirm.verified") },
                    );
                  }}
                >
                  <Scanner id={a.id} kind="delivery" onCode={(code) => upd(a.id, "code", code)} />
                  <Field label={t("ngo.confirm.code")} id={`c${a.id}`}>
                    <Input
                      id={`c${a.id}`}
                      inputMode="numeric"
                      maxLength={6}
                      autoComplete="off"
                      required
                      value={v.code || ""}
                      onChange={(e) => upd(a.id, "code", e.target.value.replace(/\D/g, ""))}
                    />
                  </Field>
                  <Field label={t("ngo.confirm.acceptedOf", { meals: a.meals })} id={`a${a.id}`}>
                    <Input
                      id={`a${a.id}`}
                      type="number"
                      min={0}
                      max={a.meals}
                      value={accepted}
                      onChange={(e) => upd(a.id, "accepted", e.target.value)}
                    />
                  </Field>
                  <Field label={t("ngo.confirm.rejected")} id={`r${a.id}`}>
                    <Input id={`r${a.id}`} value={rejected} readOnly aria-readonly="true" />
                  </Field>
                  <Field label={t("ngo.confirm.reason")} id={`x${a.id}`}>
                    <Input
                      id={`x${a.id}`}
                      required={rejected > 0}
                      value={v.reason || ""}
                      onChange={(e) => upd(a.id, "reason", e.target.value)}
                    />
                  </Field>
                  <div className="sm:col-span-4">
                    <UploadField
                      purpose="handover"
                      accept="image/*"
                      capture="environment"
                      label={t("ngo.confirm.photo")}
                      hint={t("ngo.confirm.photoHint")}
                      value={v.photo}
                      previewUrl={v.photo && `/api/evidence/${v.photo}`}
                      onUploaded={(r) => upd(a.id, "photo", r.key)}
                    />
                  </div>
                  <div className="sm:col-span-4 flex flex-wrap gap-2">
                    <Btn type="submit" disabled={busy}>
                      {t("ngo.confirm.submit")}
                    </Btn>
                    <Btn
                      type="button"
                      variant="danger"
                      onClick={async () => {
                        const r = await ask({
                          title: t("ngo.confirm.disputeTitle"),
                          description: t("ngo.confirm.disputeBody"),
                          reasons: reasonsFor(t, DISPUTE_REASONS),
                          minLength: 5,
                          confirmLabel: t("ngo.confirm.disputeConfirm"),
                          tone: "danger",
                        });
                        if (r)
                          run(
                            `/allocations/${a.id}/actions`,
                            { action: "dispute", reason: r },
                            { success: t("ngo.confirm.disputeOpened") },
                          );
                      }}
                    >
                      {t("ngo.confirm.dispute")}
                    </Btn>
                  </div>
                </form>
              </AllocationCard>
            );
          })}
        </div>
      )}
    </>
  );
}

export function NgoHistory() {
  const t = useT();
  const list = usePagedAllocations("states=COMPLETED,FAILED,REJECTED,EXPIRED,CANCELLED");
  const { data: m } = useMetrics();
  return (
    <>
      <PageHeader title={t("ngo.history.title")} sub={t("ngo.history.sub")} actions={<DownloadLinks />} />
      <div className="space-y-6">
        <MetricsGrid m={m} compact />
        <Table head={["date", "food", "donor", "meals", "accepted", "state"].map((k) => t(`common.table.${k}`))}>
          {(list.rows || []).map((a) => (
            <tr key={a.id}>
              <Td>{fmtDateTime(a.completedAt || a.updatedAt)}</Td>
              <Td>{a.donation.title}</Td>
              <Td>{a.donor?.name}</Td>
              <Td className="tabular">{a.meals}</Td>
              <Td className="tabular">{a.acceptedMeals ?? "—"}</Td>
              <Td>
                <Pill state={a.state} />
              </Td>
            </tr>
          ))}
        </Table>
        {list.more && (
          <Btn variant="ghost" size="sm" className="mt-3" disabled={list.loading} onClick={list.loadMore}>
            {t("common.loadMore")}
          </Btn>
        )}
        <BasisNote m={m} />
      </div>
    </>
  );
}
