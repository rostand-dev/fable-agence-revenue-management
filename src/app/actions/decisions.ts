"use server";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { restoredSessionRefusal } from "@/lib/session-policy";
import { isProtectedDemoAccount } from "@/lib/privacy/account-guard";
import { refused } from "@/lib/rights";
import type { Role } from "@/lib/rbac";
import type { FormState } from "@/components/forms";
import * as D from "@/lib/services/decisions";
import { runDailyReview } from "@/lib/services/review";
import { seedDemo } from "@/lib/services/seed";
import { askAgent } from "@/lib/services/chat";
import { launch } from "@/lib/jobs/launch";

/** `done` : message de réussite, ou ce que le formulaire doit savoir, composé à partir du résultat. */
async function run<R>(fn: (actor: { id: string; name: string; tenantId: string; role: Role }) => Promise<R>, done?: string | ((result: R) => FormState), freshFor?: string): Promise<FormState> {
  const u = await requireUser();
  // geste à effet réel : pas dans une session rétablie par « Rester connecté » (audit SEC-005)
  const stale = freshFor ? restoredSessionRefusal({ ...u, isDemo: isProtectedDemoAccount(u.email) }, freshFor) : null; if (stale) return stale;
  let result: R;
  try { result = await fn({ id: u.id, name: u.name, tenantId: u.tenantId, role: u.role }); }
  catch (e) { if (e instanceof D.DecisionError) return { error: e.message, field: e.field }; console.error(e); return { error: "Une erreur technique est survenue. Rien n'a été modifié." }; }
  revalidatePath("/", "layout");
  if (typeof done === "function") return done(result);
  return done ? { ok: done } : null;
}
const s = (fd: FormData, k: string) => String(fd.get(k) ?? "");

export async function approveAction(_: FormState, fd: FormData) { return run((a) => D.approve(a, s(fd, "opportunityId"), Number(s(fd, "candidate")), s(fd, "comment")), "Décision enregistrée."); }
export async function rejectAction(_: FormState, fd: FormData) { return run((a) => D.reject(a, s(fd, "opportunityId"), s(fd, "comment")), (r) => ({ ok: `Proposition rejetée (${r.code}).`, undoable: r.reopenable, proof: r.proof })); }
export async function deferAction(_: FormState, fd: FormData) { return run((a) => D.defer(a, s(fd, "opportunityId"), 3), (r) => ({ ok: `Dossier ${r.code} différé de 3 jours.`, undoable: r.reopenable, proof: r.proof })); }
/** Un refus d'annulation (le dossier ou l'alerte a changé) rafraîchit aussi la page : ce qu'elle montrait est périmé. */
async function refreshOnRefusal(r: FormState): Promise<FormState> { if (r?.error) revalidatePath("/", "layout"); return r; }
export async function reopenAction(_: FormState, fd: FormData) { return refreshOnRefusal(await run((a) => D.reopen(a, s(fd, "opportunityId"), s(fd, "proof") || undefined), "Dossier rouvert.")); }
export async function executeAction(_: FormState, fd: FormData) {
  // US-103 : le bouton « Signaler un écart » arrête l'action au lieu de la confirmer
  if (fd.get("mismatch") === "1") return run((a) => D.reportMismatch(a, s(fd, "actionId"), s(fd, "scope")), "Écart signalé : l'action est arrêtée, rien n'a été appliqué ni inscrit au registre.");
  return run((a) => D.execute(a, s(fd, "actionId"), fd.has("scope") ? { scope: s(fd, "scope"), date: s(fd, "date"), proof: s(fd, "proof"), externalRef: s(fd, "externalRef") } : undefined), "Exécution enregistrée.", "exécuter une action");
}
export async function verifyAction(_: FormState, fd: FormData) { return run((a) => D.verify(a, s(fd, "actionId")), "Vérification enregistrée."); }
export async function rollbackAction(_: FormState, fd: FormData) { return run((a) => D.rollback(a, s(fd, "actionId"), s(fd, "reason")), "Retour arrière enregistré.", "annuler une action"); }
export async function acknowledgeAlertAction(_: FormState, fd: FormData) { return run((a) => D.acknowledge(a, s(fd, "alertId")), () => ({ ok: "Alerte prise en compte.", undoable: true })); }
export async function unacknowledgeAlertAction(_: FormState, fd: FormData) { return refreshOnRefusal(await run((a) => D.unacknowledge(a, s(fd, "alertId")), "Alerte de nouveau à traiter.")); }
export async function interruptStuckAction(_: FormState, fd: FormData) { return run((a) => D.interruptStuck(a, s(fd, "actionId")), "Action marquée comme interrompue."); }
export async function reviewAction(_: FormState, __: FormData) {
  // la revue de tous les logements tourne en arrière-plan (components/Jobs) : le droit est vérifié ici, avant la mise en file
  return run(async (a) => { await D.requireDecide(a); return launch({ tenantId: a.tenantId, userId: a.id, propertyId: null, type: "REVIEW" }); }, (r) => r);
}
export async function resetDemoAction(_: FormState, __: FormData) {
  const no = await refused(await requireUser(), "workspace.manage"); if (no) return no;
  return run((a) => seedDemo(a.tenantId), "Démonstration réinstallée à la date du jour.");
}
export async function chatAction(_: FormState, fd: FormData) {
  const q = s(fd, "question").trim();
  if (q.length < 2) return { error: "Écrivez une question." };
  return run((a) => askAgent(a.tenantId, s(fd, "agentId"), s(fd, "opportunityId") || null, q.slice(0, 600), a.role));
}
