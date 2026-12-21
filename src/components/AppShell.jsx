"use client";
import { T, HeaderLanguage, useT } from "@/components/Language";
import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Bell, LogOut, Menu, X } from "lucide-react";
import { api, useQ, fmtTime } from "@/lib/api";
import { Logo, cn, useReasonSheet } from "./ui";

import {
  LayoutDashboard,
  MapPinned,
  ChartNoAxesCombined,
  PlusCircle,
  ClipboardList,
  History,
  Store,
  Route,
  PackageCheck,
  HeartHandshake,
  Clock3,
  ShieldCheck,
  Users,
  TriangleAlert,
  Settings,
  PlayCircle,
  Navigation,
  MapPin,
  Truck,
  ListChecks,
  RotateCcw,
  PhoneCall,
  Mail,
} from "lucide-react";
const icons = {
  leads: PhoneCall,
  messages: Mail,
  new: PlusCircle,
  active: ClipboardList,
  history: History,
  impact: ChartNoAxesCombined,
  map: MapPinned,
  kitchens: Store,
  review: ListChecks,
  incoming: Truck,
  confirm: PackageCheck,
  demand: HeartHandshake,
  capacity: Clock3,
  nearby: MapPin,
  mission: Route,
  pickup: PackageCheck,
  navigation: Navigation,
  delivery: Truck,
  donations: ClipboardList,
  verification: ShieldCheck,
  safety: ShieldCheck,
  volunteers: Users,
  disputes: TriangleAlert,
  analytics: ChartNoAxesCombined,
  audit: History,
  system: Settings,
  "rescue-demo": PlayCircle,
};
const NAV = {
  donor: [
    ["/donor", "Dashboard"],
    ["/donor/new", "Create donation"],
    ["/donor/active", "Active donations"],
    ["/donor/history", "Donation history"],
    ["/donor/impact", "Impact reports"],
    ["/donor/map", "Map"],
    ["/donor/kitchens", "Kitchens"],
  ],
  ngo: [
    ["/ngo", "Dashboard"],
    ["/ngo/review", "Allocation review"],
    ["/ngo/incoming", "Incoming donations"],
    ["/ngo/confirm", "Delivery confirmation"],
    ["/ngo/demand", "Demand management"],
    ["/ngo/capacity", "Capacity & hours"],
    ["/ngo/history", "History"],
    ["/ngo/map", "Map"],
  ],
  volunteer: [
    ["/volunteer", "Dashboard"],
    ["/volunteer/nearby", "Nearby assignments"],
    ["/volunteer/mission", "Active mission"],
    ["/volunteer/pickup", "Pickup verification"],
    ["/volunteer/navigation", "Navigation"],
    ["/volunteer/delivery", "Delivery verification"],
    ["/volunteer/history", "Contribution history"],
    ["/volunteer/map", "Map"],
  ],
  admin: [
    ["/admin", "Operations centre"],
    ["/admin/map", "Map"],
    ["/admin/donations", "Donations"],
    ["/admin/verification", "Verification queue"],
    ["/admin/leads", "Quick reports"],
    ["/admin/messages", "Messages"],
    ["/admin/safety", "Safety review"],
    ["/admin/volunteers", "Volunteers"],
    ["/admin/disputes", "Disputes"],
    ["/admin/analytics", "Analytics"],
    ["/admin/audit", "Audit logs"],
    ["/admin/system", "System health"],
  ],
};
const STREAM_KEYS = {
  notification: ["/notifications", "/admin/leads"],
  allocation: [
    "/allocations",
    "/donations",
    "/map",
    "/volunteer",
    "/analytics",
    "/admin/queue",
    "/admin/system",
    "/notifications",
    "/profile",
  ],
  donation: ["/donations", "/allocations", "/map", "/analytics", "/admin/queue", "/admin/system", "/notifications"],
};
const ROLE_LABEL = { donor: "Donor", ngo: "NGO / shelter", volunteer: "Volunteer", admin: "Administrator" };
// NGO and volunteer navigation is translated by key; donor and admin still use <T> phrases.
const KEYED = new Set(["ngo", "volunteer"]);
function navLabel(t, role, href, fallback) {
  const slug = href.split("/").pop();
  if (slug === role) return t("nav.dashboard");
  if (slug === "map") return t("nav.map");
  if (!KEYED.has(role)) return fallback;
  const key = `nav.${role}.${slug}`;
  const label = t(key);
  return label === key ? fallback : label; // pages without a key (the guided demo) keep their label
}
const SHORT = { new: "Donate", impact: "Impact" };
function tabLabel(t, role, href, fallback) {
  const slug = href.split("/").pop();
  if (KEYED.has(role) && ["review", "incoming", "nearby", "mission"].includes(slug)) return t(`nav.short.${slug}`);
  return SHORT[slug] || navLabel(t, role, href, fallback);
}

