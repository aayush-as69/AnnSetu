"use client";
import { useState, useCallback, useRef } from "react";
import { createIntentStore, isRetryable } from "./intent";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/components/ui";
import { translate } from "@/lib/i18n";
// Toasts fire outside render, so they read the page language set by the Language provider.
const pageLang = () => (typeof document !== "undefined" && document.documentElement.lang === "hi" ? "hi" : "en");

// { path: message } from a VALIDATION error, first message per field; null otherwise.
export function fieldErrorsOf(error) {
  if (!error?.issues?.length) return null;
  const out = {};
  for (const i of error.issues) if (!(i.path in out)) out[i.path] = i.message;
  return out;
}

export async function api(path, { method = "GET", body, idem } = {}) {
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (idem) headers["Idempotency-Key"] = idem;
  const res = await fetch(`/api${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: "same-origin",
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* non-JSON */
  }
  if (!res.ok) {
    const err = new Error(data?.error?.message || `Request failed (${res.status})`);
    err.code = data?.error?.code;
    err.status = res.status;
    err.extra = data?.error;
    err.fieldErrors = fieldErrorsOf(data?.error);
    throw err;
  }
  return data;
}

// Fallback polling only: the realtime stream invalidates queries as changes commit.
// Allocation lists page through the server's cursor: { rows, more, loadMore, loading }.
export function usePagedAllocations(query, { pageSize = 50 } = {}) {
  const path = `/allocations?${query}&limit=${pageSize}`;
  const q = useInfiniteQuery({
    queryKey: [path, "paged"],
    queryFn: ({ pageParam }) => api(pageParam ? `${path}&before=${encodeURIComponent(pageParam)}` : path),
    initialPageParam: null,
    getNextPageParam: (last) => last.nextCursor || undefined,
    refetchInterval: 60000,
  });
  return {
    rows: q.data ? q.data.pages.flatMap((p) => p.allocations) : undefined,
    more: !!q.hasNextPage,
    loadMore: () => q.fetchNextPage(),
    loading: q.isFetchingNextPage,
    error: q.error,
  };
}

export function useQ(path, { enabled = true, refetch = 60000 } = {}) {
  return useQuery({ queryKey: [path], queryFn: () => api(path), enabled, refetchInterval: refetch });
}

// Runs a mutating call with an idempotency key, toast feedback and cache refresh. The key belongs
// to the user's intent, not the HTTP attempt: a network failure is retried once with the same key,
// and pressing the button again after a failure reuses it too. Callers may pass their own `idem`.
export function useAction() {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [fieldErrors, setFieldErrors] = useState({});
  const intents = useRef(null);
  const run = useCallback(
    async (path, body, { method = "POST", success, quiet, idem, invalidate } = {}) => {
      intents.current ??= createIntentStore();
      const key = idem || intents.current.keyFor(method, path, body);
      setBusy(true);
      try {
        let out;
        try {
          out = await api(path, { method, body, idem: key });
        } catch (e) {
          if (e.status) throw e;
          out = await api(path, { method, body, idem: key }); // lost connection: same key, so no double effect
        }
        intents.current.settle(method, path, body);
        setFieldErrors({});
        if (success && !quiet) toast(success, "ok");
        // Callers that know what an action changes pass `invalidate` (query-path prefixes) so only
        // those lists refetch; otherwise every query on screen refreshes, which is always correct.
        if (invalidate?.length)
          await qc.invalidateQueries({
            predicate: (q) => invalidate.some((p) => String(q.queryKey[0] ?? "").startsWith(p)),
          });
        else await qc.invalidateQueries();
        return out;
      } catch (e) {
        if (!isRetryable(e)) intents.current.settle(method, path, body);
        if (e.fieldErrors) {
          setFieldErrors(e.fieldErrors);
          const n = Object.keys(e.fieldErrors).length;
          toast(translate(pageLang(), n === 1 ? "common.fixOne" : "common.fixMany", { n }), "error"); // one summary toast
        } else {
          setFieldErrors({});
          toast(e.message, "error");
        }
        return null;
      } finally {
        setBusy(false);
      }
    },
    [qc],
  );
  return { run, busy, fieldErrors, setFieldErrors };
}

export const fmtTime = (d) =>
  d ? new Date(d).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }) : "—";
export const fmtDateTime = (d) =>
  d ? new Date(d).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—";
export const toLocalInput = (d) => {
  const x = new Date(d);
  x.setMinutes(x.getMinutes() - x.getTimezoneOffset());
  return x.toISOString().slice(0, 16);
};
