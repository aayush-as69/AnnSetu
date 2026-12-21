"use client";
import { Cover } from "../Overview";
import { Scanner } from "../Tools";
import { useState } from "react";
import { useT } from "../Language";
import { UploadField } from "../UploadField";
import Link from "next/link";
import { Download, MapPin, Navigation, Route } from "lucide-react";
import { useAction, useQ, usePagedAllocations, fmtDateTime, fmtTime } from "@/lib/api";
import {
  useReasonSheet,
  Btn,
  Card,
  Empty,
  Field,
  Input,
  LinkBtn,
  Loading,
  Notice,
  PageHeader,
  Pill,
  Select,
  Stat,
  Table,
  Td,
} from "../ui";
import { AllocationCard, CodeBox, VerificationBanner, useMetrics, useProfile } from "./shared";

const ACTIVE = "VOLUNTEER_ASSIGNED,PICKUP_CONFIRMED,IN_TRANSIT,HANDOVER_PENDING";
import { mapsLink } from "@/lib/navigation";

export function VolDashboard() {
  const t = useT();
  const { data } = useProfile();
  const { data: m } = useMetrics();
  const { data: act } = useQ(`/allocations?states=${ACTIVE}`);
  const { run, busy } = useAction();
  const v = data?.volunteer;
  const mission = act?.allocations?.[0];
  return (
    <>
      <Cover
        role="volunteer"
        title={v ? t("volunteer.home.hello", { name: v.name.split(" ")[0] }) : t("volunteer.home.title")}
        sub={t("volunteer.home.sub")}
      />
      <div className="space-y-6">
        <VerificationBanner status={v?.verification} kind="volunteer" />
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label={t("volunteer.home.completed")} value={v?.completedCount} />
          <Stat
            label={t("volunteer.home.reliability")}
            value={v ? `${Math.round(v.reliability * 100)}%` : "—"}
            sub={t("volunteer.home.reliabilitySub")}
          />
          <Stat label={t("volunteer.home.carried")} value={m?.mealsAccepted} />
          <Stat label={t("volunteer.home.cancellations")} value={v?.cancelledCount} />
        </div>
        <Card className="flex flex-wrap items-center justify-between gap-3 p-5">
          <div>
            <h2 className="font-extrabold text-forest">{t("volunteer.home.certificate")}</h2>
            <p className="text-[15px] text-charcoal-70">{t("volunteer.home.certificateSub")}</p>
          </div>
          <a className="btn btn-ghost" href="/api/volunteer/certificate" download>
            <Download size={17} aria-hidden="true" />
            {t("volunteer.home.certificateDownload")}
          </a>
        </Card>
        <Card className="space-y-4 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-extrabold text-forest">{t("volunteer.home.availability")}</h2>
              <p className="text-[15px] text-charcoal-70">
                {v?.available ? t("volunteer.home.available") : t("volunteer.home.offline")}
              </p>
            </div>
            <Btn
              variant={v?.available ? "ghost" : "primary"}
              disabled={busy || v?.verification !== "verified"}
              onClick={() =>
                run(
                  "/profile",
                  { available: !v.available },
                  {
                    method: "PATCH",
                    success: v.available ? t("volunteer.home.nowOffline") : t("volunteer.home.nowAvailable"),
                  },
                )
              }
            >
              {v?.available ? t("volunteer.home.goOffline") : t("volunteer.home.goAvailable")}
            </Btn>
          </div>
          {v && <VehicleForm key={v.id} v={v} />}
          <p className="hint">{t("volunteer.home.locationNote")}</p>
        </Card>
        <section>
          <h2 className="mb-3 text-lg font-extrabold text-forest">{t("volunteer.home.current")}</h2>
          {!act ? (
            <Loading label={t("common.loading")} />
          ) : !mission ? (
            <Empty
              title={t("volunteer.home.emptyTitle")}
              icon={Route}
              action={
                <LinkBtn href="/volunteer/nearby" size="sm">
                  {t("volunteer.home.browse")}
                </LinkBtn>
              }
            >
              {t("volunteer.home.empty")}
            </Empty>
          ) : (
            <AllocationCard a={mission}>
              <Btn as={Link} href="/volunteer/mission" size="sm">
                {t("volunteer.home.open")}
              </Btn>
            </AllocationCard>
          )}
        </section>
      </div>
    </>
  );
}

