"use client";
import { useEffect, useState, useSyncExternalStore } from "react";

// A wall clock that re-renders every `intervalMs`. Reading Date.now() during render is impure,
// so the time lives in state and only changes from the interval callback.
export function useNow(intervalMs = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

// The time the page first hydrated on the client, and null during server rendering, so
// time-dependent output never mismatches between the server HTML and the first client render.
let hydratedAt = null;
const noopSubscribe = () => () => {};
export function useClientNow() {
  return useSyncExternalStore(
    noopSubscribe,
    () => (hydratedAt ??= new Date()),
    () => null,
  );
}
