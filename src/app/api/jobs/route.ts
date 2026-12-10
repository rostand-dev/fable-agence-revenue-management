import { getUser } from "@/lib/auth";
import { jobsFor, markSeen } from "@/lib/services/jobs";
import { withRequestLog } from "@/lib/observability/request-log";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "no-store" };

/** Tâches en arrière-plan de la personne connectée : en cours, et terminées dont la fin n'a pas encore été annoncée. Le propriétaire vient de la session, jamais d'un paramètre. */
export const GET = withRequestLog(async function GET() {
  const user = await getUser();
  if (!user) return Response.json({ error: "Session expirée : reconnectez-vous." }, { status: 401, headers: NO_STORE });
  return Response.json({ jobs: await jobsFor(user.tenantId, user.id) }, { headers: NO_STORE });
}, { quiet: true });

/** `{ ids: [...] }` : la fin de ces tâches a été annoncée ; elle ne le sera plus, sur aucun appareil. */
export const POST = withRequestLog(async function POST(req: Request) {
  const user = await getUser();
  if (!user) return Response.json({ error: "Session expirée : reconnectez-vous." }, { status: 401, headers: NO_STORE });
  let ids: unknown;
  try { ids = ((await req.json()) as { ids?: unknown }).ids; } catch { return Response.json({ error: "Corps JSON attendu." }, { status: 400, headers: NO_STORE }); }
  if (!Array.isArray(ids) || ids.some((i) => typeof i !== "string")) return Response.json({ error: "ids doit être une liste d'identifiants." }, { status: 400, headers: NO_STORE });
  await markSeen(user.tenantId, user.id, ids as string[]);
  return Response.json({ ok: true }, { headers: NO_STORE });
});
