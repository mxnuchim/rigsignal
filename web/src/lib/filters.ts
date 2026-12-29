import { useCallback } from "react";
import { useSearchParams } from "react-router";

/** Filters live in the address, so a view can be bookmarked, shared and gone back to. */
export function useFilters() {
  const [params, set] = useSearchParams();
  const update = useCallback(
    (changes: Record<string, string | undefined>, replace = true) =>
      set(
        (old) => {
          const next = new URLSearchParams(old);
          for (const [k, v] of Object.entries(changes)) v ? next.set(k, v) : next.delete(k);
          return next;
        },
        { replace, preventScrollReset: true },
      ),
    [set],
  );
  return [params, update] as const;
}
