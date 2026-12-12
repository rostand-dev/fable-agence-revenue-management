import { db } from "@/db";
import { apiError, apiWriter, isResponse } from "@/lib/api/v1";
import { recordAudit } from "@/lib/audit/log";
import { userActor } from "@/lib/audit/types";
import { DEMO_ACCOUNT_REFUSAL, isProtectedDemoAccount } from "@/lib/privacy/account-guard";
import { verifyPasswordNow, verifySecondFactorNow } from "@/lib/reauth";
import { buildAccountExport, ExportTooLargeError } from "@/lib/services/account-data";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const NO_STORE = { "Cache-Control": "no-store" };
/** Erreur au format de l'API (`{ error: { code, message } }`), avec le champ fautif à côté pour le formulaire. */
const fail = (status: number, code: string, message: string, field?: string) => Response.json({ error: { code, message }, ...(field ? { field } : {}) }, { status, headers: NO_STORE });

/**
 * Export des données du compte (US-123) : archive ZIP (JSON + un CSV par rubrique), réservé au propriétaire du compte (`account.data` : refus 403 consigné au journal,
 * origine contrôlée, avant toute lecture de la demande). POST, champ `password` : le mot de passe est redemandé à chaque export, même sur une session ouverte par mot de passe.
 * Refusé sur la démo en lecture seule et sur le compte de démonstration. Un export trop volumineux est refusé (413) avec un message clair. L'export est consigné au journal AVANT
 * d'être remis : pas de téléchargement sans trace. Isolé par propriétaire (l'espace de la session, jamais un identifiant reçu du navigateur).
 */
export async function POST(req: Request) {
  const user = await apiWriter(req, "account.data");
  if (isResponse(user)) return user;
  if (isProtectedDemoAccount(user.email)) return fail(403, "FORBIDDEN", DEMO_ACCOUNT_REFUSAL);
  let password = "", mfaCode = "";
  try { const form = await req.formData(); password = String(form.get("password") ?? ""); mfaCode = String(form.get("mfaCode") ?? ""); } catch { return fail(400, "INVALID_BODY", "Requête illisible.", "password"); }
  const bad = await verifyPasswordNow(user, password, "exporter vos données");
  if (bad) return fail(403, "BAD_PASSWORD", bad.error, bad.field);
  // double authentification active et non vérifiée récemment : le code est exigé après le mot de passe
  const badCode = await verifySecondFactorNow(user, mfaCode);
  if (badCode) return fail(403, "BAD_SECOND_FACTOR", badCode.error, badCode.field);
  try {
    const out = await buildAccountExport({ id: user.id, tenantId: user.tenantId });
    const rows = out.manifest.sections.reduce((n, s) => n + s.rows, 0);
    await recordAudit(db, { tenantId: user.tenantId, actor: userActor(user.id), type: "account.data_exported", entity: "User", entityId: user.id, summary: `Export des données du compte : ${out.manifest.sections.length} rubriques, ${rows} lignes (archive JSON et CSV).`, payload: { rubriques: out.manifest.sections.map((s) => ({ key: s.key, rows: s.rows, truncated: s.truncated })) } });
    return new Response(new Uint8Array(out.bytes), { headers: { ...NO_STORE, "X-Content-Type-Options": "nosniff", "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="${out.filename}"` } });
  } catch (e) {
    if (e instanceof ExportTooLargeError) return fail(413, "EXPORT_TOO_LARGE", e.message);
    console.error("[compte/export]", e instanceof Error ? e.message : e);
    return apiError(500, "INTERNAL", "Erreur technique : l'export n'a pas pu être produit.");
  }
}
