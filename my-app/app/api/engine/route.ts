import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

/** The runner counts as stopped when it has not ticked for this long. */
const STALE_MS = 3 * 60 * 1000;

/** Whether the bot runner is ticking. Public: it reveals only a timestamp. */
export async function GET() {
  const beat = await prisma.runnerHeartbeat.findUnique({ where: { id: "runner" } }).catch(() => null);
  const lastTickAt = beat?.lastTickAt ?? null;
  const status = !lastTickAt ? "never" : Date.now() - lastTickAt.getTime() > STALE_MS ? "stale" : "running";
  return NextResponse.json({ status, lastTickAt: lastTickAt?.toISOString() ?? null }, { headers: { "Cache-Control": "no-store" } });
}
