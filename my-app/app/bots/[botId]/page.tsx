"use client";

import TradingViewChart from "@/components/charts/tradingview-chart";
import EngineStatus from "@/components/bots/engine-status";
import { nextDueAt } from "@/lib/runner/schedule";
import { useEffect, useState, use } from "react";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { Check, Copy, ListChecks, SlidersHorizontal, Trash2, Webhook } from "lucide-react";
import ExecutionAuditTrail from "@/components/bots/execution-audit-trail";
import TrackRecordCard from "@/components/bots/track-record-card";
import ActivationControl from "@/components/bots/activation-control";
import BotAvatar from "@/components/bots/bot-avatar";
import { BotStatusBadge, PageShell, StatusBadge } from "@/components/ui/page";
import Skeleton from "@/components/ui/skeleton";

type BotResponse = {
  id: string;
  name: string;
  status: string;
  webhookUrl: string | null;
  strategy: { mode?: "paper" | "live"; source?: "schedule" | "webhook"; asset?: string; timeframe?: string } | null;
  _count?: { trades: number };
};

/** What triggers this bot, and when a scheduled bot next checks its market. */
function scheduleLine(bot: { status: string; strategy: { source?: string; timeframe?: string } | null }): string {
  const s = bot.strategy;
  if (!s) return "No strategy yet — open Guided setup";
  if (bot.status !== "ACTIVE") return "Paused — turn it on to start trading";
  if (s.source === "webhook") return "Running · trades when your TradingView alert arrives";
  const tf = (s.timeframe ?? "15m") as "15m" | "1h" | "4h" | "1d";
  const next = new Date(nextDueAt(tf, Math.floor(Date.now() / 1000)) * 1000);
  return `Running · next check ${next.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}${tf === "1d" ? ` on ${next.toLocaleDateString()}` : ""}`;
}

