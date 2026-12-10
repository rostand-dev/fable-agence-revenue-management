import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { recordAudit } from "@/lib/audit/log";
import { userActor } from "@/lib/audit/types";
import { missingEconomics } from "@/lib/engine/economics";
import type { EconomicModel, Strategy } from "@/lib/engine/types";
import { evaluateMapping } from "@/lib/mapping";
import { calendarStateOf, evaluateQuality, type QualityReport } from "@/lib/quality";
import { coherenceCheck, type CoherenceReport } from "@/lib/reservations/coherence";
import { setAsideBy, type Confirmation } from "@/lib/statements/confirmations";
import { shadowState, type ReconciliationState } from "@/lib/activation-gates";
import { identityComplete } from "@/lib/onboarding";
import { loadMappingFacts } from "./mapping";
import { takeoversOf } from "./reservations-store";
import { loadGateFacts } from "./validations";
import { PortfolioError, type PortfolioActor } from "./portfolio";

const { properties, reservations } = schema;
type Ex = Pick<typeof db, "select">;

export type QualityView = QualityReport & { name: string; status: string; isDemo: boolean; superhoteLinked: boolean; minDays: number; reconciliationRequired: boolean; reconciliationStatus: ReconciliationState["status"] };

/**
 * Contrôles de cohérence des réservations d'un logement de cet espace (lecture seule). Les fiches que le propriétaire a écartées
 * (confirmation d'après relevé, migration 0040) ne déclenchent aucune alerte ; les annulées non plus.
 */
export async function loadCoherence(ex: Ex, tenantId: string, propertyId: string): Promise<CoherenceReport> {
  // cleaningCents reste lu : `setAsideBy` (stillReplaces) compare le ménage de la fiche à celui enregistré dans la confirmation pour savoir si elle est toujours écartée.
  const rows = await ex.select({
    externalId: reservations.externalId, channel: reservations.channel, status: reservations.status, checkIn: reservations.checkIn, checkOut: reservations.checkOut,
    grossRoomCents: reservations.grossRoomCents, cleaningCents: reservations.cleaningCents, bookedAt: reservations.bookedAt, source: reservations.source, amountsFromStatement: reservations.amountsFromStatement,
  }).from(reservations).where(and(eq(reservations.tenantId, tenantId), eq(reservations.propertyId, propertyId)));
  const confirmations = await takeoversOf(ex as never, tenantId, propertyId);
  return coherenceCheck(rows, setAsideBy(confirmations as Confirmation[], rows));
}

/** Lit ce dont la checklist a besoin pour un logement de cet espace seulement (verrou de ligne si `lock`). */
async function evaluate(ex: Ex, tenantId: string, propertyId: string, lock = false) {
  const { p, facts } = await loadMappingFacts(ex, tenantId, propertyId, lock);
  const strategy = (p.strategy ?? {}) as Strategy;
  const gates = await loadGateFacts(ex as never, tenantId, propertyId, p.economics as EconomicModel, p.reconciliationRequired);
  const shadow = shadowState(p.onboarding?.completedAt); // une seule lecture : la valeur qui décide est celle qui est tracée
  const report = evaluateQuality({
    identityOk: identityComplete(p),
    pricelabsLinked: !!p.pricelabs?.listingId,
    calendar: calendarStateOf(p.pricelabs?.lastSync as never),
    economicsMissing: missingEconomics(p.economics as EconomicModel).length,
    mappingStatus: evaluateMapping(facts).status,
    prices: { basePriceCents: strategy.basePriceCents ?? null, minPriceCents: strategy.minPriceCents ?? null, maxPriceCents: strategy.maxPriceCents ?? null },
    superhoteLinked: !!p.superhote?.rentalId,
    provisionalCount: ((p.economics as EconomicModel)?.provisional ?? []).length,
    shadow,
    floors: gates.floors,
    reconciliation: gates.reconciliation,
    reconciliationRequired: p.reconciliationRequired,
    coherence: await loadCoherence(ex, tenantId, propertyId),
  });
  return { p, report, gates, minDays: shadow.minDays };
}

export async function getQuality(tenantId: string, propertyId: string): Promise<QualityView> {
  const { p, report, minDays, gates } = await evaluate(db, tenantId, propertyId);
  return { ...report, name: p.name, status: p.status, isDemo: p.isDemo, superhoteLinked: !!p.superhote?.rentalId, minDays, reconciliationRequired: p.reconciliationRequired, reconciliationStatus: gates.reconciliation.status };
}

/**
 * Observation → Actif. La checklist est recalculée dans la transaction, sur la ligne verrouillée : on active ce qui est
 * vérifié à cet instant, pas ce qui était affiché. Le détail de la checklist est conservé dans le journal.
 */
export async function activateProperty(u: PortfolioActor, propertyId: string) {
  await db.transaction(async (tx) => {
    const { p, report, gates, minDays } = await evaluate(tx, u.tenantId, propertyId, true);
    if (p.isDemo) throw new PortfolioError("INVALID", "Un logement de démonstration ne s'active pas.");
    if (p.status === "ACTIVE") throw new PortfolioError("INVALID", "Ce logement est déjà actif.");
    if (p.status !== "SHADOW") throw new PortfolioError("INVALID", "Seul un logement en observation peut être activé : lancez d'abord l'observation depuis le parcours de création.");
    if (!report.canActivate) {
      const todo = report.items.filter((i) => report.blockers.includes(i.key)).map((i) => `${i.label} (${i.detail.replace(/\.$/, "")})`);
      throw new PortfolioError("INVALID", `Activation refusée. À corriger : ${todo.join(" ; ")}.`);
    }
    await tx.update(properties).set({ status: "ACTIVE" }).where(and(eq(properties.id, p.id), eq(properties.tenantId, u.tenantId)));
    await recordAudit(tx, { tenantId: u.tenantId, actor: userActor(u.id), type: "property.activated", entity: "Property", entityId: p.id, summary: `${u.name} active ${p.name} : la checklist de qualité est satisfaite.`, payload: { shadowMinDays: minDays, floorsFingerprint: gates.floors.status === "OK" ? gates.fingerprint : null, reconciliationRequired: p.reconciliationRequired, reconciliation: { status: gates.reconciliation.status, sampleSize: gates.reconciliation.sampleSize, maxGapPct: gates.reconciliation.maxGapPct, by: gates.reconciliation.by }, floorsValidatedBy: gates.floors.by, warnings: report.warnings, checks: report.items.map((i) => ({ key: i.key, ok: i.ok, severity: i.severity })) } });
  });
}
