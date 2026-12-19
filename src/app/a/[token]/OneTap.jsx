"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { api } from "@/lib/api";
import { useT } from "@/components/Language";
import { Btn, Card, Logo, Notice, Skeleton, useReasonSheet } from "@/components/ui";

const REJECT = ["full", "time", "unsuitable", "staff"];
const ist = (d) =>
  new Date(d).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });

export default function OneTap({ token }) {
  const t = useT();
  const [state, setState] = useState({ loading: true });
  const [busy, setBusy] = useState(false);
  const [sheet, ask] = useReasonSheet();
  useEffect(() => {
    let live = true;
    api(`/a/${encodeURIComponent(token)}`).then(
      (offer) => live && setState({ offer }),
      (err) => live && setState({ error: err }),
    );
    return () => {
      live = false;
    };
  }, [token]);

  const decide = async (action) => {
    let reason;
    if (action === "reject") {
      reason = await ask({
        title: t("ngo.review.sheetTitle"),
        description: t("ngo.review.sheetBody"),
        reasons: REJECT.map((k) => t(`ngo.reasons.${k}`)),
        minLength: 3,
        confirmLabel: t("ngo.review.sheetConfirm"),
        tone: "danger",
      });
      if (!reason) return;
    }
    setBusy(true);
    try {
      await api(`/a/${encodeURIComponent(token)}`, { method: "POST", body: { action, reason } });
      setState((s) => ({ ...s, done: action }));
    } catch (err) {
      setState((s) => ({ ...s, actionError: err }));
    } finally {
      setBusy(false);
    }
  };

  const { offer, error, done, actionError } = state;
  const failure = error || actionError;
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col gap-5 bg-ivory px-4 py-8">
      <Logo />
      {state.loading && (
        <Card className="space-y-3 p-5">
          <Skeleton className="h-6 w-2/3" />
          <Skeleton className="h-16" />
          <Skeleton className="h-12" />
        </Card>
      )}
      {failure && (
        <Notice tone={failure.code === "LINK_INVALID" ? "bad" : "warn"}>
          <b>
            {t(
              failure.code === "LINK_EXPIRED"
                ? "ngo.link.expired"
                : failure.code === "LINK_USED"
                  ? "ngo.link.used"
                  : failure.code === "LINK_INVALID"
                    ? "ngo.link.invalid"
                    : "ngo.link.failed",
            )}
          </b>{" "}
          <Link className="font-bold underline" href="/login">
            {t("ngo.link.openApp")}
          </Link>
        </Notice>
      )}
      {offer && !done && !actionError && (
        <Card className="space-y-4 p-5">
          <p className="text-sm font-bold uppercase tracking-wider text-charcoal-70">
            {t("ngo.link.for", { name: offer.recipient })}
          </p>
          <h1 className="text-2xl font-extrabold text-forest tabular">{t("ngo.link.title", { meals: offer.meals })}</h1>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-[15px]">
            <dt className="text-charcoal-70">{t("common.table.food")}</dt>
            <dd className="font-semibold">
              {offer.title}
              {offer.items ? ` — ${offer.items}` : ""}
            </dd>
            <dt className="text-charcoal-70">{t("common.table.from")}</dt>
            <dd className="font-semibold">
              {offer.donor}, {offer.pickupArea}
            </dd>
            <dt className="text-charcoal-70">{t("common.alloc.useBy")}</dt>
            <dd className="font-semibold tabular">{ist(offer.useByAt)}</dd>
          </dl>
          <p className="rounded-lg bg-marigold-100 px-3 py-2 text-[15px] font-semibold tabular">
            {t("ngo.link.deadline", { time: ist(offer.deadline) })}
          </p>
          <div className="grid gap-3">
            <Btn className="min-h-14 w-full text-lg" disabled={busy} onClick={() => decide("accept")}>
              {t("ngo.review.accept", { meals: offer.meals })}
            </Btn>
            <Btn className="min-h-14 w-full text-lg" variant="danger" disabled={busy} onClick={() => decide("reject")}>
              {t("ngo.review.reject")}
            </Btn>
          </div>
          <p className="hint">{t("ngo.link.note")}</p>
        </Card>
      )}
      {done && (
        <Notice tone="ok">
          <b>{t(done === "accept" ? "ngo.link.accepted" : "ngo.link.rejected")}</b>{" "}
          <Link className="font-bold underline" href="/ngo">
            {t("ngo.link.openApp")}
          </Link>
        </Notice>
      )}
      {sheet}
    </main>
  );
}