function VehicleForm({ v }) {
  const t = useT();
  const { run, busy } = useAction();
  const [f, setF] = useState(() => ({ vehicle: v.vehicle, capacityMeals: v.capacityMeals }));
  const locate = () =>
    navigator.geolocation?.getCurrentPosition(
      (p) =>
        run(
          "/profile",
          { lat: p.coords.latitude, lng: p.coords.longitude },
          { method: "PATCH", success: t("volunteer.vehicle.located") },
        ),
      () => {},
    );
  return (
    <form
      className="grid gap-3 sm:grid-cols-4"
      onSubmit={(e) => {
        e.preventDefault();
        run(
          "/profile",
          { vehicle: f.vehicle, capacityMeals: Number(f.capacityMeals) },
          { method: "PATCH", success: t("volunteer.vehicle.saved") },
        );
      }}
    >
      <Field label={t("volunteer.vehicle.vehicle")} id="vh">
        <Select id="vh" value={f.vehicle} onChange={(e) => setF({ ...f, vehicle: e.target.value })}>
          {["bike", "scooter", "car", "van"].map((k) => (
            <option key={k} value={k}>
              {t(`volunteer.vehicle.${k}`)}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={t("volunteer.vehicle.capacity")} id="cp">
        <Input
          id="cp"
          type="number"
          min={1}
          max={500}
          value={f.capacityMeals}
          onChange={(e) => setF({ ...f, capacityMeals: e.target.value })}
        />
      </Field>
      <div className="flex items-end gap-2 sm:col-span-2">
        <Btn type="submit" disabled={busy}>
          {t("volunteer.vehicle.save")}
        </Btn>
        <Btn type="button" variant="ghost" onClick={locate}>
          {t("volunteer.vehicle.locate")}
        </Btn>
      </div>
    </form>
  );
}

export function VolNearby() {
  const t = useT();
  const { data, error } = useQ("/volunteer/nearby", { refetch: 60000 });
  const { run, busy } = useAction();
  return (
    <>
      <PageHeader title={t("volunteer.nearby.title")} sub={t("volunteer.nearby.sub")} />
      {error ? (
        <Notice tone="bad">{error.message}</Notice>
      ) : !data ? (
        <Loading label={t("common.loading")} />
      ) : data.assignments.length === 0 ? (
        <Empty title={t("volunteer.nearby.emptyTitle")} icon={MapPin}>
          {t("volunteer.nearby.empty")}
        </Empty>
      ) : (
        <div className="space-y-3">
          {data.assignments.map((a) => (
            <AllocationCard key={a.id} a={a} showDonor={false}>
              <p className="w-full text-[15px] tabular">
                {t("volunteer.nearby.distance", {
                  km: a.toPickupKm ?? "—",
                  min: a.toPickupMinutes ?? "—",
                  area: a.donation.pickupArea,
                  to: a.recipient.area,
                  trip: a.distanceKm,
                })}
              </p>
              {a.urgent && <Pill state="ON_HOLD">{t("volunteer.nearby.urgent")}</Pill>}
              <Btn
                disabled={busy || !a.canAccept}
                onClick={() =>
                  run(`/allocations/${a.id}/actions`, { action: "claim" }, { success: t("volunteer.nearby.accepted") })
                }
              >
                {t("volunteer.nearby.accept")}
              </Btn>
              {!a.canAccept && <span className="text-sm text-terracotta-700">{a.blockers.join(" · ")}</span>}
            </AllocationCard>
          ))}
        </div>
      )}
    </>
  );
}

const DELAY_MINUTES = ["10", "20", "30", "45", "60"];
const CANCEL_REASONS = ["vehicle", "unwell", "family", "traffic"];

export function VolMission({ section = "all" }) {
  const t = useT();
  const [sheet, ask] = useReasonSheet();
  const { data } = useQ(`/allocations?states=${ACTIVE}`, { refetch: 60000 });
  const { run, busy } = useAction();
  const [pk, setPk] = useState({ code: "", qty: "", photo: null });
  const a = data?.allocations?.[0];
  const titles = {
    all: t("volunteer.mission.titleAll"),
    pickup: t("volunteer.mission.titlePickup"),
    navigation: t("volunteer.mission.titleNavigation"),
    delivery: t("volunteer.mission.titleDelivery"),
  };
  if (!data) return <Loading label={t("common.loading")} />;
  if (!a)
    return (
      <>
        <PageHeader title={titles[section]} />
        <Empty
          title={t("volunteer.mission.emptyTitle")}
          icon={Route}
          action={
            <LinkBtn href="/volunteer/nearby" size="sm">
              {t("volunteer.mission.find")}
            </LinkBtn>
          }
        >
          {t("volunteer.mission.empty")}
        </Empty>
      </>
    );
  const show = (s) => section === "all" || section === s;
  const act = (action, extra = {}, success) => run(`/allocations/${a.id}/actions`, { action, ...extra }, { success });
  // Exact pins navigate to coordinates; locality centres are replaced by the street address.
  const toPickup = mapsLink({
    lat: a.donation.pickupLat,
    lng: a.donation.pickupLng,
    precise: a.donation.pickupPrecise,
    address: [a.donor?.address, a.donation.pickupArea].filter(Boolean).join(", "),
  });
  const toDest = mapsLink({
    lat: a.recipient.lat,
    lng: a.recipient.lng,
    precise: false,
    address: [a.recipient.address, a.recipient.area].filter(Boolean).join(", "),
  });
  return (
    <>
      {sheet}
      <PageHeader title={titles[section]} sub={t("volunteer.mission.sub")} />
      <div className="space-y-5">
        <AllocationCard a={a} />
        {show("navigation") && (
          <Card className="p-5">
            <h2 className="font-extrabold text-forest">{t("volunteer.mission.navigation")}</h2>
            <p className="mt-1 text-[15px]">
              {a.state === "VOLUNTEER_ASSIGNED"
                ? t("volunteer.mission.goPickup", {
                    place: `${a.donor?.name}, ${a.donation.pickupArea}${a.donor?.address ? ` — ${a.donor.address}` : ""}`,
                  })
                : t("volunteer.mission.goDeliver", {
                    place: `${a.recipient.name}, ${a.recipient.area}${a.recipient.address ? ` — ${a.recipient.address}` : ""}`,
                  })}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              {a.state === "VOLUNTEER_ASSIGNED" && toPickup && (
                <Btn as="a" href={toPickup} target="_blank" rel="noreferrer">
                  <Navigation size={16} aria-hidden="true" /> {t("volunteer.mission.navPickup")}
                </Btn>
              )}
              {["PICKUP_CONFIRMED", "IN_TRANSIT", "HANDOVER_PENDING"].includes(a.state) && toDest && (
                <Btn as="a" href={toDest} target="_blank" rel="noreferrer">
                  <Navigation size={16} aria-hidden="true" /> {t("volunteer.mission.navRecipient")}
                </Btn>
              )}
              <Btn
                variant="ghost"
                onClick={async () => {
                  const m = await ask({
                    title: t("volunteer.mission.delayTitle"),
                    description: t("volunteer.mission.delayBody"),
                    reasons: DELAY_MINUTES.map((value) => ({ value, label: t(`volunteer.mission.delay${value}`) })),
                    allowOther: false,
                    confirmLabel: t("volunteer.mission.delayConfirm"),
                  });
                  if (m)
                    act(
                      "delay",
                      { minutes: Number(m), note: "Reported by volunteer" },
                      t("volunteer.mission.delayReported"),
                    );
                }}
              >
                {t("volunteer.mission.delay")}
              </Btn>
            </div>
            <p className="hint">{t("volunteer.mission.navHint")}</p>
          </Card>
        )}
        {show("pickup") && a.state === "VOLUNTEER_ASSIGNED" && (
          <Card className="space-y-3 p-5">
            <h2 className="font-extrabold text-forest">{t("volunteer.mission.verifyPickup")}</h2>
            <p className="text-[15px]">{t("volunteer.mission.verifyPickupBody")}</p>
            {!a.recipientAcceptedAt && (
              <Notice tone="warn">{t("volunteer.mission.notAccepted", { time: fmtTime(a.reservedUntil) })}</Notice>
            )}
            <form
              className="grid gap-3 sm:grid-cols-3"
              onSubmit={(e) => {
                e.preventDefault();
                act(
                  "pickup",
                  {
                    code: pk.code,
                    collectedMeals: Number(pk.qty || a.meals),
                    ...(pk.photo ? { evidenceKey: pk.photo } : {}),
                  },
                  t("volunteer.mission.pickupVerified"),
                );
              }}
            >
              <Scanner id={a.id} kind="pickup" onCode={(code) => setPk((x) => ({ ...x, code }))} />
              <Field label={t("volunteer.mission.donorCode")} id="pc">
                <Input
                  id="pc"
                  inputMode="numeric"
                  maxLength={6}
                  required
                  autoComplete="off"
                  value={pk.code}
                  onChange={(e) => setPk({ ...pk, code: e.target.value.replace(/\D/g, "") })}
                />
              </Field>
              <Field label={t("volunteer.mission.collected", { meals: a.meals })} id="pq">
                <Input
                  id="pq"
                  type="number"
                  min={1}
                  max={a.meals}
                  value={pk.qty}
                  placeholder={String(a.meals)}
                  onChange={(e) => setPk({ ...pk, qty: e.target.value })}
                />
              </Field>
              <div className="sm:col-span-3">
                <UploadField
                  purpose="handover"
                  accept="image/*"
                  capture="environment"
                  label={t("volunteer.mission.photo")}
                  hint={t("volunteer.mission.photoHint")}
                  value={pk.photo}
                  previewUrl={pk.photo && `/api/evidence/${pk.photo}`}
                  onUploaded={(r) => setPk((x) => ({ ...x, photo: r.key }))}
                />
              </div>
              <div className="flex items-end">
                <Btn type="submit" disabled={busy} className="w-full">
                  {t("volunteer.mission.confirmPickup")}
                </Btn>
              </div>
            </form>
            <Btn
              variant="danger"
              size="sm"
              disabled={busy}
              onClick={async () => {
                const r = await ask({
                  title: t("volunteer.mission.cancelTitle"),
                  description: t("volunteer.mission.cancelBody"),
                  reasons: CANCEL_REASONS.map((k) => t(`volunteer.reasons.${k}`)),
                  minLength: 3,
                  confirmLabel: t("volunteer.mission.cancelConfirm"),
                  tone: "danger",
                });
                if (r) act("volunteer_cancel", { reason: r }, t("volunteer.mission.cancelled"));
              }}
            >
              {t("volunteer.mission.cancel")}
            </Btn>
          </Card>
        )}
        {show("delivery") && a.state === "PICKUP_CONFIRMED" && (
          <Card className="p-5">
            <h2 className="font-extrabold text-forest">{t("volunteer.mission.startTitle")}</h2>
            <Btn disabled={busy} className="mt-3" onClick={() => act("transit", {}, t("volunteer.mission.onTheWay"))}>
              {t("volunteer.mission.start")}
            </Btn>
          </Card>
        )}
        {show("delivery") && a.state === "IN_TRANSIT" && (
          <Card className="p-5">
            <h2 className="font-extrabold text-forest">{t("volunteer.mission.transitTitle")}</h2>
            <p className="text-[15px]">{t("volunteer.mission.transitBody")}</p>
            <Btn
              disabled={busy}
              className="mt-3"
              onClick={() => act("arrive", {}, t("volunteer.mission.arrivedToast"))}
            >
              {t("volunteer.mission.arrived")}
            </Btn>
          </Card>
        )}
        {show("delivery") && a.state === "HANDOVER_PENDING" && (
          <Card className="space-y-3 p-5">
            <h2 className="font-extrabold text-forest">{t("volunteer.mission.handTitle")}</h2>
            <p className="text-[15px]">{t("volunteer.mission.handBody")}</p>
            <CodeBox allocationId={a.id} kind="delivery" label={t("volunteer.mission.deliveryCode")} />
          </Card>
        )}
        {section !== "all" && a.state !== "VOLUNTEER_ASSIGNED" && section === "pickup" && (
          <Notice>
            {t("volunteer.mission.alreadyPicked")}{" "}
            <Link className="font-bold underline" href="/volunteer/delivery">
              {t("volunteer.mission.goDelivery")}
            </Link>
          </Notice>
        )}
      </div>
    </>
  );
}

export function VolHistory() {
  const t = useT();
  const list = usePagedAllocations("states=COMPLETED,FAILED,CANCELLED");
  const { data: prof } = useProfile();
  const v = prof?.volunteer;
  return (
    <>
      <PageHeader title={t("volunteer.history.title")} sub={t("volunteer.history.sub")} />
      <div className="mb-5 grid grid-cols-3 gap-3">
        <Stat label={t("volunteer.home.completed")} value={v?.completedCount} />
        <Stat label={t("volunteer.home.cancellations")} value={v?.cancelledCount} />
        <Stat label={t("volunteer.home.reliability")} value={v ? `${Math.round(v.reliability * 100)}%` : "—"} />
      </div>
      <Table head={["date", "from", "to", "meals", "state"].map((k) => t(`common.table.${k}`))}>
        {(list.rows || []).map((a) => (
          <tr key={a.id}>
            <Td>{fmtDateTime(a.completedAt || a.updatedAt)}</Td>
            <Td>{a.donation.title}</Td>
            <Td>{a.recipient.name}</Td>
            <Td className="tabular">{a.acceptedMeals ?? a.meals}</Td>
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
    </>
  );
}
