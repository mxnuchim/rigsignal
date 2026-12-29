import { ArrowRight } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import dark from "@/assets/app-dark.png";
import light from "@/assets/app-light.png";
import { RECORDED } from "@/data/client";
import { type Signal, SIGNALS } from "@/data/types";
import { reading, UNITS } from "@/lib/format";
import { cx } from "@/lib/cx";
import { useTheme } from "@/lib/prefs";
import { Brand } from "@/shell/brand";
import { buttonLook } from "@/ui/look";
import { Mark } from "@/ui/status";
import saved from "./intro-cases.json";
import { FACTS } from "./intro-facts";

const OPEN = RECORDED ? "Open the demo" : "Open the live demo";
const wide = "mx-auto w-full max-w-[1200px] px-4 sm:px-8";

const Open = ({ className }: { className?: string }) => (
  <Link to="/app" viewTransition onPointerEnter={() => import("@/shell/shell")} className={cx(buttonLook("primary"), className)}>
    {OPEN}
    <ArrowRight aria-hidden className="size-4" />
  </Link>
);

export default function Intro() {
  const theme = useTheme();
  useEffect(() => {
    document.title = "RigSignal · Pump station monitoring";
  }, []);
  return (
    <div className="min-h-dvh">
      <a href="#main" className="sr-only z-50 rounded-md bg-accent px-4 py-2 text-on-accent focus:not-sr-only focus:fixed focus:top-3 focus:left-3">
        Skip to content
      </a>
      <header className="sticky top-0 z-30 border-b border-rule bg-page">
        <div className={cx(wide, "flex h-16 items-center justify-between gap-4")}>
          <Brand />
          <nav aria-label="Page" className="flex items-center gap-7">
            <a href="#decides" className="hidden text-mute hover:text-ink md:block">How it decides</a>
            <a href="#does" className="hidden text-mute hover:text-ink md:block">What it does</a>
            <a href="#measured" className="hidden text-mute hover:text-ink md:block">Measured results</a>
            <Open className="max-sm:hidden" />
          </nav>
        </div>
      </header>

      <main id="main">
        <section className={cx(wide, "pt-14 pb-12 sm:pt-20")}>
          <div className="animate-enter grid grid-cols-1 items-end gap-x-12 gap-y-6 lg:grid-cols-[1.35fr_1fr]">
            <h1 className="text-[clamp(2.5rem,6vw,4.5rem)] leading-[1.03] tracking-[-0.03em]">Know if it’s the pump or the sensor.</h1>
            <div>
              <p className="text-lg text-mute">
                RigSignal watches the pumps at your oil and gas stations. It spots trouble early, says what is probably wrong, and raises one clear alarm instead of forty.
              </p>
              <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-3">
                <Open />
                <a href="#decides" className="inline-flex min-h-11 items-center font-medium text-accent underline-offset-4 hover:underline">See how it decides</a>
              </div>
            </div>
          </div>
          <figure className="animate-enter mt-12">
            <Link to="/app" viewTransition tabIndex={-1} aria-hidden className="block overflow-hidden rounded-lg border border-rule-strong shadow-float transition-transform duration-250 ease-settle hover:-translate-y-1">
              <img src={theme === "dark" ? dark : light} alt="" width={2880} height={1700} className="block h-auto w-full" />
            </Link>
            <figcaption className="mt-3 text-sm text-mute">The Overview screen, showing 50 simulated pumps at five stations.</figcaption>
          </figure>
        </section>

        <section id="decides" className="scroll-mt-16 border-y border-rule bg-surface py-16 sm:py-20">
          <Reveal className={wide}>
            <h2 className="max-w-[20ch] text-2xl sm:text-[2.5rem] sm:leading-[1.12]">Two alarms. Only one needs a repair crew.</h2>
            <p className="mt-4 max-w-[62ch] text-mute">
              A limit alarm treats both pumps the same. RigSignal compares each pump’s four readings with each other. Real faults disturb several readings. A bad sensor disturbs only its own.
            </p>
            <div className="mt-10 grid grid-cols-1 gap-6 lg:grid-cols-2">
              <Case i={0} title="Send a crew" text="Temperature and vibration climb together. Two separate instruments agree, so the pump itself is failing." />
              <Case i={1} title="Check the gauge first" text="Pressure drifts down on its own while flow, temperature and vibration stay usual. The pump is probably fine." />
            </div>
            <p className="mt-4 text-sm text-mute">Twelve hours from the simulated week in the demo. The tinted strip is each reading’s usual range over seven days.</p>
          </Reveal>
        </section>

        <section id="does" className={cx(wide, "scroll-mt-16 py-16 sm:py-20")}>
          <Reveal>
            <h2 className="max-w-[24ch] text-2xl">Too many alarms hide the one that matters</h2>
            <p className="mt-3 max-w-[62ch] text-mute">When one failure sets off dozens of alarms, operators stop trusting them. RigSignal is built around fewer, clearer ones.</p>
            <dl className="mt-10 grid grid-cols-1 gap-x-10 gap-y-8 md:grid-cols-3">
              {[
                ["Finds slow trouble", "It learns what is normal for each pump, then notices small, steady drifts long before a fixed limit would."],
                ["Groups what belongs together", "When a station loses its connection, 40 sensors go silent. You get one alarm that names the station."],
                ["Explains itself", "Every alarm shows the likely cause, the readings behind it, what to check first, and who acknowledged it."],
              ].map(([t, d]) => (
                <div key={t} className="border-t-2 border-ink pt-4">
                  <dt className="text-lg font-semibold">{t}</dt>
                  <dd className="mt-1.5 text-mute">{d}</dd>
                </div>
              ))}
            </dl>
          </Reveal>
        </section>

        <section id="measured" className="scroll-mt-16 border-t border-rule bg-surface py-16 sm:py-20">
          <Reveal className={wide}>
            <h2 className="text-2xl">Measured, including what it missed</h2>
            <p className="mt-3 max-w-[62ch] text-mute">Simulated faults, injected at known times, on one laptop. Not results from a real site.</p>
            <dl className="mt-10 grid grid-cols-1 gap-px overflow-hidden rounded-md border border-rule bg-rule sm:grid-cols-2 lg:grid-cols-4">
              {FACTS.map((f) => (
                <div key={f.label} className="flex flex-col-reverse justify-end bg-surface p-5">
                  <dt className="text-mute">{f.label}</dt>
                  <dd className="figures text-2xl font-semibold tracking-tight">{f.value}</dd>
                </div>
              ))}
            </dl>
            <Link to="/app/results" viewTransition className="mt-6 inline-flex min-h-11 items-center gap-2 font-medium text-accent underline-offset-4 hover:underline">
              See every target, met and missed <ArrowRight aria-hidden className="size-4" />
            </Link>
          </Reveal>
        </section>

        <section className={cx(wide, "flex flex-col items-start justify-between gap-6 py-16 sm:flex-row sm:items-center")}>
          <div>
            <h2 className="text-2xl">Look around the stations</h2>
            <p className="mt-2 text-mute">No sign-up. {RECORDED ? "A saved week of simulated data, so nothing you do can break anything." : "Live simulated data, with a week of history if you loaded it."}</p>
          </div>
          <Open />
        </section>
      </main>
      <footer className="border-t border-rule">
        <p className={cx(wide, "py-6 text-sm text-mute")}>RigSignal is a demonstration. Every pump, reading and alarm in it is simulated.</p>
      </footer>
    </div>
  );
}

