"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

type Engine = { status: "running" | "stale" | "never"; lastTickAt: string | null };

function ago(iso: string, now: number): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  return s < 60 ? `${s}s ago` : `${Math.round(s / 60)} min ago`;
}

/** Shows whether the bot runner is ticking, so "is my bot live?" has an answer. */
export default function EngineStatus() {
  const engine = useQuery({
    queryKey: ["engine"],
    refetchInterval: 30_000,
    queryFn: async (): Promise<Engine> => {
      const res = await fetch("/api/engine");
      if (!res.ok) throw new Error("engine status unavailable");
      return res.json();
    },
  });
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(t);
  }, []);

  const data = engine.data;
  const running = data?.status === "running";
  const label = engine.isLoading
    ? "Checking bot engine…"
    : !data || engine.isError
      ? "Bot engine status unavailable"
      : running
        ? `Bot engine running · last check ${data.lastTickAt ? ago(data.lastTickAt, now) : ""}`
        : data.status === "never"
          ? "Bot engine has not started yet"
          : `Bot engine paused · last check ${data.lastTickAt ? ago(data.lastTickAt, now) : ""}`;

  return (
    <span
      role="status"
      title="The engine checks every running bot once a minute, on PolyTrade's servers in Dublin. Your bots run even when this page is closed."
      className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1 text-xs text-[var(--c-dim)]"
    >
      <span aria-hidden="true" className={`h-2 w-2 rounded-full ${running ? "bg-emerald-400" : engine.isLoading ? "bg-white/30" : "bg-amber-400"}`} />
      {label}
    </span>
  );
}
