"use client";
import { T, useLang } from "@/components/Language";
import { translate } from "@/lib/i18n";
import { Children, cloneElement, isValidElement, useEffect, useRef, useState } from "react";
import {
  Soup,
  Truck,
  HeartHandshake,
  ClipboardCheck,
  ChartNoAxesCombined,
  ShieldCheck,
  Scale,
  Clock3,
  TriangleAlert,
  Inbox,
} from "lucide-react";
import Link from "next/link";
import { STATE_LABEL } from "@/lib/areas";

export const cn = (...a) => a.filter(Boolean).join(" ");

export function Logo({ size = 28, light = false, text = true }) {
  const ink = light ? "stroke-ivory" : "stroke-forest";
  const word = light ? "text-ivory" : "text-forest";
  return (
    <span className="meal-brand inline-flex items-center gap-2.5" aria-label="AnnSetu">
      <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <circle cx="16" cy="11" r="5.2" className="fill-marigold" />
        <path d="M2.5 26C5 15.5 10 15 16 15s11 .5 13.5 11" className={ink} strokeWidth="2.6" strokeLinecap="round" />
        <path d="M2 26.5h28" className={ink} strokeWidth="2.6" strokeLinecap="round" />
        <path d="M9 26.5v-6M16 26.5v-8M23 26.5v-6" className={ink} strokeWidth="2" strokeLinecap="round" />
      </svg>
      {text && (
        <span className="leading-none">
          <span className={`block text-[19px] font-extrabold tracking-tight ${word}`}>AnnSetu</span>
          <span className={`deva block text-[11px] font-semibold ${word}`}>अन्नसेतु</span>
        </span>
      )}
    </span>
  );
}

export function Btn({ variant = "primary", size, className, as: As = "button", children, ...p }) {
  return (
    <As className={cn("btn", `btn-${variant}`, size === "sm" && "btn-sm", className)} {...p}>
      <T>{children}</T>
    </As>
  );
}

export function LinkBtn({ variant = "primary", size, className, ...p }) {
  return <Link className={cn("btn", `btn-${variant}`, size === "sm" && "btn-sm", className)} {...p} />;
}

// Pills: leaf = done or verified, ink = moving, marigold = needs someone's action now,
// terracotta = a problem, grey = not started or closed.
const PILL = {
  COMPLETED: "bg-leaf-100 text-leaf-700",
  DELIVERED: "bg-leaf-100 text-leaf-700",
  ELIGIBLE: "bg-leaf-100 text-leaf-700",
  VOLUNTEER_ASSIGNED: "bg-forest-100 text-forest",
  PICKUP_CONFIRMED: "bg-forest-100 text-forest",
  IN_TRANSIT: "bg-forest-100 text-forest",
  HANDOVER_PENDING: "bg-marigold-100 text-marigold-700",
  RESERVED: "bg-marigold-100 text-marigold-700",
  PARTIALLY_ALLOCATED: "bg-marigold-100 text-marigold-700",
  MATCHING: "bg-ivory-200 text-charcoal-70",
  SCREENING: "bg-ivory-200 text-charcoal-70",
  ON_HOLD: "bg-marigold-100 text-marigold-700",
  REASSIGNING: "bg-marigold-100 text-marigold-700",
  DISPUTED: "bg-terracotta-100 text-terracotta-700",
  FAILED: "bg-terracotta-100 text-terracotta-700",
  REJECTED: "bg-terracotta-100 text-terracotta-700",
  CANCELLED: "bg-ivory-200 text-charcoal-70",
  EXPIRED: "bg-ivory-200 text-charcoal-70",
  DRAFT: "bg-ivory-200 text-charcoal-70",
  SUBMITTED: "bg-ivory-200 text-charcoal-70",
  verified: "bg-leaf-100 text-leaf-700",
  pending: "bg-marigold-100 text-marigold-700",
  rejected: "bg-terracotta-100 text-terracotta-700",
};
export function Pill({ state, children }) {
  const lang = useLang();
  const key = `common.state.${state}`;
  const label = translate(lang, key);
  return (
    <span
      className={cn(
        "inline-flex items-center whitespace-nowrap rounded-full px-2.5 py-0.5 text-[13px] font-bold",
        PILL[state] || "bg-ivory-200 text-charcoal-70",
      )}
    >
      {children || (label !== key ? label : STATE_LABEL[state] || state)}
    </span>
  );
}

