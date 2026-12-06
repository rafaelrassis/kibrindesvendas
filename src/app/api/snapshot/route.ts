import { NextRequest, NextResponse } from "next/server";
import { getSnapshotDaLoja } from "@/lib/data/snapshot";

// Snapshot operacional da loja, lido pelos agentes (repo agenteskibrindes).
// Substitui a raspagem do HTML público: aqui o número é o do banco, não o que
// sobrou no DOM. Só leitura, só agregado, protegido por token próprio —
// separado do CRON_SECRET de propósito, pra vazamento de um não virar o outro.
export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const token = process.env.SNAPSHOT_TOKEN;
  if (!token || req.headers.get("authorization") !== `Bearer ${token}`) {
    return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  }

  const snapshot = await getSnapshotDaLoja();
  return NextResponse.json(snapshot, {
    headers: { "cache-control": "no-store" },
  });
}
