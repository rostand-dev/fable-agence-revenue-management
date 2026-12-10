import { and, desc, eq } from "drizzle-orm";
import { db, newId, schema } from "@/db";
import { floorFingerprint, floorsState, reconciliationState, withReconciliationRequirement, FLOOR_LOS, type FloorsState, type ReconciliationState } from "@/lib/activation-gates";
import { recordAudit } from "@/lib/audit/log";
import { userActor } from "@/lib/audit/types";
import { seasonalFloorGrid, type SeasonalFloorRow } from "@/lib/engine/seasons";
import type { EconomicModel } from "@/lib/engine/types";
import { isBookingCollection, type BookingCollection } from "@/lib/statements/match";
import { computedState, RECONCILIATION_SOURCE } from "@/lib/statements/compare";
import { PortfolioError, type PortfolioActor } from "./portfolio";
import { loadComparison } from "./statements";

const { properties, activationValidations: av } = schema;
type Ex = Pick<typeof db, "select">;
type Kind = "FLOORS" | "RECONCILIATION";

async function latest(ex: Ex, tenantId: string, propertyId: string, kind: Kind) {
  const [r] = await ex.select().from(av).where(and(eq(av.tenantId, tenantId), eq(av.propertyId, propertyId), eq(av.kind, kind))).orderBy(desc(av.createdAt), desc(av.id)).limit(1);
  return r ? { ...r, createdAt: r.createdAt.toISOString() } : null;
}

/**
 * Ce que la checklist doit savoir des validations d'un logement (dernière de chaque type). Le rapprochement est recalculé sur les relevés
 * importés (US-054) ; une attestation manuelle antérieure à l'import des relevés reste lue tant qu'aucun relevé n'a été importé.
 */
export async function loadGateFacts(ex: Ex, tenantId: string, propertyId: string, economics: EconomicModel, reconciliationRequired: boolean) {
  const fp = floorFingerprint(economics);
  const [f, r] = await Promise.all([latest(ex, tenantId, propertyId, "FLOORS"), latest(ex, tenantId, propertyId, "RECONCILIATION")]);
  const computed = r?.payload.auto ? await loadComparison(ex, tenantId, propertyId).then((c) => computedState(c.statements, c.comparison)) : null;
  return {
    floors: floorsState(f, fp),
    reconciliation: withReconciliationRequirement(computed ?? reconciliationState(r ? { payload: r.payload, validatedByName: r.validatedByName, createdAt: r.createdAt } : null), reconciliationRequired),
    fingerprint: fp,
    reconciliationDetail: computed
      ? (computed.computed!.channels.length ? { source: RECONCILIATION_SOURCE(computed.computed!.channels), note: null } : null)
      : r ? { source: String(r.payload.source ?? ""), note: (r.payload.note as string | null) ?? null } : null,
  };
}

export type ValidationsView = {
  name: string; status: string; isDemo: boolean;
  floors: FloorsState; fingerprint: string | null;
  grid: SeasonalFloorRow[];
  reconciliation: ReconciliationState; reconciliationDetail: { source: string; note: string | null } | null;
  /** Qui encaisse les voyageurs Booking.com ; null = non déclaré. */
  bookingCollection: BookingCollection | null;
  /** Logement pilote (US-054, lot 2) : rapprochement détaillé sur relevés exigé (bloquant pour l'activation) ; sinon simple conseil (lot 3). */
  reconciliationRequired: boolean;
};

export async function getValidations(tenantId: string, propertyId: string): Promise<ValidationsView> {
  const [p] = await db.select().from(properties).where(and(eq(properties.id, propertyId), eq(properties.tenantId, tenantId)));
  if (!p) throw new PortfolioError("NOT_FOUND", "Logement introuvable.");
  const econ = p.economics as EconomicModel;
  const g = await loadGateFacts(db, tenantId, propertyId, econ, p.reconciliationRequired);
  let grid: ValidationsView["grid"] = [];
  if (g.fingerprint) grid = seasonalFloorGrid(econ, [...FLOOR_LOS]);
  return { name: p.name, status: p.status, isDemo: p.isDemo, floors: g.floors, fingerprint: g.fingerprint, grid, reconciliation: g.reconciliation, reconciliationDetail: g.reconciliationDetail, bookingCollection: isBookingCollection(p.bookingCollection) ? p.bookingCollection : null, reconciliationRequired: p.reconciliationRequired };
}

/**
 * Les planchers se valident pendant l'observation d'un vrai logement, jamais sur une démonstration ni pendant la création.
 * Ils se revalident aussi une fois le logement actif : un changement de coûts ou de commissions les périme, et sans cette possibilité
 * rien ne permettrait de les revalider.
 */
function assertFloorsValidatable(p: typeof properties.$inferSelect) {
  if (p.isDemo) throw new PortfolioError("INVALID", "Un logement de démonstration ne se valide pas.");
  if (p.status !== "SHADOW" && p.status !== "ACTIVE") throw new PortfolioError("INVALID", "Les validations se font une fois l'observation lancée.");
}

/**
 * Validation des planchers par une personne. Elle porte sur la grille que la personne a vue (empreinte) : si les coûts ont changé
 * entre-temps, elle est refusée et la personne revoit la nouvelle grille. Elle devient « périmée » dès que la grille change.
 */
