"use client";
import { useEffect, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "./ui";

export default function Providers({ children }) {
  useEffect(() => {
    fetch("/api/availability")
      .then((r) => r.json())
      .then((v) => {
        if (v.demo) document.documentElement.dataset.demo = "on";
      })
      .catch(() => {});
  }, []);
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { queries: { staleTime: 5000, retry: 1, refetchOnWindowFocus: true } } }),
  );
  return (
    <QueryClientProvider client={client}>
      {children}
      <Toaster />
    </QueryClientProvider>
  );
}