export default function AppShell({ session, children }) {
  const path = usePathname();
  const router = useRouter();
  const qc = useQueryClient();
  // The menu stays open only on the path where it was opened, so navigating closes it.
  const [openOn, setOpenOn] = useState(null);
  const open = openOn === path;
  const setOpen = (v) => setOpenOn(v ? path : null);
  const [busy, setBusy] = useState(false);
  const [sheet, ask] = useReasonSheet();
  const t = useT();
  const roleLabel = (r) => t(`nav.role.${r}`);
  const { data: notes } = useQ("/notifications", { refetch: 60000 });

  useEffect(() => {
    // Push, not poll: refresh only the lists an event can change. Queries still refetch every
    // 60 s as a fallback if the stream drops.
    const es = new EventSource("/api/stream");
    es.addEventListener("change", (e) => {
      let entity;
      try {
        entity = JSON.parse(e.data).entity;
      } catch {
        return;
      }
      const prefixes = STREAM_KEYS[entity] || STREAM_KEYS.allocation;
      qc.invalidateQueries({
        predicate: (q) => typeof q.queryKey[0] === "string" && prefixes.some((p) => q.queryKey[0].startsWith(p)),
      });
    });
    return () => es.close();
  }, [qc]);

  const tabs = NAV[session.role].filter(([h]) =>
    [
      session.role,
      "map",
      ...{
        donor: ["new", "impact"],
        admin: ["donations", "analytics"],
        ngo: ["review", "incoming"],
        volunteer: ["nearby", "mission"],
      }[session.role],
    ].includes(h.split("/").pop()),
  );
  const items = [...NAV[session.role], ...(session.isDemo ? [["/rescue-demo", "The 10 PM Wedding Rescue"]] : [])];
  const switchRole = async (role) => {
    setBusy(true);
    try {
      await api("/demo/enter", { method: "POST", body: { role } });
      qc.clear();
      router.push(`/${role}`);
      router.refresh();
    } finally {
      setBusy(false);
    }
  };
  const logout = async () => {
    await api("/auth/logout", { method: "POST" });
    qc.clear();
    router.push("/");
    router.refresh();
  };

  return (
    <div className="workspace min-h-screen lg:grid lg:grid-cols-[244px_minmax(0,1fr)]">
      <aside
        className={cn(
          "fixed inset-y-0 left-0 w-[244px] overflow-y-auto transition-transform lg:sticky lg:top-0 lg:h-screen lg:translate-x-0",
          open ? "translate-x-0" : "-translate-x-full",
        )}
        aria-label="Sidebar"
      >
        <div className="mb-8 flex items-center justify-between pl-2">
          <Link href="/" aria-label="AnnSetu home">
            <Logo size={34} />
          </Link>
          <button
            className="grid h-11 w-11 place-items-center rounded-xl lg:hidden"
            aria-label={t("common.menuClose")}
            onClick={() => setOpen(false)}
          >
            <X />
          </button>
        </div>
        <p className="mb-2 px-3 text-xs font-extrabold uppercase tracking-wider text-charcoal-70">
          {roleLabel(session.role)}
        </p>
        <nav aria-label="Application">
          <ul className="grid gap-1">
            {items.map(([h, l]) => {
              const Icon = icons[h.split("/").pop()] || LayoutDashboard;
              const active = h === `/${session.role}` ? path === h : path.startsWith(h);
              return (
                <li key={h}>
                  <Link href={h} aria-current={active ? "page" : undefined}>
                    <Icon size={18} aria-hidden="true" />
                    <T>{navLabel(t, session.role, h, l)}</T>
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
        <div className="sidebar-foot mt-8 border-t border-ivory-300 px-2 pt-4 text-sm [overflow-wrap:anywhere]">
          <p className="font-bold">{session.name}</p>
          <p className="text-charcoal-70">{session.isDemo ? t("common.demoSession") : session.email}</p>
          <button onClick={logout} className="mt-3 flex items-center gap-2 font-bold">
            <LogOut size={16} aria-hidden="true" /> {session.isDemo ? t("common.exitDemo") : t("common.signOut")}
          </button>
        </div>
      </aside>
      {open && (
        <div
          className="fixed inset-0 z-[1250] bg-black/40 lg:hidden"
          onClick={() => setOpen(false)}
          aria-hidden="true"
        />
      )}
      <div className="min-w-0">
        {sheet}
        <header className="work-header">
          <button
            className="-ml-2 grid h-11 w-11 place-items-center rounded-xl lg:hidden"
            aria-label={t("common.menuOpen")}
            aria-expanded={open}
            onClick={() => setOpen(true)}
          >
            <Menu />
          </button>
          <Link href="/" className="work-mark lg:hidden" aria-label="AnnSetu home">
            <Logo size={26} text={false} />
          </Link>
          <div className="work-name">
            <strong>{roleLabel(session.role)}</strong>
            <span className="hidden sm:inline">
              /{" "}
              {(() => {
                // Exact match first, then the deepest section the page sits under (/donor/new/<id>).
                const hit =
                  items.find(([url]) => url === path) ||
                  items
                    .filter(([url]) => url.split("/").length > 2 && path.startsWith(`${url}/`))
                    .sort((x, y) => y[0].length - x[0].length)[0];
                return hit ? navLabel(t, session.role, hit[0], hit[1]) : "Workspace";
              })()}
            </span>
          </div>
          {session.isDemo && (
            <div className="demo-controls" role="region" aria-label="Demo controls">
              <span className="demo-badge">Demo</span>
              <label className="flex items-center gap-2 font-semibold">
                <span className="sr-only sm:not-sr-only">View as</span>
                <select
                  value={session.role}
                  disabled={busy}
                  onChange={(e) => switchRole(e.target.value)}
                  aria-label="Switch demo role"
                >
                  {Object.keys(ROLE_LABEL).map((r) => (
                    <option key={r} value={r}>
                      {roleLabel(r)}
                    </option>
                  ))}
                </select>
              </label>
              <button
                onClick={async () => {
                  if (
                    !(await ask({
                      title: "Reset the guided scenario?",
                      description:
                        "The wedding rescue in your copy of the demo starts again from the beginning. You stay signed in.",
                      reasons: [],
                      allowOther: false,
                      confirmLabel: "Reset scenario",
                    }))
                  )
                    return;
                  setBusy(true);
                  try {
                    await api("/demo/reset", { method: "POST" });
                    qc.clear();
                    router.push(`/${session.role}`);
                    router.refresh();
                  } finally {
                    setBusy(false);
                  }
                }}
                className="demo-extra"
                title="Reset the guided scenario"
                aria-label="Reset the guided scenario"
              >
                <RotateCcw size={16} aria-hidden="true" />
                <span className="sr-only">Reset the guided scenario</span>
              </button>
              <Link href="/rescue-demo" className="demo-extra">
                Guided scenario
              </Link>
            </div>
          )}
          <HeaderLanguage />
          <details className="relative">
            <summary
              className="flex min-h-11 min-w-11 cursor-pointer list-none items-center justify-center gap-1.5 rounded-xl px-2 py-1 font-bold text-forest hover:bg-marigold-50"
              aria-label={t("common.notifications", { n: notes?.notifications?.length || 0 })}
            >
              <Bell size={18} aria-hidden="true" />
              {notes?.notifications?.length ? (
                <span className="tabular rounded-full bg-terracotta-700 px-1.5 text-xs text-white" aria-hidden="true">
                  {notes.notifications.length}
                </span>
              ) : null}
            </summary>
            <span className="sr-only" aria-live="polite" aria-atomic="true">
              {notes?.notifications?.length
                ? t("common.notificationsLive", { n: notes.notifications.length })
                : t("common.noNotifications")}
            </span>
            <div className="absolute right-0 z-50 mt-2 max-h-96 w-80 max-w-[90vw] overflow-auto rounded-2xl border border-ivory-300 bg-white p-2 shadow-lg">
              {(notes?.notifications || []).length === 0 ? (
                <p className="p-3 text-sm text-charcoal-70">{t("common.noNotifications")}</p>
              ) : (
                notes.notifications.map((n) => (
                  <p key={n.id} className="border-b border-ivory-300 px-2 py-2 text-[14px] last:border-0">
                    <span className="tabular mr-1 text-xs text-charcoal-70">{fmtTime(n.createdAt)}</span>
                    {n.message}
                  </p>
                ))
              )}
              <p className="px-2 pt-2 text-xs text-charcoal-70">{t("common.notificationsNote")}</p>
            </div>
          </details>
        </header>
        <nav className="bottom-tabs" aria-label="Mobile navigation">
          {tabs.map(([h, l]) => {
            const Icon = icons[h.split("/").pop()] || LayoutDashboard;
            return (
              <Link key={h} href={h} aria-current={path === h ? "page" : undefined}>
                <Icon size={20} />
                <T>{tabLabel(t, session.role, h, l)}</T>
              </Link>
            );
          })}
        </nav>
        <main id="main" className="mx-auto max-w-6xl px-4 py-6 lg:px-8 lg:py-8">
          {children}
        </main>
      </div>
    </div>
  );
}
