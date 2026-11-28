import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { alertUrl } from "@/lib/runner/hosting";

/** Issues a new alert URL for a bot; the old one stops working at once. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ botId: string }> }) {
  const session = await auth();
  if (!session?.user.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { botId } = await params;
  const owned = await prisma.bot.findFirst({ where: { id: botId, userId: session.user.id }, select: { id: true } });
  if (!owned) return NextResponse.json({ error: "Bot not found" }, { status: 404 });
  const bot = await prisma.bot.update({ where: { id: botId }, data: { hookNonce: crypto.randomBytes(16).toString("hex") }, select: { id: true, hookNonce: true } });
  return NextResponse.json({ webhookUrl: alertUrl(bot, req.nextUrl.origin) }, { headers: { "Cache-Control": "private, no-store" } });
}