/** Slides in once, when scrolled to. */
function Reveal({ children, className }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || el.getBoundingClientRect().top < innerHeight) return;
    setHidden(true); // only what starts below the screen, so nothing flashes
    const o = new IntersectionObserver(([e]) => {
      if (e?.isIntersecting) {
        setHidden(false);
        o.disconnect();
      }
    }, { rootMargin: "0px 0px -10% 0px" });
    o.observe(el);
    return () => o.disconnect();
  }, []);
  return (
    <div ref={ref} data-hidden={hidden} className={cx("reveal", className)}>
      {children}
    </div>
  );
}

function Case({ i, title, text }: { i: 0 | 1; title: string; text: string }) {
  const c = saved.cases[i]!;
  const priority = i === 0 ? "high" : "low";
  return (
    <article className="rounded-md border border-rule bg-page p-5 sm:p-6">
      <p className="flex items-center gap-2 text-sm text-mute">
        <Mark of={priority} /> Pump {c.station} {c.pump}
      </p>
      <h3 className="mt-1 text-xl">{title}</h3>
      <p className="mt-1.5 text-mute">{text}</p>
      <ul className="mt-6 space-y-3">
        {SIGNALS.map((s) => (
          <Strip key={s} signal={s} color={priority} {...c.signals[s]} />
        ))}
      </ul>
    </article>
  );
}

const W = 300;
const H = 44;
function Strip({ signal, color, points, low, high }: { signal: Signal; color: "high" | "low"; points: (number | null)[]; low: number; high: number }) {
  const known = points.filter((p) => p !== null);
  const last = known.at(-1)!;
  const odd = last < low || last > high;
  const lo = Math.min(low, ...known);
  const hi = Math.max(high, ...known);
  const y = (v: number) => H - 3 - ((v - lo) / (hi - lo)) * (H - 6);
  const d = points.map((p, i) => (p === null ? "" : `${i === 0 || points[i - 1] === null ? "M" : "L"}${((i / (points.length - 1)) * W).toFixed(1)} ${y(p).toFixed(1)}`)).join("");
  const u = UNITS[signal];
  return (
    <li className="grid grid-cols-[92px_1fr] items-center gap-x-4 sm:grid-cols-[92px_1fr_92px]">
      <span className={odd ? "font-semibold" : "text-mute"}>{u.label}</span>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`${u.label} ${odd ? "left" : "stayed in"} its usual range, ending at ${reading(signal, last)} ${u.unit}`} className="wipe h-11 w-full">
        <rect x="0" y={y(high)} width={W} height={y(low) - y(high)} fill="var(--band)" />
        <path d={d} fill="none" stroke={odd ? `var(--${color})` : "var(--rule-strong)"} strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
      </svg>
      <span className={cx("figures hidden text-right text-sm sm:block", odd ? "font-semibold" : "text-mute")}>
        {reading(signal, last)} {u.unit}
      </span>
    </li>
  );
}
