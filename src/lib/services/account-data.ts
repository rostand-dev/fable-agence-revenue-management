/**
 * Export des données du compte (US-123, droits d'accès et de portabilité, RGPD art. 15 et 20).
 * Une archive ZIP : `donnees.json` (tout, structuré, non indenté), un CSV par rubrique (tableur français : « ; », BOM), `manifeste.json` (rubriques, nombres de lignes, plafonds)
 * et `LISEZ-MOI.txt` (qui liste aussi, honnêtement, ce que l'archive ne contient pas et pourquoi).
 * Plafonds : lignes par rubrique, OCTETS par rubrique (rubrique tronquée et signalée) et pour l'archive (refus net, `ExportTooLargeError`, jamais une archive partielle sans le dire). Isolée par propriétaire : toutes les lectures filtrent sur l'espace (et sur l'utilisateur pour ses sessions).
 * Jamais exporté : mot de passe (même haché), jetons de session et de « Rester connecté », clés API (même chiffrées), secrets de webhooks.
 */
import { and, desc, eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { toCsv, type Cell } from "../reports/csv";
import { zip } from "../privacy/zip";
import { listAuditEvents, type AuditRow } from "@/lib/audit/query";

/** Plafond de lignes par rubrique : une archive reste de taille raisonnable ; un dépassement est écrit dans le manifeste et le LISEZ-MOI. */
export const EXPORT_MAX_ROWS = 50_000;

/** Plafond d'octets (JSON de ses lignes) par rubrique : au-delà, les lignes les plus anciennes sont écartées et la rubrique est marquée « tronquée ». */
export const EXPORT_MAX_SECTION_BYTES = 10 * 1024 * 1024;
/** Plafond de l'archive ZIP produite et du contenu non compressé (mémoire du serveur) : au-delà, l'export est REFUSÉ avec un message clair. */
export const EXPORT_MAX_ARCHIVE_BYTES = 50 * 1024 * 1024;
export const EXPORT_MAX_RAW_BYTES = 120 * 1024 * 1024;
const mb = (n: number) => `${Math.round(n / 1024 / 1024)} Mo`;
export class ExportTooLargeError extends Error {
  constructor(what: string, limit: number) { super(`Votre export est trop volumineux (${what}, plafond ${mb(limit)}). Écrivez-nous : nous vous remettrons vos données par un autre moyen.`); this.name = "ExportTooLargeError"; }
}

export type ExportUser = { id: string; tenantId: string };
export type ExportSection = { key: string; label: string; columns: string[]; rows: Cell[][]; truncated: boolean; note?: string };
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export type ExportLimits = { sectionBytes?: number; archiveBytes?: number; rawBytes?: number };

async function loadSections(u: ExportUser, sectionBytes: number): Promise<ExportSection[]> {
  const t = u.tenantId, cap = EXPORT_MAX_ROWS + 1;
  const section = (key: string, label: string, columns: string[], all: Cell[][], note?: string): ExportSection => {
    let rows = all.slice(0, EXPORT_MAX_ROWS), truncated = all.length > EXPORT_MAX_ROWS, bytes = 0, keep = 0;
    for (const r of rows) { bytes += JSON.stringify(r).length + 1; if (bytes > sectionBytes) break; keep++; }
    if (keep < rows.length) { rows = rows.slice(0, keep); truncated = true; }
    return { key, label, columns, rows, truncated, note };
  };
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
  const imports = await db.select({ id: schema.statementImports.id, propertyId: schema.statementImports.propertyId, channel: schema.statementImports.channel, lines: schema.statementImports.lines, importedByName: schema.statementImports.importedByName, importedAt: schema.statementImports.importedAt }).from(schema.statementImports).where(eq(schema.statementImports.tenantId, t)).orderBy(desc(schema.statementImports.importedAt)).limit(cap);
  const refunds = await db.select().from(schema.guestRefunds).where(eq(schema.guestRefunds.tenantId, t)).orderBy(desc(schema.guestRefunds.createdAt)).limit(cap);
  const confirmations = await db.select().from(schema.statementConfirmations).where(eq(schema.statementConfirmations.tenantId, t)).orderBy(desc(schema.statementConfirmations.createdAt)).limit(cap);
  const validations = await db.select({ id: schema.activationValidations.id, propertyId: schema.activationValidations.propertyId, kind: schema.activationValidations.kind, validatedByName: schema.activationValidations.validatedByName, note: schema.activationValidations.note, createdAt: schema.activationValidations.createdAt }).from(schema.activationValidations).where(eq(schema.activationValidations.tenantId, t)).orderBy(desc(schema.activationValidations.createdAt)).limit(cap);
  const jobs = await db.select({ id: schema.backgroundJobs.id, propertyId: schema.backgroundJobs.propertyId, type: schema.backgroundJobs.type, label: schema.backgroundJobs.label, status: schema.backgroundJobs.status, message: schema.backgroundJobs.message, createdAt: schema.backgroundJobs.createdAt, finishedAt: schema.backgroundJobs.finishedAt }).from(schema.backgroundJobs).where(and(eq(schema.backgroundJobs.tenantId, t), eq(schema.backgroundJobs.userId, u.id))).orderBy(desc(schema.backgroundJobs.createdAt)).limit(cap);
  const approved = await db.select({ id: schema.revenueActions.id, propertyId: schema.revenueActions.propertyId, type: schema.revenueActions.type, label: schema.revenueActions.label, status: schema.revenueActions.status, approvalComment: schema.revenueActions.approvalComment, approvedAt: schema.revenueActions.approvedAt, executedAt: schema.revenueActions.executedAt }).from(schema.revenueActions).where(and(eq(schema.revenueActions.tenantId, t), eq(schema.revenueActions.approvedById, u.id))).orderBy(desc(schema.revenueActions.approvedAt)).limit(cap);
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
    section("reservations", "Réservations (dates, nuits, canal et montants ; aucune identité de voyageur n'est collectée volontairement)", ["identifiant", "logement", "référence source", "canal", "arrivée", "départ", "nuits", "hébergement (centimes)", "ménage (centimes)", "commission (centimes)", "frais de paiement (centimes)", "statut", "réservée le"],
      resa.map((r) => [r.id, r.propertyId, r.externalId, r.channel, r.checkIn, r.checkOut, r.nights, r.grossRoomCents, r.cleaningCents, r.commissionCents, r.paymentFeeCents, r.status, r.bookedAt])),
    section("releves_importes", "Relevés de plateformes importés par vous (en-têtes ; le détail des lignes n'est pas repris)", ["identifiant", "logement", "canal", "lignes", "importé par", "importé le"], imports.map((i) => [i.id, i.propertyId, i.channel, i.lines.length, i.importedByName, iso(i.importedAt)]),
      "Les lignes d'un relevé (références de réservation, montants) sont des données de gestion de l'activité, sans identité de voyageur ; elles ne sont pas reprises ici."),
    section("remboursements_voyageurs", "Remboursements de voyageurs que vous avez confirmés (sans identité du voyageur)", ["identifiant", "logement", "réservation", "canal", "référence du relevé", "montant (centimes)", "confirmé par", "confirmé le"], refunds.map((r) => [r.id, r.propertyId, r.externalId, r.channel, r.reference, r.amountCents, r.confirmedByName, iso(r.createdAt)])),
    section("confirmations_releves", "Montants confirmés d'après un relevé", ["identifiant", "logement", "réservation", "canal", "type", "arrivée", "départ", "taxe de séjour (centimes)", "confirmé par", "confirmé le"], confirmations.map((c) => [c.id, c.propertyId, c.externalId, c.channel, c.kind, c.checkIn, c.checkOut, c.taxCents, c.confirmedByName, iso(c.createdAt)])),
    section("validations_activation", "Validations pour l'activation d'un logement (planchers, rapprochement)", ["identifiant", "logement", "type", "validé par", "note", "validé le"], validations.map((v) => [v.id, v.propertyId, v.kind, v.validatedByName, v.note, iso(v.createdAt)])),
    section("taches_arriere_plan", "Tâches que vous avez lancées (revues, lectures, rapports, imports ; sans le contenu des fichiers)", ["identifiant", "logement", "type", "libellé", "statut", "message", "lancée le", "terminée le"], jobs.map((j) => [j.id, j.propertyId, j.type, j.label, j.status, j.message, iso(j.createdAt), iso(j.finishedAt)])),
    section("actions_approuvees", "Actions de revenu que vous avez approuvées", ["identifiant", "logement", "type", "libellé", "statut", "commentaire", "approuvée le", "exécutée le"], approved.map((a) => [a.id, a.propertyId, a.type, a.label, a.status, a.approvalComment, iso(a.approvedAt), iso(a.executedAt)])),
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
  "- donnees.json : toutes les rubriques, structurées (JSON compact, sans mise en forme) ;",
  "- un fichier CSV par rubrique (séparateur « ; », encodage UTF-8, à ouvrir dans un tableur) ;",
  "- manifeste.json : la liste des rubriques et leur nombre de lignes.",
  "",
  "Ce qui n'est jamais exporté : mot de passe (même haché), jetons de session, clés API, secrets de webhooks.",
  "NuitSignal ne collecte volontairement aucune identité de voyageur (nom, e-mail, téléphone) : les réservations ne portent que dates, nuits, canal et montants. Si une source en transmettait une malgré tout, elle est neutralisée à l'enregistrement.",
  "",
  "Ce que cette archive ne contient PAS, et pourquoi :",
  "- données de calcul de l'agence (calendrier et prix par nuit, données de marché, opportunités, simulations, exécutions d'agents, rapports mensuels, expériences) : ce sont des données de gestion de vos logements, sans lien avec votre identité ; leur volume les rendrait inexploitables ici ;",
  "- instantanés de sources et historique des changements de réservation, livraisons reçues de SuperHote : journaux techniques en ajout seul, sans identité de voyageur ;",
  "- détail des lignes des relevés de plateformes importés et texte brut des fichiers importés : montants et références de réservation, sans identité (seuls les en-têtes sont repris) ;",
  "- journaux techniques du serveur (adresses IP, requêtes) : conservés hors de l'application, pour la sécurité et l'exploitation, sur la durée indiquée dans la politique de confidentialité.",
  "Vous pouvez en demander la remise en nous écrivant : le droit d'accès s'exerce aussi sur ces données si elles vous concernent.",
  ...(sections.some((s) => s.truncated) ? ["", `Rubriques tronquées (plafonds : ${EXPORT_MAX_ROWS} lignes et ${mb(EXPORT_MAX_SECTION_BYTES)} par rubrique, les plus récentes d'abord) : ${sections.filter((s) => s.truncated).map((s) => s.label).join(", ")}. Pour la totalité, écrivez-nous.`] : []),
  "",
  "Politique de confidentialité : /confidentialite",
].join("\r\n") + "\r\n";

export type AccountExport = { filename: string; bytes: Buffer; manifest: { generatedAt: string; sections: { key: string; label: string; rows: number; truncated: boolean }[] } };

/** Construit l'archive. Ne consigne rien : l'appelant écrit l'événement d'audit (route `api/compte/export`). */
export async function buildAccountExport(u: ExportUser, now = new Date(), limits: ExportLimits = {}): Promise<AccountExport> {
  const { sectionBytes = EXPORT_MAX_SECTION_BYTES, archiveBytes = EXPORT_MAX_ARCHIVE_BYTES, rawBytes = EXPORT_MAX_RAW_BYTES } = limits;
  const sections = await loadSections(u, sectionBytes);
  const stamp = now.toISOString();
  const manifest = { generatedAt: stamp, sections: sections.map((s) => ({ key: s.key, label: s.label, rows: s.rows.length, truncated: s.truncated })) };
  const json = Object.fromEntries(sections.map((s) => [s.key, { libelle: s.label, truncated: s.truncated, ...(s.note ? { note: s.note } : {}), lignes: s.rows.map((r) => Object.fromEntries(s.columns.map((c, i) => [c, r[i] ?? null]))) }]));
  const files = [
    { name: "LISEZ-MOI.txt", data: README(stamp, sections), date: now },
    { name: "manifeste.json", data: JSON.stringify(manifest), date: now },
    { name: "donnees.json", data: JSON.stringify({ genereLe: stamp, ...json }), date: now },
    ...sections.map((s) => ({ name: `csv/${s.key}.csv`, data: toCsv([s.columns, ...s.rows]), date: now })),
  ];
  const raw = files.reduce((n, f) => n + Buffer.byteLength(f.data), 0);
  if (raw > rawBytes) throw new ExportTooLargeError(`${mb(raw)} de données`, rawBytes);
  const bytes = zip(files);
  if (bytes.length > archiveBytes) throw new ExportTooLargeError(`archive de ${mb(bytes.length)}`, archiveBytes);
  return { filename: `nuitsignal-donnees-${stamp.slice(0, 10)}.zip`, bytes, manifest };
}
