"use client";
import Link from "next/link";
import { Timer } from "lucide-react";
import { fmtTime } from "@/lib/api";
import { useNow } from "@/lib/clock";
import { countdown, plainState, stepLabel } from "@/lib/plain";
import { useLang } from "./Language";
import { translate } from "@/lib/i18n";

// One donation as a ruled ledger slip: timestamps down the left margin, food and state on the
// right, and a countdown to use-by (marigold, terracotta under 30 minutes).
export function Slip({ title, meals, summary, state, preparedAt, useByAt, pickedAt, deliveredAt, href, children }) {
  const now = useNow(15000);
  const lang = useLang();
  const left =
    state && ["COMPLETED", "DELIVERED", "CANCELLED", "REJECTED", "EXPIRED", "FAILED"].includes(state)
      ? null
      : countdown(useByAt, now, lang);
  const steps = [
    ["prepared", preparedAt],
    ["useBy", useByAt],
    ["pickup", pickedAt],
    ["delivered", deliveredAt],
  ];
  const heading = href ? (
    <Link href={href} className="hover:underline">
      {title}
    </Link>
  ) : (
    title
  );
  return (
    <article className="slip" aria-label={`${title}: ${plainState(state, lang)}`}>
      <ol className="slip-margin">
        {steps.map(([k, at]) => (
          <li key={k}>
            <span>{stepLabel(k, lang)}</span>
            {at ? (
              <time dateTime={new Date(at).toISOString()}>{fmtTime(at)}</time>
            ) : (
              <span className="slip-empty" aria-label={translate(lang, "common.notYet")}>
                ———
              </span>
            )}
          </li>
        ))}
      </ol>
      <div className="slip-body space-y-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h3 className="slip-title">{heading}</h3>
          {left && (
            <span className="countdown" data-urgent={left.urgent ? "true" : "false"} role="timer" aria-live="off">
              <Timer size={14} aria-hidden="true" />
              {left.text}
            </span>
          )}
        </div>
        <p className="slip-meta">
          <b className="tabular text-charcoal">{meals}</b> {translate(lang, "common.meals")}
          {summary ? ` · ${summary}` : ""}
        </p>
        <p className="slip-state">{plainState(state, lang)}</p>
        {children && <div className="flex flex-wrap gap-2 pt-1">{children}</div>}
      </div>
    </article>
  );
}

export function SlipList({ items, empty }) {
  if (!items.length) return <p className="smallprint">{empty}</p>;
  return <div className="grid gap-3">{items}</div>;
}
