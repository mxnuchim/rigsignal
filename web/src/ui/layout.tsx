import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, ChevronsUpDown, RotateCw } from "lucide-react";
import { type ReactNode, useEffect } from "react";
import { Link } from "react-router";
import { cx } from "@/lib/cx";
import { number } from "@/lib/format";
import { Button, IconButton } from "./controls";
import { Empty } from "./empty";

export { Empty };

export function Page({ title, lead, crumbs, actions, children }: { title: string; lead?: ReactNode; crumbs?: { to: string; label: string }[]; actions?: ReactNode; children: ReactNode }) {
  useEffect(() => {
    document.title = `${title} · RigSignal`;
  }, [title]);
  return (
    <div className="animate-enter mx-auto w-full max-w-[1400px] px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          {crumbs && (
            <nav aria-label="Breadcrumb" className="mb-1.5 text-sm text-mute">
              <ol className="flex gap-1.5">
                {crumbs.map((c) => (
                  <li key={c.to} className="flex gap-1.5">
                    <Link to={c.to} className="text-accent underline-offset-4 hover:underline">
                      {c.label}
                    </Link>
                    <span aria-hidden>/</span>
                  </li>
                ))}
                <li aria-current="page">{title}</li>
              </ol>
            </nav>
          )}
          <h1 className="text-xl sm:text-2xl">{title}</h1>
          {lead && <p className="mt-1 max-w-[70ch] text-mute">{lead}</p>}
        </div>
        {actions}
      </header>
      {children}
    </div>
  );
}

export function Panel({ title, note, actions, children, className, flush }: { title?: ReactNode; note?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; flush?: boolean }) {
  return (
    <section className={cx("rounded-md border border-rule bg-surface", className)}>
      {(title || actions) && (
        <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-4 pt-4 sm:px-5">
          <div>
            <h2 className="text-lg">{title}</h2>
            {note && <p className="text-sm text-mute">{note}</p>}
          </div>
          {actions}
        </header>
      )}
      <div className={flush ? "pt-3" : "p-4 sm:p-5"}>{children}</div>
    </section>
  );
}

/** Lets a wide table scroll inside its panel, also by keyboard. */
export function Wide({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling area must be reachable by keyboard
    <div role="region" aria-label={label} tabIndex={0} className={cx("overflow-x-auto focus-visible:-outline-offset-2", className)}>
      {children}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cx("animate-pulse rounded-sm bg-sunken", className)} />;
}

/** Loading, failed or ready. Old data stays on screen, marked as old, when a refresh fails. */
export function Ready<T>({ query, skeleton, children }: { query: { data: T | undefined; error: Error | null; refetch: () => void }; skeleton: ReactNode; children: (d: T) => ReactNode }) {
  if (query.data === undefined && query.error)
    return (
      <Empty title={query.error.message} action={<Button onPress={() => query.refetch()}><RotateCw aria-hidden className="size-4" />Try again</Button>}>
        Nothing is shown because it could be out of date.
      </Empty>
    );
  if (query.data === undefined)
    return (
      <div role="status">
        <span className="sr-only">Loading</span>
        {skeleton}
      </div>
    );
  return (
    <>
      {query.error && (
        <p role="alert" className="mb-4 rounded-md border border-medium bg-medium-tint px-4 py-3 text-medium">
          <strong className="font-semibold">Not up to date.</strong> {query.error.message}. These are the last values received.
        </p>
      )}
      {children(query.data)}
    </>
  );
}

export function SortHead<K extends string>({ id, sort, dir, onSort, children, className }: { id: K; sort: string; dir: "asc" | "desc"; onSort: (k: K) => void; children: ReactNode; className?: string }) {
  const on = sort === id;
  const Icon = on ? (dir === "asc" ? ArrowUp : ArrowDown) : ChevronsUpDown;
  return (
    <th scope="col" aria-sort={on ? (dir === "asc" ? "ascending" : "descending") : "none"} className={cx("px-3 py-2 font-medium", className)}>
      <button type="button" onClick={() => onSort(id)} className={cx("inline-flex min-h-8 items-center gap-1 rounded-sm hover:text-ink", on && "text-ink")}>
        {children}
        <Icon aria-hidden className="size-3.5" />
      </button>
    </th>
  );
}

export function Pager({ page, size, total, what, onPage }: { page: number; size: number; total: number; what: string; onPage: (p: number) => void }) {
  const last = Math.max(1, Math.ceil(total / size));
  return (
    <div className="flex items-center justify-between gap-4 border-t border-rule px-4 py-2 text-sm text-mute sm:px-5">
      <p role="status" className="figures">
        {total ? `${number((page - 1) * size + 1)} to ${number(Math.min(page * size, total))} of ${number(total)} ${what}` : `0 ${what}`}
      </p>
      {last > 1 && (
        <div className="flex items-center gap-1">
          <IconButton label="Previous page" isDisabled={page <= 1} onPress={() => onPage(page - 1)}>
            <ChevronLeft aria-hidden className="size-5" />
          </IconButton>
          <span className="figures">
            Page {page} of {last}
          </span>
          <IconButton label="Next page" isDisabled={page >= last} onPress={() => onPage(page + 1)}>
            <ChevronRight aria-hidden className="size-5" />
          </IconButton>
        </div>
      )}
    </div>
  );
}