export function Card({ className, children, ...p }) {
  return (
    <div className={cn("card", className)} {...p}>
      {children}
    </div>
  );
}

const TONES = ["neutral", "ok", "warn", "bad"];
// tone is semantic: ok = healthy, warn = needs action now (marigold), bad = a problem (terracotta).
export function Stat({ label, value, sub, tone = "neutral", icon: IconProp, href }) {
  const Icon =
    IconProp ||
    (/rejected|disputes|cancellation/i.test(label)
      ? TriangleAlert
      : /accepted|impact|completion|delivered/i.test(label)
        ? HeartHandshake
        : /allocated|mission|rescues|progress/i.test(label)
          ? Truck
          : /offered|demand/i.test(label)
            ? Soup
            : /review|queue/i.test(label)
              ? ClipboardCheck
              : /time/i.test(label)
                ? Clock3
                : /weight|capacity/i.test(label)
                  ? Scale
                  : /reliability|verification/i.test(label)
                    ? ShieldCheck
                    : ChartNoAxesCombined);
  const tile = (
    <div className="stat-tile card" data-tone={TONES.includes(tone) ? tone : "neutral"}>
      <div className="stat-title">
        <T>{label}</T>
        <Icon size={17} aria-hidden="true" />
      </div>
      <div className="stat-value">{value ?? "—"}</div>
      {sub && <div className="stat-sub">{sub}</div>}
    </div>
  );
  return href ? (
    <Link href={href} className="stat-link">
      {tile}
    </Link>
  ) : (
    tile
  );
}

// Shows its error under the control and links hint + error with aria-describedby/aria-invalid.
export function Field({ label, hint, children, id, error }) {
  const hintId = hint ? `${id}-hint` : null;
  const errId = error ? `${id}-error` : null;
  const describedBy = [errId, hintId].filter(Boolean).join(" ") || undefined;
  const wired = Children.map(children, (c) =>
    isValidElement(c) && c.props.id === id
      ? cloneElement(c, { "aria-describedby": describedBy, "aria-invalid": error ? true : undefined })
      : c,
  );
  return (
    <div>
      <label className="label" htmlFor={id}>
        <T>{label}</T>
      </label>
      {wired}
      {error && (
        <p id={errId} className="field-error">
          {error}
        </p>
      )}
      {hint && (
        <p id={hintId} className="hint">
          {hint}
        </p>
      )}
    </div>
  );
}
export const Input = (p) => <input className="field" {...p} />;
export const Select = ({ children, ...p }) => (
  <select className="field" {...p}>
    {children}
  </select>
);
export const Textarea = (p) => <textarea className="field" rows={3} {...p} />;

