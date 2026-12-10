"use server";
import { revalidatePath } from "next/cache";
import type { FormState } from "@/components/forms";
import { requireUser } from "@/lib/auth";
import { launch } from "@/lib/jobs/launch";
import { operatorRefusal, refused } from "@/lib/rights";
import { PortfolioError } from "@/lib/services/portfolio";
import { confirmRefund, prepareStatement, confirmStatementAmounts, confirmTax, importStatement, removeConfirmation, removeRefund, removeStatement } from "@/lib/services/statements";
import { setBookingCollection, setReconciliationRequired, validateFloors } from "@/lib/services/validations";
import { MAX_STATEMENT_BYTES, STATEMENT_CHANNEL_LABEL, STATEMENT_TOO_LARGE } from "@/lib/statements/labels";
import { parseAmountCents } from "@/lib/statements/input";

const txt = (fd: FormData, k: string) => String(fd.get(k) ?? "");
async function run(fn: () => Promise<string | { ok: string; note?: string } | void>, ok: string): Promise<FormState> {
  let done: string | { ok: string; note?: string } | void;
  try { done = await fn(); } catch (e) {
    if (e instanceof PortfolioError) return { error: e.message };
    // le message d'une requête en échec recopie ses paramètres (lignes de relevé, nom de la personne) : seule sa cause est journalisée
    console.error("[validations]", e instanceof Error ? (e.cause instanceof Error ? e.cause.message : "query" in e ? e.name : e.message) : e);
    return { error: "Erreur technique : rien n'a été modifié." };
  }
  revalidatePath("/", "layout");
  return typeof done === "object" ? done : { ok: done || ok };
}

/** Validation des planchers (grille canal × 2/7/28 nuits) par une personne. Règles et audit : lib/services/validations.ts. */
export async function validateFloorsAction(_: FormState, fd: FormData): Promise<FormState> {
  const u = await requireUser();
  const no = await refused(u, "property.manage", fd.get("propertyId")); if (no) return no;
  return run(() => validateFloors(u, txt(fd, "propertyId"), txt(fd, "fingerprint"), txt(fd, "note")), "Planchers validés.");
}

/** Qui encaisse les voyageurs Booking.com (référence comparée au rapprochement). */
export async function setBookingCollectionAction(_: FormState, fd: FormData): Promise<FormState> {
  const u = await requireUser();
  const no = await refused(u, "property.manage", fd.get("propertyId")); if (no) return no;
  return run(() => setBookingCollection(u, txt(fd, "propertyId"), txt(fd, "bookingCollection")), "Mode d'encaissement enregistré.");
}

/** Marqueur « logement pilote » : réservé à l'exploitant de la plateforme (LLM_ADMIN_EMAILS), tout autre compte est refusé et consigné. Règles et audit : lib/services/validations.ts. */
export async function setPilotAction(_: FormState, fd: FormData): Promise<FormState> {
  const u = await requireUser();
  const id = txt(fd, "propertyId");
  const no = await operatorRefusal(u, "marqueur « logement pilote »", id ? { entity: "Property", id } : undefined); if (no) return { error: no };
  return run(async () => ({ ok: (await setReconciliationRequired(u, id, txt(fd, "pilot"))) ? "Logement classé pilote : rapprochement sur relevés exigé." : "Logement retiré du pilote." }), "Réglage enregistré.");
}

/** Import d'un relevé de plateforme (CSV) : le fichier est lu puis oublié. */
export async function importStatementAction(_: FormState, fd: FormData): Promise<FormState> {
  const u = await requireUser();
  const no = await refused(u, "property.manage", fd.get("propertyId")); if (no) return no;
  const file = fd.get("file");
  if (!(file instanceof File) || file.size === 0) return { error: "Choisissez le fichier CSV du relevé.", field: "file" };
  if (file.size > MAX_STATEMENT_BYTES) return { error: STATEMENT_TOO_LARGE, field: "file" };
  // les refus de fond (relevé non reconnu, annonce à cocher) s'affichent aussitôt sous le formulaire ; l'enregistrement et le rapprochement tournent en arrière-plan (components/Jobs)
  // le fichier est confié à la tâche, qui l'efface en se terminant
  const text = await file.text(), listings = fd.getAll("listing").map(String);
  try { prepareStatement(text, listings); } catch (e) { if (e instanceof PortfolioError) return { error: e.message }; throw e; }
  return launch({ tenantId: u.tenantId, userId: u.id, propertyId: txt(fd, "propertyId"), type: "STATEMENT_IMPORT", input: { text, listings } });
}

