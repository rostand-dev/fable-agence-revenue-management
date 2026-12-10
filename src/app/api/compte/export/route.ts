import { db } from "@/db";
import { recordAudit } from "@/lib/audit/log";
import { userActor } from "@/lib/audit/types";
import { getUser } from "@/lib/auth";
import { DEMO_ACCOUNT_REFUSAL, isProtectedDemoAccount } from "@/lib/privacy/account-guard";
import { verifyPasswordNow } from "@/lib/reauth";
import { buildAccountExport } from "@/lib/services/account-data";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const NO_STORE = { "Cache-Control": "no-store" };

/**
 * Export des données du compte (US-123) : archive ZIP (JSON + un CSV par rubrique). POST, champ `password` : le mot de passe est redemandé à chaque export,
 * même sur une session ouverte par mot de passe. Refusé sur la démo en lecture seule et sur le compte de démonstration. L'export est consigné au journal AVANT d'être
 * remis : pas de téléchargement sans trace. Isolé par propriétaire (l'espace de la session, jamais un identifiant reçu du navigateur).
 */
export async function POST(req: Request) {
  const user = await getUser();
  if (!user) return Response.json({ error: "Session expirée : reconnectez-vous." }, { status: 401, headers: NO_STORE });
  if (isProtectedDemoAccount(user.email)) return Response.json({ error: DEMO_ACCOUNT_REFUSAL }, { status: 403, headers: NO_STORE });
  let password = "";
  try { password = String((await req.formData()).get("password") ?? ""); } catch { return Response.json({ error: "Requête illisible.", field: "password" }, { status: 400, headers: NO_STORE }); }
  const bad = await verifyPasswordNow(user, password, "exporter vos données");
  if (bad) return Response.json(bad, { status: 403, headers: NO_STORE });
  try {
    const out = await buildAccountExport({ id: user.id, tenantId: user.tenantId });
    const rows = out.manifest.sections.reduce((n, s) => n + s.rows, 0);
    await recordAudit(db, { tenantId: user.tenantId, actor: userActor(user.id), type: "account.data_exported", entity: "User", entityId: user.id, summary: `Export des données du compte : ${out.manifest.sections.length} rubriques, ${rows} lignes (archive JSON et CSV).`, payload: { rubriques: out.manifest.sections.map((s) => ({ key: s.key, rows: s.rows, truncated: s.truncated })) } });
    return new Response(new Uint8Array(out.bytes), { headers: { ...NO_STORE, "X-Content-Type-Options": "nosniff", "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="${out.filename}"` } });
  } catch (e) {
    console.error("[compte/export]", e instanceof Error ? e.message : e);
    return Response.json({ error: "Erreur technique : l'export n'a pas pu être produit." }, { status: 500, headers: NO_STORE });
  }
}