export function PageHeader({ title, sub, actions, eyebrow }) {
  return (
    <div className="page-title mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        {eyebrow && <div className="eyebrow mb-1">{eyebrow}</div>}
        <h1 className="text-2xl font-extrabold tracking-tight text-forest sm:text-3xl">
          <T>{title}</T>
        </h1>
        {sub && <p className="mt-1 max-w-2xl text-[15px] text-charcoal-70">{sub}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

// An empty state says what will appear here and, when there is one, offers the next step.
export function Empty({ title, children, action, icon: Icon = Inbox }) {
  return (
    <div className="card border-dashed px-6 py-9 text-center">
      <span className="mx-auto mb-3 grid h-11 w-11 place-items-center rounded-full bg-marigold-100 text-marigold-700">
        <Icon size={20} aria-hidden="true" />
      </span>
      <p className="font-extrabold text-forest">
        <T>{title}</T>
      </p>
      {children && <p className="mx-auto mt-1 max-w-md text-[15px] text-charcoal-70">{children}</p>}
      {action && <div className="mt-4 flex justify-center">{action}</div>}
    </div>
  );
}
// Skeletons stand in for content while it loads (the shimmer stops under prefers-reduced-motion).
export function Skeleton({ className = "", ...p }) {
  return <span aria-hidden="true" className={cn("skeleton block", className)} {...p} />;
}
export function SkeletonList({ rows = 3, label = "Loading" }) {
  return (
    <div role="status" aria-label={label} className="grid gap-3">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="card space-y-2 p-4">
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-3 w-3/4" />
          <Skeleton className="h-3 w-1/3" />
        </div>
      ))}
    </div>
  );
}
export function SkeletonSlip({ rows = 2, label = "Loading" }) {
  return (
    <div role="status" aria-label={label} className="grid gap-3">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="slip">
          <div className="slip-margin space-y-3 p-3">
            {[0, 1, 2, 3].map((k) => (
              <Skeleton key={k} className="h-6" />
            ))}
          </div>
          <div className="space-y-2 p-4">
            <Skeleton className="h-5 w-2/3" />
            <Skeleton className="h-3 w-1/2" />
            <Skeleton className="h-4 w-1/3" />
          </div>
        </div>
      ))}
    </div>
  );
}
export function SkeletonStats({ count = 4, label = "Loading" }) {
  return (
    <div role="status" aria-label={label} className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="stat-tile card space-y-3">
          <Skeleton className="h-3 w-2/3" />
          <Skeleton className="h-7 w-1/2" />
          <Skeleton className="h-3 w-3/4" />
        </div>
      ))}
    </div>
  );
}
// Generic loading state: a skeleton list. `label` names what is loading for screen readers.
export function Loading({ label, kind = "list" }) {
  const lang = useLang();
  label = label || translate(lang, "common.loading");
  return kind === "slip" ? (
    <SkeletonSlip label={label} />
  ) : kind === "stats" ? (
    <SkeletonStats label={label} />
  ) : (
    <SkeletonList label={label} />
  );
}

export function Notice({ tone = "info", children }) {
  const t = {
    info: "bg-ivory-200 border-ivory-300",
    warn: "bg-marigold-50 border-marigold-200",
    bad: "bg-terracotta-100 border-terracotta text-terracotta-700",
  }[tone];
  return (
    <div
      className={cn("rounded-xl border px-4 py-3 text-[15px] leading-relaxed", t)}
      role={tone === "bad" ? "alert" : undefined}
    >
      {children}
    </div>
  );
}

