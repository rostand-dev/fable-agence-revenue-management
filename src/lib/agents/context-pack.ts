/**
 * Contexte de conversation d'un agent : un bloc de faits court, daté et limité à son périmètre et aux droits de l'utilisateur.
 *
 * Sans lui, un agent hors dossier ne connaissait que sa fiche de poste et répondait « aucun logement dans les faits fournis ».
 * La sélection se fait ici, en code : le modèle ne reçoit jamais une donnée hors périmètre. Aucune identité de voyageur n'est lue
 * (agrégats seulement) ; le texte est masqué par `maskPii` à l'envoi, comme partout.
 */
import { and, desc, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/db";
import type { Role } from "../rbac";
import type { AgentId } from "./registry";
import { allowedDomains, DOMAIN_LABEL, type Domain } from "./scope";
import { addDays, todayISO, type ISODate } from "../dates";
import { euro, pct } from "../format";
import { computeKpi, monthPeriod, nightFactsFromResas } from "../metrics/kpi";
import { calendarStateOf } from "../quality";
import { listOpportunities, reservationsOverlapping } from "../queries";

const { properties, promotions, revenueActions } = schema;

/** Taille maximale du bloc de faits, en caractères. Variable : AGENT_CONTEXT_MAX_CHARS (voir .env.example). */
export const DEFAULT_CONTEXT_MAX_CHARS = 6000;
const maxChars = (): number => { const n = Number(process.env.AGENT_CONTEXT_MAX_CHARS); return Number.isFinite(n) && n >= 1000 ? Math.floor(n) : DEFAULT_CONTEXT_MAX_CHARS; };

export type PackSection = { domain: Domain; lines: string[] };

/** Assemble les sections dans l'ordre des domaines, tronque proprement au plafond (une section n'est jamais coupée au milieu d'une ligne). Pur. */
export function renderPack(sections: PackSection[], limit: number): string {
  const out: string[] = [];
  let used = 0;
  const TRUNC = "… (liste tronquée)";
  for (const s of sections) {
    const head = `## ${DOMAIN_LABEL[s.domain]}`;
    const lines: string[] = [];
    let cut = false;
    for (const l of s.lines) {
      // la place de la ligne de troncature et des sauts de ligne est réservée : le plafond n'est jamais dépassé
      if (used + head.length + lines.join("\n").length + l.length + TRUNC.length + 4 > limit) { cut = true; break; }
      lines.push(l);
    }
    if (lines.length === 0 && s.lines.length > 0) { const b = `${head}\n(trop long pour être listé ici)`; out.push(b); used += b.length + 2; continue; }
    if (cut) lines.push(TRUNC);
    const block = [head, ...lines].join("\n");
    out.push(block); used += block.length + 2;
  }
  return out.join("\n\n");
}

const STATUS: Record<string, string> = { ONBOARDING: "en onboarding", SHADOW: "en observation", ACTIVE: "actif" };

/** Faits de l'espace pour un agent et un rôle, section par section (vide si aucun domaine n'est lisible). */
export async function buildAgentSections(tenantId: string, agentId: AgentId, role: Role, only?: Domain[], now: Date = new Date()): Promise<PackSection[]> {
  const domains = allowedDomains(agentId, role).filter((d) => !only || only.includes(d));
  if (domains.length === 0) return [];
  const has = (d: Domain) => domains.includes(d);
  const today = todayISO(now);
  const props = await db.select().from(properties).where(eq(properties.tenantId, tenantId)).orderBy(properties.createdAt);
  const name = new Map(props.map((p) => [p.id, p.name]));
  const sections: PackSection[] = [];

  if (has("portefeuille")) {
    sections.push({ domain: "portefeuille", lines: props.length === 0 ? ["Aucun logement n'est enregistré dans cet espace."] : [
      `${props.length} logement${props.length > 1 ? "s" : ""} enregistré${props.length > 1 ? "s" : ""} :`,
      ...props.map((p) => `- ${p.name} (${p.city}) · ${p.kind}${p.bedrooms ? ` · ${p.bedrooms} chambre${p.bedrooms > 1 ? "s" : ""}` : ""}${p.capacity ? ` · ${p.capacity} voyageurs` : ""} · ${STATUS[p.status] ?? p.status}${p.reconciliationRequired ? " · logement pilote" : ""}${p.isDemo ? " · démonstration" : ""}`),
    ] });
  }

  const needOpps = has("dossiers") || has("controle") || has("marche");
  const open = needOpps ? await listOpportunities(tenantId, ["OPEN"]) : [];
  if (has("dossiers")) {
    sections.push({ domain: "dossiers", lines: open.length === 0 ? ["Aucun dossier ouvert."] : [
      `${open.length} dossier${open.length > 1 ? "s" : ""} ouvert${open.length > 1 ? "s" : ""} (les plus prioritaires d'abord) :`,
      ...open.slice(0, 12).map((o) => `- ${o.code} · ${name.get(o.propertyId) ?? "logement inconnu"} · ${o.title} · séjour du ${o.stayFrom} au ${o.stayTo}${o.veto && has("controle") ? " · veto de l'auditeur" : ""}`),
    ] });
  }
  if (has("controle")) {
    const vetoes = open.filter((o) => o.veto);
    sections.push({ domain: "controle", lines: vetoes.length === 0 ? ["Aucun veto en cours sur les dossiers ouverts."] : vetoes.slice(0, 10).map((o) => `- veto sur ${o.code} (${name.get(o.propertyId) ?? "logement inconnu"}) : ${o.title}`) });
  }
  if (has("marche")) {
    sections.push({ domain: "marche", lines: open.length === 0 ? ["Aucun signal ouvert."] : open.slice(0, 10).map((o) => `- ${name.get(o.propertyId) ?? "logement inconnu"} · ${o.signals?.signalText ?? o.title}`) });
  }
  if (has("donnees")) {
    sections.push({ domain: "donnees", lines: props.length === 0 ? ["Aucun logement à contrôler."] : props.map((p) => {
      const cal = calendarStateOf(p.pricelabs?.lastSync as never);
      return `- ${p.name} : ${p.status === "ACTIVE" ? "activé" : p.status === "SHADOW" ? "en observation (aucune écriture)" : "onboarding à terminer"}${cal.status === "NEVER" ? " · calendrier jamais lu" : ` · calendrier : ${cal.status === "OK" ? "à jour" : cal.status === "STALE" ? "ancien" : "dernière lecture en échec"}${cal.at ? ` (${String(cal.at).slice(0, 10)})` : ""}`}`;
    }) });
  }
  if (has("tarif")) {
    const acts = await db.select().from(revenueActions).where(and(eq(revenueActions.tenantId, tenantId), inArray(revenueActions.status, ["APPROVED", "EXECUTING", "EXECUTED", "VERIFIED", "MEASURING", "FAILED"]))).orderBy(desc(revenueActions.createdAt)).limit(30);
    const l: string[] = props.map((p) => {
      const s = (p.strategy ?? {}) as Record<string, any>;
      const c = (v: unknown) => (typeof v === "number" ? euro(v) : "inconnu");
      return `- ${p.name} : prix de base ${c(s.basePriceCents)} · minimum ${c(s.minPriceCents)} · maximum ${c(s.maxPriceCents)}${s.minStay ? ` · séjour minimum ${s.minStay} nuit(s)` : ""}`;
    });
    l.push(acts.length === 0 ? "Aucune action en cours ou en observation." : `${acts.length >= 30 ? "30 dernières" : acts.length} action(s) approuvée(s), exécutée(s), en observation ou en échec : ` + acts.slice(0, 8).map((a) => `${a.label} (${name.get(a.propertyId) ?? "logement inconnu"}, ${a.status})`).join(" ; "));
    sections.push({ domain: "tarif", lines: l });
  }
  if (has("distribution")) {
    const promos = await db.select().from(promotions).where(and(eq(promotions.tenantId, tenantId), eq(promotions.status, "ACTIVE")));
    sections.push({ domain: "distribution", lines: promos.length === 0 ? ["Aucune promotion active au registre."] : promos.slice(0, 15).map((p) => `- ${p.label} · ${name.get(p.propertyId) ?? "logement inconnu"} · ${p.channel} · −${Math.round(p.discountPct)} %${p.stayFrom ? ` · séjours du ${p.stayFrom} au ${p.stayTo ?? "…"}` : ""}`) });
  }
  if (has("annonce")) sections.push({ domain: "annonce", lines: ["Aucun contenu d'annonce, avis ni statistique d'annonce n'est enregistré : dis-le si on te demande un audit."] });
  if (has("mesure")) {
    // dernier mois civil complet, par logement, d'après les réservations (agrégats : aucun nom de voyageur)
    const first = `${addDays(today.slice(0, 8) + "01", -1).slice(0, 7)}`; // mois précédent
    const period = monthPeriod(first);
    const resas = await reservationsOverlapping(tenantId, period.from as ISODate, period.to as ISODate);
    const l: string[] = [`Mois de référence : ${first}.`];
    for (const p of props) {
      const mine = resas.filter((r) => r.propertyId === p.id);
      if (mine.length === 0) { l.push(`- ${p.name} : aucune réservation lue pour ce mois (donnée inconnue, pas zéro).`); continue; }
      const { sold, blocked } = nightFactsFromResas(mine as any);
      const k = computeKpi(period, sold, blocked);
      l.push(`- ${p.name} : ${k.soldNights} nuits vendues · occupation ${pct(k.occupancy)} · brut chambres ${euro(k.grossRoomCents)} · net ${k.netRoomCents === null ? "inconnu" : euro(k.netRoomCents)}${k.netStatus === "PARTIAL" ? " (partiel)" : ""}`);
    }
    sections.push({ domain: "mesure", lines: l });
  }
  return sections;
}

/** Bloc de faits prêt pour le prompt système, ou `null` si rien n'est lisible. */
export function packText(sections: PackSection[]): string | null { return sections.length ? renderPack(sections, maxChars()) : null; }