export async function removeStatementAction(_: FormState, fd: FormData): Promise<FormState> {
  const u = await requireUser();
  const no = await refused(u, "property.manage", fd.get("propertyId")); if (no) return no;
  return run(() => removeStatement(u, txt(fd, "propertyId"), txt(fd, "channel")), "Relevé retiré.");
}

/** Remboursement au voyageur constaté sur un relevé, confirmé par la personne : déduit du revenu. */
export async function confirmRefundAction(_: FormState, fd: FormData): Promise<FormState> {
  const u = await requireUser();
  const no = await refused(u, "property.manage", fd.get("propertyId")); if (no) return no;
  return run(() => confirmRefund(u, txt(fd, "propertyId"), txt(fd, "channel"), txt(fd, "reference"), Number(txt(fd, "amountCents")), fd.get("checked") === "oui"), "Remboursement enregistré et déduit du revenu.");
}

export async function removeRefundAction(_: FormState, fd: FormData): Promise<FormState> {
  const u = await requireUser();
  const no = await refused(u, "property.manage", fd.get("propertyId")); if (no) return no;
  return run(() => removeRefund(u, txt(fd, "propertyId"), txt(fd, "externalId")), "Remboursement retiré.");
}

/** Différence avec le relevé reconnue comme taxe de séjour : retirée du relevé pour la comparaison seulement. */
export async function confirmTaxAction(_: FormState, fd: FormData): Promise<FormState> {
  const u = await requireUser();
  const no = await refused(u, "property.manage", fd.get("propertyId")); if (no) return no;
  return run(() => confirmTax(u, txt(fd, "propertyId"), txt(fd, "channel"), txt(fd, "reference"), Number(txt(fd, "taxCents")), fd.get("checked") === "oui"), "Taxe de séjour confirmée : la ligne est recalculée.");
}

/** Montants d'une réservation à 0 € repris du relevé, avec la taxe de séjour saisie. */
export async function confirmStatementAmountsAction(_: FormState, fd: FormData): Promise<FormState> {
  const u = await requireUser();
  const no = await refused(u, "property.manage", fd.get("propertyId")); if (no) return no;
  return run(async () => {
    const tax = parseAmountCents(txt(fd, "tax"));
    if (tax === null) throw new PortfolioError("INVALID", "Saisissez la taxe de séjour en euros, avec 2 décimales au plus (0 s'il n'y en a pas).");
    const replacing = txt(fd, "replacedId") ? { externalId: txt(fd, "replacedId"), amountCents: Number(txt(fd, "replacedCents")), sameStay: fd.get("sameStay") === "oui" } : null;
    const { added, replaced } = await confirmStatementAmounts(u, txt(fd, "propertyId"), txt(fd, "channel"), txt(fd, "reference"), tax, Number(txt(fd, "amountCents")), fd.get("checked") === "oui", replacing);
    if (replaced) return "Réservation ajoutée d'après le relevé à la place de la fiche « Direct » : le revenu et les nuits sont à jour.";
    if (added) return "Réservation ajoutée d'après le relevé : le revenu et les nuits sont à jour.";
  }, "Montants repris du relevé : le revenu et les nuits sont à jour.");
}

export async function removeConfirmationAction(_: FormState, fd: FormData): Promise<FormState> {
  const u = await requireUser();
  const no = await refused(u, "property.manage", fd.get("propertyId")); if (no) return no;
  return run(() => removeConfirmation(u, txt(fd, "propertyId"), txt(fd, "confirmationId")), "Confirmation retirée.");
}
