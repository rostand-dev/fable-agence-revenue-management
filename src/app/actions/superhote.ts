"use server";
import { revalidatePath } from "next/cache";
import type { FormState } from "@/components/forms";
import { requireUser } from "@/lib/auth";
import { refused } from "@/lib/rights";
import { launch } from "@/lib/jobs/launch";
import { confirmPasswordIfNeeded } from "@/lib/reauth";
import { SyncError } from "@/lib/services/pricelabs-sync";
import { runDailyReview } from "@/lib/services/review";
import { disableWebhook, enableWebhook } from "@/lib/services/superhote-webhook";
import { connectSuperhote, detachRental, disconnectSuperhote, selectRental, syncSuperhote } from "@/lib/services/superhote-sync";

/** `sensitive` : formulaire d'une action qui touche à une clé API ; une session rétablie par « Rester connecté » doit d'abord confirmer le mot de passe. */
async function run(fn: (u: { id: string; tenantId: string }) => Promise<string | void>, fd: FormData, sensitive?: boolean): Promise<FormState> {
  const u = await requireUser();
  const no = await refused(u, "property.manage", fd.get("propertyId")); if (no) return no;
  if (sensitive) { const reauth = await confirmPasswordIfNeeded(u, fd); if (reauth) return reauth; }
  let ok: string | void;
  try { ok = await fn(u); } catch (e) { if (e instanceof SyncError) return { error: e.message }; console.error("[superhote]", e instanceof Error ? e.message : e); return { error: "Erreur technique. Rien n'a été modifié." }; }
  revalidatePath("/", "layout");
  return ok ? { ok } : null;
}
const s = (fd: FormData, k: string) => String(fd.get(k) ?? "");

export async function connectSuperhoteAction(_: FormState, fd: FormData) {
  return run(async (u) => { const r = await connectSuperhote(u.tenantId, s(fd, "propertyId"), s(fd, "apiKey"), "user:" + u.id); return `Jeton vérifié : ${r.rentals} logement${r.rentals > 1 ? "s" : ""} visible${r.rentals > 1 ? "s" : ""}. Confirmez celui de ce logement.`; }, fd, true);
}
export async function selectRentalAction(_: FormState, fd: FormData) {
  return run(async (u) => { await selectRental(u.tenantId, s(fd, "propertyId"), s(fd, "rentalId"), "user:" + u.id); await runDailyReview(u.tenantId, "MANUAL"); return "Logement rattaché et première lecture effectuée."; }, fd);
}
export async function detachRentalAction(_: FormState, fd: FormData) {
  return run(async (u) => { await detachRental(u.tenantId, s(fd, "propertyId"), "user:" + u.id); return "Logement détaché. Choisissez celui de ce logement."; }, fd);
}
export async function syncSuperhoteAction(_: FormState, fd: FormData) {
  // la lecture suivie de la revue tourne en arrière-plan (components/Jobs) : le droit est vérifié ici, avant la mise en file
  const u = await requireUser();
  const no = await refused(u, "property.manage", fd.get("propertyId")); if (no) return no;
  return launch({ tenantId: u.tenantId, userId: u.id, propertyId: s(fd, "propertyId"), type: "SUPERHOTE_SYNC" });
}
export async function disconnectSuperhoteAction(_: FormState, fd: FormData) {
  return run(async (u) => { await disconnectSuperhote(u.tenantId, s(fd, "propertyId"), "user:" + u.id); return "Jeton supprimé."; }, fd, true);
}
export async function enableWebhookAction(_: FormState, fd: FormData) {
  return run(async (u) => { const r = await enableWebhook(u.tenantId, s(fd, "propertyId"), "user:" + u.id); return r.created ? "Webhooks activés : SuperHote enverra désormais les réservations créées, modifiées et annulées." : "Les webhooks de ce compte SuperHote sont déjà actifs."; }, fd, true);
}
export async function disableWebhookAction(_: FormState, fd: FormData) {
  return run(async (u) => { const r = await disableWebhook(u.tenantId, s(fd, "propertyId"), "user:" + u.id); return r.removed ? "Webhooks supprimés. La lecture planifiée de SuperHote continue." : "Aucun webhook n'était actif."; }, fd, true);
}
