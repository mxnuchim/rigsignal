import { Activity, BellRing, Factory, Gauge, LayoutDashboard, PanelLeftClose, PanelLeftOpen, Settings as Cog, TestTubeDiagonal } from "lucide-react";
import { Suspense, useState } from "react";
import { Link, NavLink, Outlet, ScrollRestoration } from "react-router";
import { RECORDED } from "@/data/client";
import { useOverview } from "@/data/queries";
import { useNow } from "@/lib/clock";
import { cx } from "@/lib/cx";
import { ago, dateTime, plural } from "@/lib/format";
import { needsAck } from "@/lib/words";
import { IconButton } from "@/ui/controls";
import { Skeleton } from "@/ui/layout";
import { Brand } from "./brand";
import { Finder } from "./finder";
import { Settings } from "./settings";

const NAV = [
  { to: "/app", label: "Overview", short: "Overview", icon: LayoutDashboard, end: true },
  { to: "/app/alarms", label: "Alarms", short: "Alarms", icon: BellRing },
  { to: "/app/pumps", label: "Pumps", short: "Pumps", icon: Gauge },
  { to: "/app/stations", label: "Stations", short: "Stations", icon: Factory },
];
const SYSTEM = [
  { to: "/app/data", label: "Data health", short: "Data", icon: Activity },
  { to: "/app/results", label: "How well it works", short: "Results", icon: TestTubeDiagonal },
];

export function Shell() {
  const [narrow, setNarrow] = useState(false);
  const [settings, setSettings] = useState(false);
  const { data, error, dataUpdatedAt } = useOverview();
  const now = useNow(data?.at);
  const waiting = data?.openAlarms.filter(needsAck).length ?? 0;
  // The newest reading, not the newest answer: a page can refresh happily over old data.
  const seen = data?.stations.map((s) => s.lastSeen).filter((x) => x !== null).sort().at(-1);
  const old = !RECORDED && (!!error || (seen !== undefined && now - Date.parse(seen) > 30_000));
  const fresh = RECORDED && data ? `Recorded ${dateTime(data.at)}` : old ? (seen ? `Not up to date. Last reading ${ago(seen, now)}` : "Not up to date") : seen ? `Last reading ${ago(seen, now)}` : dataUpdatedAt ? "Waiting for data" : "";

  const item = (n: (typeof NAV)[number]) => (
    <NavLink
      key={n.to}
      to={n.to}
      end={n.end}
      title={narrow ? n.label : undefined}
      className={({ isActive }) =>
        cx(
          "relative flex min-h-11 items-center gap-3 rounded-md px-3 text-mute transition-colors duration-150 hover:bg-sunken hover:text-ink",
          isActive && "bg-sunken font-medium text-ink before:absolute before:inset-y-2 before:left-0 before:w-[3px] before:rounded-full before:bg-accent",
        )
      }
    >
      <n.icon aria-hidden className="size-5 shrink-0" />
      <span className={narrow ? "sr-only" : "flex-1"}>{n.label}</span>
      {n.to === "/app/alarms" && waiting > 0 && (
        <span className={cx("figures rounded-full bg-high px-2 text-sm font-medium text-surface", narrow && "absolute top-0.5 right-0.5 px-1.5 text-xs")} aria-label={`${waiting} to acknowledge`}>
          {waiting}
        </span>
      )}
    </NavLink>
  );

  return (
    <div className={cx("min-h-dvh lg:grid lg:transition-[grid-template-columns] lg:duration-200 lg:ease-settle", narrow ? "lg:grid-cols-[76px_1fr]" : "lg:grid-cols-[248px_1fr]")}>
      <a href="#main" className="sr-only z-50 rounded-md bg-accent px-4 py-2 text-on-accent focus:not-sr-only focus:fixed focus:top-3 focus:left-3">
        Skip to content
      </a>
      <aside className="sticky top-0 hidden h-dvh flex-col border-r border-rule bg-surface lg:flex">
        <div className="flex h-16 items-center px-5">
          <Link to="/" aria-label="RigSignal introduction">
            <Brand compact={narrow} />
          </Link>
        </div>
        <nav aria-label="Main" className="flex flex-1 flex-col gap-1 px-3 pt-2">
          {NAV.map(item)}
          <p className={cx("mt-5 mb-1 px-3 text-sm text-mute", narrow && "sr-only")}>This system</p>
          {SYSTEM.map(item)}
        </nav>
        <div className="border-t border-rule p-3">
          <IconButton label={narrow ? "Widen the menu" : "Narrow the menu"} onPress={() => setNarrow(!narrow)}>
            {narrow ? <PanelLeftOpen aria-hidden className="size-5" /> : <PanelLeftClose aria-hidden className="size-5" />}
          </IconButton>
        </div>
      </aside>

      <div className="flex min-w-0 flex-col pb-[72px] lg:pb-0">
        <header className="sticky top-0 z-30 flex h-16 items-center gap-2 border-b border-rule bg-surface px-4 sm:gap-4 sm:px-6 lg:px-8">
          <Link to="/" className="lg:hidden" aria-label="RigSignal introduction">
            <Brand compact />
          </Link>
          <Finder />
          <div className="ml-auto flex items-center gap-1 sm:gap-3">
            <p className={cx("figures hidden text-sm whitespace-nowrap lg:block", old ? "font-semibold text-medium" : "text-mute")}>{fresh}</p>
            <span className="rounded-sm border border-rule-strong px-2 py-0.5 text-sm whitespace-nowrap" title="Every reading here comes from a simulator, not from real pumps">
              Simulated<span className="max-sm:sr-only"> data</span>
            </span>
            <Link to="/app/alarms?state=open" aria-label={waiting ? `${plural(waiting, "alarm")} to acknowledge` : "No alarms to acknowledge"} className="relative hidden size-11 items-center justify-center rounded-md text-mute hover:bg-sunken hover:text-ink sm:inline-flex sm:size-10">
              <BellRing aria-hidden className="size-5" />
              {waiting > 0 && <span className="figures absolute top-0 right-0 rounded-full bg-high px-1.5 text-xs font-medium text-surface">{waiting}</span>}
            </Link>
            <IconButton label="Settings" onPress={() => setSettings(true)}>
              <Cog aria-hidden className="size-5" />
            </IconButton>
          </div>
        </header>
        {old && (
          <p role="alert" className="border-b border-medium bg-medium-tint px-4 py-2 text-sm font-semibold text-medium sm:px-6 lg:sr-only">
            {fresh}
          </p>
        )}
        <main id="main" tabIndex={-1} className="flex-1 outline-none">
          <Suspense fallback={<div className="p-8"><Skeleton className="h-10 w-72" /></div>}>
            <Outlet />
          </Suspense>
        </main>
      </div>

      <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-6 border-t border-rule bg-surface pb-[env(safe-area-inset-bottom)] lg:hidden">
        {[...NAV, ...SYSTEM].map((n) => (
          <NavLink key={n.to} to={n.to} end={"end" in n && !!n.end} className={({ isActive }) => cx("relative flex min-h-16 flex-col items-center justify-center gap-0.5 text-xs text-mute", isActive && "font-semibold text-accent")}>
            <n.icon aria-hidden className="size-5" />
            {n.short}
            {n.to === "/app/alarms" && waiting > 0 && <span className="figures absolute top-1.5 left-1/2 ml-1.5 rounded-full bg-high px-1.5 text-xs font-medium text-surface">{waiting}</span>}
          </NavLink>
        ))}
      </nav>
      <Settings open={settings} onClose={() => setSettings(false)} />
      <ScrollRestoration />
    </div>
  );
}