export default function BotDetailPage({ params }: { params: Promise<{ botId: string }> }) {
  const { botId } = use(params);
  const { status } = useSession();
  const router = useRouter();
  const client = useQueryClient();

  const [patch, setPatch] = useState<Partial<BotResponse>>({});
  const [copied, setCopied] = useState(false);

  const query = useQuery({
    queryKey: ["bot", botId],
    enabled: status === "authenticated",
    retry: false,
    queryFn: async (): Promise<BotResponse> => {
      const res = await fetch(`/api/bots/${botId}`);
      if (res.status === 404) throw Object.assign(new Error("Bot not found"), { notFound: true });
      if (!res.ok) throw new Error("This bot could not be loaded right now.");
      return res.json();
    },
  });
  const bot = query.data ? { ...query.data, ...patch } : null;

  useEffect(() => {
    if (status === "unauthenticated") router.push("/auth/sign-in");
    // Only a missing bot leaves the page; an outage shows an error with retry.
    else if (query.isError && (query.error as { notFound?: boolean }).notFound) router.push("/bots");
  }, [status, query.isError, query.error, router]);

  async function deleteBot() {
    if (!confirm("Delete this bot and its history?")) return;
    const res = await fetch(`/api/bots/${botId}`, { method: "DELETE" });
    if (res.ok) {
      await client.invalidateQueries({ queryKey: ["bots"] });
      router.push("/bots");
    } else {
      window.alert("This bot could not be deleted right now. Try again in a moment.");
    }
  }

  async function regenerate() {
    if (!confirm("Get a new alert URL? The current one stops working immediately, so update your TradingView alert afterwards.")) return;
    const res = await fetch(`/api/bots/${botId}/alert-url`, { method: "POST" });
    const json = await res.json().catch(() => ({}));
    if (res.ok && json.webhookUrl) setPatch((current) => ({ ...current, webhookUrl: json.webhookUrl }));
    else window.alert("A new URL could not be created right now. Your current URL still works.");
  }

  function copy(text: string) {
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  if (!bot && query.isError && !(query.error as { notFound?: boolean }).notFound) {
    return (
      <PageShell>
        <div role="alert" className="c-panel flex flex-wrap items-center justify-between gap-3 p-6 text-sm">
          <span className="text-[var(--c-dim)]">This bot could not be loaded right now. Your bot keeps running; only this page is affected.</span>
          <button type="button" onClick={() => void query.refetch()} className="c-btn-ghost c-btn-sm">Retry</button>
        </div>
      </PageShell>
    );
  }

  if (!bot) {
    return (
      <PageShell>
        <Skeleton className="h-5 w-28" />
        <Skeleton className="mt-6 h-16 w-2/3" />
        <div className="mt-10 grid grid-cols-2 gap-4 lg:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-28" />
          ))}
        </div>
        <Skeleton className="mt-6 h-80" />
      </PageShell>
    );
  }

  const { webhookUrl } = bot;
  const mode = bot.strategy?.mode ?? null;
  const isWebhookSourced = bot.strategy?.source === "webhook";

  return (
    <PageShell>
      <Link href="/bots" className="inline-flex items-center gap-1.5 text-sm text-[var(--c-dim)] hover:text-white">
        ← All bots
      </Link>

      <div className="c-fade-in mt-6 mb-10 flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
        <div className="flex min-w-0 items-center gap-5">
          <BotAvatar id={bot.id} active={bot.status === "ACTIVE"} size="lg" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <BotStatusBadge status={bot.status} />
              {mode && <StatusBadge tone={mode === "live" ? "live" : "practice"}>{mode === "live" ? "Live · real money" : "Practice"}</StatusBadge>}
            </div>
            <h1 className="c-serif mt-3 break-words text-[clamp(2.25rem,5vw,3.75rem)] leading-none text-white">{bot.name}</h1>
            <p className="c-mono mt-2 truncate text-xs text-[var(--c-faint)]">
              {scheduleLine(bot)}
            </p>
            <div className="mt-3"><EngineStatus /></div>
          </div>
        </div>

        <div className="flex flex-wrap items-start gap-2">
          <ActivationControl
            botId={botId}
            status={bot.status}
            compact
            onChanged={(next) => {
              setPatch((current) => ({ ...current, ...next }));
              void client.invalidateQueries({ queryKey: ["bots"] });
            }}
          />
          <Link href={`/bots/${botId}/guided`} className="c-btn-ghost c-btn-sm">
            <ListChecks className="h-4 w-4" /> Guided setup
          </Link>
          <Link href={`/bots/${botId}/edit`} className="c-btn-ghost c-btn-sm">
            <SlidersHorizontal className="h-4 w-4" /> Visual editor
          </Link>
          <button type="button" onClick={deleteBot} aria-label="Delete bot" title="Delete bot" className="c-btn-danger c-btn-sm !px-2.5">
            <Trash2 className="h-4 w-4" />
          </button>
        </div>
      </div>

      {isWebhookSourced && (
        <section className="c-panel mb-6 p-6">
          <div className="flex items-center gap-2">
            <Webhook className="h-4 w-4 text-[var(--c-pink)]" />
            <h2 className="font-semibold">Your TradingView alert URL</h2>
          </div>
          <p className="mt-2 text-sm text-[var(--c-dim)]">
            Paste this into your TradingView alert&rsquo;s webhook field. For an alert on a strategy, set the message to{" "}
            <code className="c-mono rounded-md bg-white/10 px-1.5 py-0.5 text-xs">{'{"action": "{{strategy.order.action}}"}'}</code>;
            for an indicator alert, write <code className="c-mono rounded-md bg-white/10 px-1.5 py-0.5 text-xs">buy</code> or{" "}
            <code className="c-mono rounded-md bg-white/10 px-1.5 py-0.5 text-xs">sell</code>.
            {bot.status !== "ACTIVE" && " Alerts are ignored while the bot is paused."}
          </p>
          <div className="mt-4 flex flex-col gap-2 sm:flex-row">
            <code className="c-mono min-w-0 flex-1 select-all truncate rounded-xl border border-white/10 bg-black/30 px-4 py-3 text-sm text-[var(--c-pink)]">
              {webhookUrl || "Save an alert strategy to get your URL"}
            </code>
            {webhookUrl && (
              <button type="button" onClick={() => copy(webhookUrl)} className="c-btn-ghost">
                {copied ? <Check className="h-4 w-4 text-[var(--c-up)]" /> : <Copy className="h-4 w-4" />}
                {copied ? "Copied" : "Copy"}
              </button>
            )}
            {webhookUrl && (
              <button type="button" onClick={() => void regenerate()} className="c-btn-ghost" title="Stop the current URL working and get a new one">
                New URL
              </button>
            )}
          </div>
        </section>
      )}

      {bot.strategy?.asset && (
        <section className="c-panel mb-6 p-6">
          <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-semibold">{bot.strategy.asset} chart · {bot.strategy.timeframe}</h2>
            <p className="text-xs text-[var(--c-faint)]">Add your own indicators. Polymarket settles these markets on Chainlink&rsquo;s price.</p>
          </div>
          <TradingViewChart asset={bot.strategy.asset} timeframe={bot.strategy.timeframe ?? "15m"} />
        </section>
      )}

      <TrackRecordCard botId={botId} />

      <ExecutionAuditTrail botId={botId} />
    </PageShell>
  );
}