export function Table({ head, children }) {
  return (
    <div className="card overflow-x-auto">
      <table className="w-full min-w-[640px] text-left text-[15px]">
        <thead>
          <tr className="border-b border-ivory-300 bg-ivory-200/60">
            {head.map((h) => (
              <th
                key={h}
                className="px-4 py-3 text-[13px] font-extrabold uppercase tracking-wide text-charcoal-70"
                scope="col"
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-ivory-300">{children}</tbody>
      </table>
    </div>
  );
}
export const Td = ({ children, className }) => <td className={cn("px-4 py-3 align-top", className)}>{children}</td>;

// ---- minimal toast
let pushToast = () => {};
export const toast = (message, tone = "ok") => pushToast({ message, tone, id: Math.random() });
export function Toaster() {
  const [items, setItems] = useState([]);
  useEffect(() => {
    pushToast = (t) => {
      setItems((x) => [...x, t]);
      setTimeout(() => setItems((x) => x.filter((i) => i.id !== t.id)), 5000);
    };
    return () => {
      pushToast = () => {};
    };
  }, []);
  return (
    <div className="fixed bottom-4 right-4 z-[1000] flex max-w-sm flex-col gap-2" aria-live="polite">
      {items.map((t) => (
        <div
          key={t.id}
          role={t.tone === "error" ? "alert" : "status"}
          className={cn(
            "rounded-xl px-4 py-3 text-[15px] font-semibold shadow-lg",
            t.tone === "error" ? "bg-terracotta-700 text-white" : "bg-leaf-700 text-white",
          )}
        >
          {t.message}
        </div>
      ))}
    </div>
  );
}

// ---- ReasonSheet: a bottom sheet for a reason or a confirmation (replaces prompt/confirm).
// Focus is trapped inside; Esc and the backdrop close it; targets are at least 48px.
const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
export function ReasonSheet({
  open,
  title,
  description,
  reasons = [],
  allowOther = true,
  otherLabel,
  minLength = 0,
  confirmLabel,
  cancelLabel,
  tone = "primary",
  onConfirm,
  onClose,
}) {
  const lang = useLang();
  otherLabel = otherLabel || translate(lang, "common.other");
  confirmLabel = confirmLabel || translate(lang, "common.confirm");
  cancelLabel = cancelLabel || translate(lang, "common.cancel");
  const panel = useRef(null);
  const [picked, setPicked] = useState(null);
  const [other, setOther] = useState("");
  const restore = useRef(null);
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });
  useEffect(() => {
    if (!open) return;
    restore.current = document.activeElement;
    const first = panel.current?.querySelector(FOCUSABLE);
    first?.focus();
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeRef.current?.();
        return;
      }
      if (e.key !== "Tab" || !panel.current) return;
      const items = [...panel.current.querySelectorAll(FOCUSABLE)];
      if (!items.length) return;
      const [a, z] = [items[0], items[items.length - 1]];
      if (e.shiftKey && document.activeElement === a) {
        e.preventDefault();
        z.focus();
      } else if (!e.shiftKey && document.activeElement === z) {
        e.preventDefault();
        a.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    const back = restore.current;
    return () => {
      document.removeEventListener("keydown", onKey);
      back?.focus?.();
    };
  }, [open]);
  if (!open) return null;
  const needsReason = reasons.length > 0 || allowOther;
  const value = picked === "__other" ? other.trim() : picked;
  const valid =
    !needsReason || (value != null && String(value).length >= (picked === "__other" ? Math.max(minLength, 1) : 0));
  const titleId = "reason-sheet-title";
  return (
    <div
      className="sheet-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div ref={panel} role="dialog" aria-modal="true" aria-labelledby={titleId} className="bottom-sheet">
        <h2 id={titleId} className="text-lg font-extrabold text-forest">
          <T>{title}</T>
        </h2>
        {description && (
          <p className="mt-1 text-[15px] text-charcoal-70">
            <T>{description}</T>
          </p>
        )}
        {needsReason && (
          <div className="mt-4 grid gap-2" role="group" aria-label="Reasons">
            {reasons.map((r) => {
              const { label, value: v } = typeof r === "string" ? { label: r, value: r } : r;
              return (
                <button
                  key={label}
                  type="button"
                  className="reason"
                  aria-pressed={picked === v}
                  onClick={() => setPicked(v)}
                >
                  <T>{label}</T>
                </button>
              );
            })}
            {allowOther && (
              <button
                type="button"
                className="reason"
                aria-pressed={picked === "__other"}
                onClick={() => setPicked("__other")}
              >
                <T>{otherLabel}</T>
              </button>
            )}
            {allowOther && picked === "__other" && (
              <label className="block">
                <span className="sr-only">
                  <T>{otherLabel}</T>
                </span>
                <textarea
                  className="field"
                  rows={3}
                  autoFocus
                  value={other}
                  onChange={(e) => setOther(e.target.value)}
                  minLength={minLength}
                  maxLength={400}
                />
                {minLength > 0 && <span className="hint">{translate(lang, "common.atLeast", { n: minLength })}</span>}
              </label>
            )}
          </div>
        )}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button type="button" className="btn btn-ghost min-h-12" onClick={onClose}>
            <T>{cancelLabel}</T>
          </button>
          <button
            type="button"
            className={cn("btn min-h-12", tone === "danger" ? "btn-danger" : "btn-primary")}
            disabled={!valid}
            onClick={() => onConfirm?.(needsReason ? value : true)}
          >
            <T>{confirmLabel}</T>
          </button>
        </div>
      </div>
    </div>
  );
}

// Promise-style helper: const [sheet, ask] = useReasonSheet(); const reason = await ask({ title, reasons });
// Resolves with the reason (or true for a confirmation) and null when dismissed.
export function useReasonSheet() {
  const [state, setState] = useState(null);
  const ask = (opts) => new Promise((resolve) => setState({ ...opts, resolve }));
  const close = (value) => {
    state?.resolve(value);
    setState(null);
  };
  const sheet = state ? <ReasonSheet open {...state} onConfirm={(v) => close(v)} onClose={() => close(null)} /> : null;
  return [sheet, ask];
}
