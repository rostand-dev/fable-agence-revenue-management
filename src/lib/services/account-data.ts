/**
 * Export des données du compte (US-123, droits d'accès et de portabilité, RGPD art. 15 et 20).
 * Une archive ZIP : `donnees.json` (tout, structuré), un CSV par rubrique (tableur français : « ; », BOM), `manifeste.json` (rubriques, nombres de lignes, plafonds)
 * et `LISEZ-MOI.txt`. Isolée par propriétaire : toutes les lectures filtrent sur l'espace (et sur l'utilisateur pour ses sessions).
 * Jamais exporté : mot de passe (même haché), jetons de session et de « Rester connecté », clés API (même chiffrées), secrets de webhooks.
 */
import { and, desc, eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { toCsv, type Cell } from "../reports/csv";
import { zip } from "../privacy/zip";
import { listAuditEvents, type AuditRow } from "@/lib/audit/query";

/** Plafond de lignes par rubrique : une archive reste de taille raisonnable ; un dépassement est écrit dans le manifeste et le LISEZ-MOI. */
export const EXPORT_MAX_ROWS = 50_000;

export type ExportUser = { id: string; tenantId: string };
export type ExportSection = { key: string; label: string; columns: string[]; rows: Cell[][]; truncated: boolean; note?: string };
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

async function loadSections(u: ExportUser): Promise<ExportSection[]> {
  const t = u.tenantId, cap = EXPORT_MAX_ROWS + 1;
  const section = (key: string, label: string, columns: string[], all: Cell[][], note?: string): ExportSection => ({ key, label, columns, rows: all.slice(0, EXPORT_MAX_ROWS), truncated: all.length > EXPORT_MAX_ROWS, note });
  const [user] = await db.select().from(schema.users).where(and(eq(schema.users.id, u.id), eq(schema.users.tenantId, t)));
  const [tenant] = await db.select().from(schema.tenants).where(eq(schema.tenants.id, t));
  const sessions = await db.select({ createdAt: schema.sessions.createdAt, expiresAt: schema.sessions.expiresAt }).from(schema.sessions).where(eq(schema.sessions.userId, u.id)).orderBy(desc(schema.sessions.createdAt)).limit(cap);
  const remembered = await db.select({ createdAt: schema.rememberTokens.createdAt, expiresAt: schema.rememberTokens.expiresAt }).from(schema.rememberTokens).where(eq(schema.rememberTokens.userId, u.id)).limit(cap);
  const owners = await db.select().from(schema.owners).where(eq(schema.owners.tenantId, t)).orderBy(schema.owners.name).limit(cap);
  const props = await db.select({ id: schema.properties.id, name: schema.properties.name, city: schema.properties.city, kind: schema.properties.kind, bedrooms: schema.properties.bedrooms, capacity: schema.properties.capacity, status: schema.properties.status, ownerId: schema.properties.ownerId, isDemo: schema.properties.isDemo, createdAt: schema.properties.createdAt }).from(schema.properties).where(eq(schema.properties.tenantId, t)).orderBy(schema.properties.createdAt).limit(cap);
  const lst = await db.select().from(schema.listings).where(eq(schema.listings.tenantId, t)).orderBy(schema.listings.createdAt).limit(cap);
  const resa = await db.select().from(schema.reservations).where(eq(schema.reservations.tenantId, t)).orderBy(desc(schema.reservations.checkIn)).limit(cap);
  const audit: AuditRow[] = []; // lecture par le service du journal (jamais d'accès direct à la table), page par page, plafonnée
  for (let cursor: string | null = null; audit.length < cap;) {
    const page = await listAuditEvents(t, { limit: 200, cursor });
    audit.push(...page.events);
    if (!page.nextCursor) break;
    cursor = page.nextCursor;
  }
  audit.length = Math.min(audit.length, cap);
  const chat = await db.select().from(schema.chatMessages).where(eq(schema.chatMessages.tenantId, t)).orderBy(desc(schema.chatMessages.createdAt)).limit(cap);
  const keys = await db.select({ provider: schema.llmCredentials.provider, keyHint: schema.llmCredentials.keyHint, verifiedAt: schema.llmCredentials.verifiedAt, updatedAt: schema.llmCredentials.updatedAt }).from(schema.llmCredentials).where(eq(schema.llmCredentials.tenantId, t));
  const settings = (tenant?.settings ?? {}) as Record<string, unknown>;
  return [
    section("compte", "Compte", ["identifiant", "nom", "adresse e-mail", "rôle", "créé le", "espace", "nom de l'espace", "espace créé le"],
      user ? [[user.id, user.name, user.email, user.role, iso(user.createdAt), tenant?.id, tenant?.name, iso(tenant?.createdAt)]] : []),
    section("reglages_espace", "Réglages de l'espace", ["réglage", "valeur"], Object.entries(settings).map(([k, v]) => [k, typeof v === "object" ? JSON.stringify(v) : (v as Cell)])),
    section("sessions", "Sessions ouvertes", ["ouverte le", "expire le"], sessions.map((s) => [iso(s.createdAt), iso(s.expiresAt)]), "Les identifiants de session ne sont jamais exportés."),
    section("appareils_reconnus", "Appareils « Rester connecté »", ["enregistré le", "expire le"], remembered.map((s) => [iso(s.createdAt), iso(s.expiresAt)]), "Les jetons ne sont jamais exportés."),
    section("proprietaires", "Propriétaires des biens (coordonnées saisies par vous)", ["identifiant", "nom", "adresse e-mail", "notes", "par défaut", "créé le"], owners.map((o) => [o.id, o.name, o.email, o.notes, o.isDefault, iso(o.createdAt)])),
    section("logements", "Logements", ["identifiant", "nom", "ville", "type", "chambres", "capacité", "statut", "propriétaire", "démonstration", "créé le"], props.map((p) => [p.id, p.name, p.city, p.kind, p.bedrooms, p.capacity, p.status, p.ownerId, p.isDemo, iso(p.createdAt)])),
    section("annonces", "Annonces", ["identifiant", "logement", "canal", "identifiant sur le canal", "adresse", "titre", "statut", "créée le"], lst.map((l) => [l.id, l.propertyId, l.channel, l.externalId, l.url, l.title, l.status, iso(l.createdAt)])),
    section("reservations", "Réservations (dates, nuits, canal et montants ; aucune identité de voyageur n'est conservée)", ["identifiant", "logement", "référence source", "canal", "arrivée", "départ", "nuits", "hébergement (centimes)", "ménage (centimes)", "commission (centimes)", "frais de paiement (centimes)", "statut", "réservée le"],
      resa.map((r) => [r.id, r.propertyId, r.externalId, r.channel, r.checkIn, r.checkOut, r.nights, r.grossRoomCents, r.cleaningCents, r.commissionCents, r.paymentFeeCents, r.status, r.bookedAt])),
    section("journal_audit", "Journal d'audit de l'espace", ["date", "auteur", "type", "objet", "identifiant de l'objet", "résumé", "détail (JSON)"], audit.map((e) => [iso(e.createdAt), e.actor, e.type, e.entity, e.entityId, e.summary, e.payload === null || e.payload === undefined ? null : JSON.stringify(e.payload)]),
      "Le journal est en ajout seul : à la suppression du compte il est conservé sous forme pseudonymisée (voir la politique de conservation)."),
    section("conversations_agents", "Conversations avec les agents (vos messages et leurs réponses)", ["date", "agent", "rôle", "message"], chat.map((c) => [iso(c.createdAt), c.agentId, c.role, c.content])),
    section("cles_ia", "Clés de modèles de langage (fournisseur et empreinte seulement)", ["fournisseur", "empreinte", "vérifiée le", "modifiée le"], keys.map((k) => [k.provider, k.keyHint, iso(k.verifiedAt), iso(k.updatedAt)]), "La clé elle-même n'est jamais exportée."),
  ];
}

const README = (stamp: string, sections: ExportSection[]) => [
  "Export des données de votre compte NuitSignal",
  `Produit le ${stamp}.`,
  "",
  "Contenu :",
  "- donnees.json : toutes les rubriques, structurées ;",
  "- un fichier CSV par rubrique (séparateur « ; », encodage UTF-8, à ouvrir dans un tableur) ;",
  "- manifeste.json : la liste des rubriques et leur nombre de lignes.",
  "",
  "Ce qui n'est jamais exporté : mot de passe (même haché), jetons de session, clés API, secrets de webhooks.",
  "NuitSignal ne conserve aucune identité de voyageur (nom, e-mail, téléphone) : les réservations ne portent que dates, nuits, canal et montants.",
  ...(sections.some((s) => s.truncated) ? ["", `Rubriques tronquées (plafond de ${EXPORT_MAX_ROWS} lignes, les plus récentes d'abord) : ${sections.filter((s) => s.truncated).map((s) => s.label).join(", ")}. Pour la totalité, écrivez-nous.`] : []),
  "",
  "Politique de confidentialité : /confidentialite",
].join("\r\n") + "\r\n";

export type AccountExport = { filename: string; bytes: Buffer; manifest: { generatedAt: string; sections: { key: string; label: string; rows: number; truncated: boolean }[] } };

/** Construit l'archive. Ne consigne rien : l'appelant écrit l'événement d'audit (route `api/compte/export`). */
export async function buildAccountExport(u: ExportUser, now = new Date()): Promise<AccountExport> {
  const sections = await loadSections(u);
  const stamp = now.toISOString();
  const manifest = { generatedAt: stamp, sections: sections.map((s) => ({ key: s.key, label: s.label, rows: s.rows.length, truncated: s.truncated })) };
  const json = Object.fromEntries(sections.map((s) => [s.key, { libelle: s.label, truncated: s.truncated, ...(s.note ? { note: s.note } : {}), lignes: s.rows.map((r) => Object.fromEntries(s.columns.map((c, i) => [c, r[i] ?? null]))) }]));
  const files = [
    { name: "LISEZ-MOI.txt", data: README(stamp, sections), date: now },
    { name: "manifeste.json", data: JSON.stringify(manifest, null, 2), date: now },
    { name: "donnees.json", data: JSON.stringify({ genereLe: stamp, ...json }, null, 2), date: now },
    ...sections.map((s) => ({ name: `csv/${s.key}.csv`, data: toCsv([s.columns, ...s.rows]), date: now })),
  ];
  return { filename: `nuitsignal-donnees-${stamp.slice(0, 10)}.zip`, bytes: zip(files), manifest };
}