export async function validateFloors(u: PortfolioActor, propertyId: string, seenFingerprint: unknown, note: unknown) {
  const n = String(note ?? "").trim();
  if (n.length > 300) throw new PortfolioError("INVALID", "Commentaire : 300 caractères au maximum.");
  await db.transaction(async (tx) => {
    const [p] = await tx.select().from(properties).where(and(eq(properties.id, propertyId), eq(properties.tenantId, u.tenantId))).for("update");
    if (!p) throw new PortfolioError("NOT_FOUND", "Logement introuvable.");
    assertFloorsValidatable(p);
    const econ = p.economics as EconomicModel;
    const fp = floorFingerprint(econ);
    if (!fp) throw new PortfolioError("INVALID", "Les planchers ne peuvent pas être validés : le modèle économique est incomplet.");
    if (typeof seenFingerprint !== "string" || seenFingerprint !== fp) throw new PortfolioError("CONFLICT", "Les planchers ont changé depuis l'affichage : rechargez la page et relisez la grille avant de valider.");
    const grid = seasonalFloorGrid(econ, [...FLOOR_LOS]);
    await tx.insert(av).values({ id: newId("val"), tenantId: u.tenantId, propertyId: p.id, kind: "FLOORS", fingerprint: fp, payload: { grid }, validatedBy: u.id, validatedByName: u.name, note: n || null, createdAt: new Date() }); // horodatage pris sous verrou : « la dernière » est bien la dernière
    await recordAudit(tx, { tenantId: u.tenantId, actor: userActor(u.id), type: "property.floors_validated", entity: "Property", entityId: p.id, summary: `${u.name} ${p.status === "ACTIVE" ? "revalide, sur un logement actif," : "valide"} les planchers de ${p.name} (${grid.length} combinaisons canal × durée).`, payload: { fingerprint: fp, economicsVersion: p.economicsVersion, cells: grid.length, propertyStatus: p.status } });
  });
}

const COLLECTION_LABEL: Record<BookingCollection, string> = { PLATFORM: "Booking.com encaisse et verse au propriétaire", OWNER: "le propriétaire encaisse les voyageurs" };

/**
 * Qui encaisse les voyageurs Booking.com (US-054) : il décide de la référence comparée au rapprochement (`statements/match.ts`).
 * Réglage du logement, modifiable quel que soit son statut (sauf démonstration). Reposer la même valeur ne change rien.
 */
export async function setBookingCollection(u: PortfolioActor, propertyId: string, raw: unknown): Promise<void> {
  if (!isBookingCollection(raw)) throw new PortfolioError("INVALID", "Indiquez qui encaisse les voyageurs Booking.com.");
  await db.transaction(async (tx) => {
    const [p] = await tx.select().from(properties).where(and(eq(properties.id, propertyId), eq(properties.tenantId, u.tenantId))).for("update");
    if (!p) throw new PortfolioError("NOT_FOUND", "Logement introuvable.");
    if (p.isDemo) throw new PortfolioError("INVALID", "Un logement de démonstration ne se modifie pas.");
    if (p.bookingCollection === raw) return;
    await tx.update(properties).set({ bookingCollection: raw }).where(eq(properties.id, p.id));
    await recordAudit(tx, { tenantId: u.tenantId, actor: userActor(u.id), type: "property.booking_collection_set", entity: "Property", entityId: p.id, summary: `${u.name} déclare pour ${p.name} : sur Booking.com, ${COLLECTION_LABEL[raw]}.`, payload: { previous: p.bookingCollection, value: raw } });
  });
}

/**
 * Marqueur « logement pilote » (US-054, lot 2) : le rapprochement détaillé sur relevés est exigé pour ce logement.
 * Le droit (exploitant de la plateforme) est contrôlé par l'appelant (`operatorRefusal`). Réversible, audité avant → après ; reposer la valeur actuelle ne change rien.
 * La migration 0046 le pose une fois pour les logements déjà rapprochés ; ensuite l'exploitant le règle depuis l'écran des validations. Lu par la checklist de qualité : bloquant si pilote, conseil sinon.
 */
export async function setReconciliationRequired(u: PortfolioActor, propertyId: string, raw: unknown): Promise<boolean> {
  if (raw !== "1" && raw !== "0") throw new PortfolioError("INVALID", "Indiquez si le logement est pilote.");
  const next = raw === "1";
  return db.transaction(async (tx) => {
    const [p] = await tx.select().from(properties).where(and(eq(properties.id, propertyId), eq(properties.tenantId, u.tenantId))).for("update");
    if (!p) throw new PortfolioError("NOT_FOUND", "Logement introuvable.");
    if (p.isDemo) throw new PortfolioError("INVALID", "Un logement de démonstration ne se modifie pas.");
    if (p.reconciliationRequired === next) return next;
    await tx.update(properties).set({ reconciliationRequired: next }).where(eq(properties.id, p.id));
    await recordAudit(tx, { tenantId: u.tenantId, actor: userActor(u.id), type: "property.pilot_set", entity: "Property", entityId: p.id, summary: `${u.name} ${next ? "classe" : "retire du pilote"} ${p.name}${next ? " parmi les logements pilotes (rapprochement sur relevés exigé)" : " (rapprochement sur relevés plus exigé par le marqueur)"}.`, payload: { before: p.reconciliationRequired, after: next } });
    return next;
  });
}
