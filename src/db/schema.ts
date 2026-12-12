import type { OnboardingState } from "@/lib/onboarding";
import type { StatementLine } from "@/lib/statements/types";
import { sql } from "drizzle-orm";
import { pgTable, text, integer, bigint, bigserial, boolean, timestamp, jsonb, date, real, doublePrecision, numeric, primaryKey, index, uniqueIndex } from "drizzle-orm/pg-core";

const id = () => text("id").primaryKey();
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const created = () => ts("created_at").notNull().defaultNow();

export const tenants = pgTable("tenants", {
  id: id(),
  name: text("name").notNull(),
  /** Réglages : autonomie, prénoms d'agents, ancrage de la démonstration */
  settings: jsonb("settings").$type<Record<string, any>>().notNull().default({}),
  createdAt: created(),
});

export const users = pgTable("users", {
  id: id(),
  tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  /** Vide pour un compte créé par Google (US-010) : la personne n'a pas de mot de passe tant qu'elle n'en définit pas un (lien « Mot de passe oublié »). */
  passwordHash: text("password_hash"),
  role: text("role").notNull().default("OWNER"),
  createdAt: created(),
});

export const sessions = pgTable("sessions", {
  id: id(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  expiresAt: ts("expires_at").notNull(),
  /** Dernière saisie du mot de passe dans cette session. Vide si la session vient d'un jeton « Rester connecté » : les actions sensibles (clés API) redemandent alors le mot de passe. */
  passwordVerifiedAt: ts("password_verified_at"),
  /** Dernière confirmation de l'identité chez Google dans cette session (connexion ou « Confirmer avec Google ») : remplace le mot de passe pour les actions sensibles d'un compte sans mot de passe et sans second facteur. */
  idpVerifiedAt: ts("idp_verified_at"),
  /** Mot de passe correct, second facteur (MFA) attendu : la session ne donne accès à rien et expire vite (10 min, sans prolongation). Faux dans tous les autres cas. */
  mfaPending: boolean("mfa_pending").notNull().default(false),
  /** Dernier second facteur vérifié dans cette session. Vide pour une session rétablie par « Rester connecté » : les actions sensibles le redemandent. */
  mfaVerifiedAt: ts("mfa_verified_at"),
  /** Dernière vérification par passkey dans cette session : preuve à usage unique (2 minutes) des actions qui exigent le second facteur À CHAQUE FOIS (désactiver la MFA, retirer une passkey). */
  passkeyVerifiedAt: ts("passkey_verified_at"),
  createdAt: created(),
});

/** Facteur TOTP d'un utilisateur (un seul). Tant que `confirmedAt` est vide, l'activation n'est pas terminée et la connexion ne demande rien. Le secret est chiffré (lib/secret.ts, APP_SECRET). */
export const userMfaFactors = pgTable("user_mfa_factors", {
  id: id(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  secretEnc: text("secret_enc").notNull(),
  /** Dernier pas TOTP (30 s) accepté : un code déjà utilisé, ou plus ancien, est refusé (anti-rejeu). */
  lastUsedStep: bigint("last_used_step", { mode: "number" }),
  confirmedAt: ts("confirmed_at"),
  createdAt: created(),
}, (t) => [uniqueIndex("user_mfa_factors_user").on(t.userId)]);

/** Codes de secours : seul le hash est conservé ; `usedAt` renseigné = code consommé. */
export const mfaRecoveryCodes = pgTable("mfa_recovery_codes", {
  id: id(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  codeHash: text("code_hash").notNull(),
  usedAt: ts("used_at"),
  createdAt: created(),
}, (t) => [index("mfa_recovery_codes_user").on(t.userId)]);

/** Passkeys (WebAuthn, US-010). La clé publique et l'identifiant sont publics ; le compteur de signature sert à détecter un authentificateur cloné ou une réponse rejouée. */
export const webauthnCredentials = pgTable("webauthn_credentials", {
  id: id(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  /** Identifiant du justificatif (base64url), unique sur toute la base. */
  credentialId: text("credential_id").notNull(),
  /** Clé publique COSE (base64url). */
  publicKey: text("public_key").notNull(),
  counter: bigint("counter", { mode: "number" }).notNull().default(0),
  transports: jsonb("transports").$type<string[]>().notNull().default([]),
  /** `singleDevice` (clé de sécurité, appareil) ou `multiDevice` (passkey synchronisée). */
  deviceType: text("device_type").notNull().default("singleDevice"),
  backedUp: boolean("backed_up").notNull().default(false),
  /** Nom donné par la personne (« Téléphone », « Clé de bureau »…). */
  name: text("name").notNull(),
  createdAt: created(),
  lastUsedAt: ts("last_used_at"),
}, (t) => [uniqueIndex("webauthn_credentials_credential_id").on(t.credentialId), index("webauthn_credentials_user").on(t.userId)]);

/** Identités OIDC liées à un compte (US-010) : Google seulement. `subject` (« sub ») est l'identifiant stable chez le fournisseur ; l'e-mail du fournisseur est informatif (jamais utilisé pour relier un compte). */
export const userIdentities = pgTable("user_identities", {
  id: id(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(),
  subject: text("subject").notNull(),
  email: text("email").notNull(),
  createdAt: created(),
  lastLoginAt: ts("last_login_at"),
}, (t) => [uniqueIndex("user_identities_provider_subject").on(t.provider, t.subject), index("user_identities_user").on(t.userId)]);

/**
 * Invitations de membres (US-010, PR 4). Seul le hash SHA-256 du jeton est conservé (jamais le jeton en clair). L'adresse est normalisée (minuscules).
 * Une seule invitation EN ATTENTE (ni acceptée ni révoquée) par espace et par adresse (index partiel) ; « renvoyer » remplace le jeton de la même ligne.
 * `invited_by` : la personne qui a invité (vide si elle a quitté l'espace depuis).
 */
export const tenantInvitations = pgTable("tenant_invitations", {
  id: id(),
  tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  email: text("email").notNull(),
  role: text("role").notNull(),
  invitedBy: text("invited_by").references(() => users.id, { onDelete: "set null" }),
  tokenHash: text("token_hash").notNull(),
  expiresAt: ts("expires_at").notNull(),
  acceptedAt: ts("accepted_at"),
  revokedAt: ts("revoked_at"),
  createdAt: created(),
}, (t) => [
  uniqueIndex("tenant_invitations_token_hash").on(t.tokenHash),
  uniqueIndex("tenant_invitations_pending_email").on(t.tenantId, t.email).where(sql`${t.acceptedAt} is null and ${t.revokedAt} is null`),
  index("tenant_invitations_tenant").on(t.tenantId),
]);

/** Défis WebAuthn : à usage unique et courts (5 minutes). Supprimés à la première lecture (réussie ou non). `purpose` : register, login (sans compte connu), assert (session en attente ou ouverte). */
export const webauthnChallenges = pgTable("webauthn_challenges", {
  id: id(),
  challenge: text("challenge").notNull(),
  purpose: text("purpose").notNull(),
  userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
  sessionId: text("session_id").references(() => sessions.id, { onDelete: "cascade" }),
  expiresAt: ts("expires_at").notNull(),
  createdAt: created(),
}, (t) => [index("webauthn_challenges_expires").on(t.expiresAt)]);

/** Jetons « Rester connecté » : seul le hash SHA-256 est conservé. Un jeton change à chaque utilisation (même `familyId`) ; un jeton déjà utilisé qui revient révoque toute la famille. */
export const rememberTokens = pgTable("remember_tokens", {
  id: id(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  familyId: text("family_id").notNull(),
  tokenHash: text("token_hash").notNull(),
  expiresAt: ts("expires_at").notNull(),
  usedAt: ts("used_at"),
  createdAt: created(),
}, (t) => [uniqueIndex("remember_tokens_hash").on(t.tokenHash), index("remember_tokens_user").on(t.userId), index("remember_tokens_family").on(t.familyId)]);

/** Propriétaire du bien (identité commerciale, US-020) : un espace peut en regrouper plusieurs ; exactement un est « par défaut » (il reçoit les logements créés sans choix). */
export const owners = pgTable("owners", {
  id: id(),
  tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  email: text("email"),
  notes: text("notes"),
  isDefault: boolean("is_default").notNull().default(false),
  createdAt: created(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [index("owners_tenant").on(t.tenantId), uniqueIndex("owners_one_default").on(t.tenantId).where(sql`is_default`), uniqueIndex("owners_name_ci").on(t.tenantId, sql`lower(${t.name})`)]);

export const properties = pgTable("properties", {
  id: id(),
  tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  /** Propriétaire du bien (US-020). Un propriétaire qui possède des logements ne peut pas être supprimé. */
  ownerId: text("owner_id").references(() => owners.id),
  name: text("name").notNull(),
  city: text("city").notNull(),
  kind: text("kind").notNull(),
  bedrooms: integer("bedrooms"),
  capacity: integer("capacity"),
  /** ONBOARDING | SHADOW | ACTIVE */
  status: text("status").notNull().default("ONBOARDING"),
  isDemo: boolean("is_demo").notNull().default(false),
  /** Qui encaisse les voyageurs Booking.com (US-054) : PLATFORM (Booking verse au propriétaire, virement ou carte virtuelle) | OWNER (le propriétaire encaisse) ; null = non déclaré. */
  bookingCollection: text("booking_collection"),
  /**
   * Logement pilote (US-054, lot 2) : le rapprochement détaillé sur relevés est exigé pour ce logement. Faux par défaut ; posé par l'exploitant de la
   * plateforme seulement (adresses de LLM_ADMIN_EMAILS), jamais par migration. Stocké et affiché ; le critère de qualité « reconciliation » en dépend : bloquant pour un pilote, conseil sinon (lot 3).
   */
  reconciliationRequired: boolean("reconciliation_required").notNull().default(false),
  profile: jsonb("profile").$type<Record<string, any>>().notNull().default({}),
  /** Modèle économique : commissions, frais, coûts, contribution cible */
  economics: jsonb("economics").$type<Record<string, any>>().notNull().default({}),
  /** Stratégie : base / min / max, séjour minimum, objectifs */
  strategy: jsonb("strategy").$type<Record<string, any>>().notNull().default({}),
  strategyVersion: integer("strategy_version").notNull().default(1),
  /** Connexion PriceLabs propre au logement : clé chiffrée, annonce rattachée, état de la dernière lecture */
  pricelabs: jsonb("pricelabs").$type<Record<string, any>>(),
  /** Connexion SuperHote (lecture seule) propre au logement : jeton chiffré, logement rattaché, canaux relevés, comparaison de prix */
  superhote: jsonb("superhote").$type<Record<string, any>>(),
  /** Brouillon du Strategy Builder (US-023) : réglages proposés, version de la stratégie sur laquelle il repose, auteur, date. null = pas de brouillon. */
  strategyDraft: jsonb("strategy_draft").$type<{ values: Record<string, unknown>; baseVersion: number; baseValues?: Record<string, unknown>; by: string; at: string }>(),
  /** Numéro de la version courante du modèle économique (US-022) ; 0 = aucune version enregistrée. Les versions sont dans economic_model_versions. */
  economicsVersion: integer("economics_version").notNull().default(0),
  /** Confirmation du mapping des identifiants externes (US-021) : { fingerprint, at, by, warnings }. Périmée dès que l'empreinte des identifiants change. */
  mapping: jsonb("mapping").$type<{ fingerprint: string; at: string; by: string; warnings: string[] }>(),
  /** Majorations SuperHote par canal, saisies par le propriétaire : [{ key, label, pct }], pct null = inconnue */
  channelMarkups: jsonb("channel_markups").$type<{ key: string; label: string; pct: number | null }[]>().notNull().default([]),
  /** Parcours de création (funnel) : étape où reprendre, étapes validées et reportées, heure du dernier enregistrement « à faire plus tard ». null = logement créé avant le funnel ou parcours terminé */
  onboarding: jsonb("onboarding").$type<OnboardingState>(),
  /** Rythme de suivi adaptatif : palier, raisons, intervalles, dernier passage, relevé de marché de référence, échecs de lecture */
  cadence: jsonb("cadence").$type<Record<string, any>>(),
  /** Prochaines échéances du planificateur ; null = à faire dès que la source est connectée */
  nextReservationsAt: ts("next_reservations_at"),
  nextPricesAt: ts("next_prices_at"),
  nextReviewAt: ts("next_review_at"),
  createdAt: created(),
}, (t) => [index("properties_tenant").on(t.tenantId)]);

/**
 * Annonce d'un logement sur un canal (US-020) : Airbnb, Booking.com ou direct. L'identifiant du canal (`externalId`) est facultatif ;
 * une fois renseigné, il ne peut désigner qu'un seul logement de l'espace. Un logement a au plus une annonce ACTIVE par canal Airbnb ou Booking.
 */
export const listings = pgTable("listings", {
  id: id(),
  tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  propertyId: text("property_id").notNull().references(() => properties.id, { onDelete: "cascade" }),
  /** AIRBNB | BOOKING | DIRECT */
  channel: text("channel").notNull(),
  externalId: text("external_id"),
  url: text("url"),
  title: text("title"),
  /** ACTIVE | ARCHIVED */
  status: text("status").notNull().default("ACTIVE"),
  createdAt: created(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [
  index("listings_property").on(t.tenantId, t.propertyId),
  uniqueIndex("listings_channel_external").on(t.tenantId, t.channel, t.externalId).where(sql`external_id is not null`),
  uniqueIndex("listings_one_active_per_channel").on(t.propertyId, t.channel).where(sql`status = 'ACTIVE' and channel in ('AIRBNB', 'BOOKING')`),
]);

export const reservations = pgTable("reservations", {
  id: id(),
  tenantId: text("tenant_id").notNull(),
  propertyId: text("property_id").notNull().references(() => properties.id, { onDelete: "cascade" }),
  externalId: text("external_id").notNull(),
  channel: text("channel").notNull(),
  checkIn: date("check_in", { mode: "string" }).notNull(),
  checkOut: date("check_out", { mode: "string" }).notNull(),
  nights: integer("nights").notNull(),
  /** Centimes — hébergement après remise, hors ménage et taxes */
  grossRoomCents: integer("gross_room_cents").notNull(),
  cleaningCents: integer("cleaning_cents"),
  commissionCents: integer("commission_cents"),
  paymentFeeCents: integer("payment_fee_cents"),
  status: text("status").notNull().default("CONFIRMED"),
  /** Identifiant de la réservation chez la plateforme d'origine (`external_id` SuperHote) : sert à la rapprocher d'un relevé (US-054). null = non transmis ou pas encore relu. */
  platformRef: text("platform_ref"),
  /** Centimes — taxe de séjour lue chez la source ; 0 = détail lu sans ligne de taxe, null = inconnu (US-054). */
  cityTaxCents: integer("city_tax_cents"),
  /** Vrai si la commission est estimée au taux déclaré par le propriétaire ; null = inconnu (ligne antérieure à US-054). */
  commissionEstimated: boolean("commission_estimated"),
  /** Vrai si les frais de paiement sont estimés au taux déclaré ; null = inconnu. */
  paymentFeeEstimated: boolean("payment_fee_estimated"),
  /** Centimes — part d'un remboursement au voyageur confirmé (`guest_refunds`) à déduire de l'hébergement, tenue à jour par `writeNights` ; null = aucun remboursement confirmé (US-054). */
  refundCents: integer("refund_cents"),
  /** Vrai si la source ne donne aucun hébergement pour la réservation et que ses montants ont été repris d'un relevé après confirmation (`statement_confirmations`) ; elle n'est alors pas comparée au relevé (US-054). */
  amountsFromStatement: boolean("amounts_from_statement").notNull().default(false),
  bookedAt: date("booked_at", { mode: "string" }).notNull(),
  source: text("source").notNull().default("DEMO"),
  /** Dernière modification connue chez la source (`updated_at` SuperHote) : un événement plus ancien que celle-ci est ignoré (US-031). null = inconnue. */
  sourceUpdatedAt: ts("source_updated_at"),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("reservations_ext").on(t.propertyId, t.externalId), index("reservations_prop").on(t.tenantId, t.propertyId, t.checkIn)]);

/**
 * Allocation d'une réservation sur ses nuits (US-031, blueprint §12.2 « Reservation 1─* ReservationNight »). Une ligne par nuit vendue ou bloquée ;
 * une réservation annulée ou doublon n'a aucune nuit (ses dates sont rouvertes). La somme des nuits égale toujours le montant de la réservation
 * (reste réparti, un centime par nuit, sur les premières nuits). Le ménage n'est pas alloué : il n'est pas du revenu d'hébergement.
 */
export const reservationNights = pgTable("reservation_nights", {
  reservationId: text("reservation_id").notNull().references(() => reservations.id, { onDelete: "cascade" }),
  night: date("night", { mode: "string" }).notNull(),
  tenantId: text("tenant_id").notNull(),
  propertyId: text("property_id").notNull().references(() => properties.id, { onDelete: "cascade" }),
  channel: text("channel").notNull(),
  /** CONFIRMED | BLOCKED */
  status: text("status").notNull(),
  grossRoomCents: integer("gross_room_cents").notNull(),
  commissionCents: integer("commission_cents"),
  paymentFeeCents: integer("payment_fee_cents"),
}, (t) => [primaryKey({ columns: [t.reservationId, t.night] }), index("reservation_nights_property_night").on(t.propertyId, t.night), index("reservation_nights_tenant").on(t.tenantId)]);

/**
 * Historique des changements d'une réservation (US-031, blueprint §12.4) : création, modification, annulation, réactivation, avec ce qui a changé.
 * Rattaché à (logement, identifiant externe) et non à la ligne de réservation, que la relecture complète recrée. Jamais modifié ni supprimé
 * par l'application (le rôle applicatif n'a que SELECT et INSERT). Aucune donnée de voyageur : seulement dates, canal, statut et montants.
 */
export const reservationChanges = pgTable("reservation_changes", {
  id: id(),
  tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  propertyId: text("property_id").notNull().references(() => properties.id, { onDelete: "cascade" }),
  externalId: text("external_id").notNull(),
  /** CREATED | MODIFIED | CANCELLED | REACTIVATED */
  kind: text("kind").notNull(),
  /** WEBHOOK | RECONCILE */
  source: text("source").notNull(),
  /** Identifiant de livraison SuperHote (`X-Superhote-Delivery`) quand le changement vient d'un webhook. */
  deliveryId: text("delivery_id"),
  /** Date de la modification chez la source. */
  occurredAt: ts("occurred_at"),
  before: jsonb("before").$type<Record<string, any> | null>(),
  after: jsonb("after").$type<Record<string, any>>().notNull(),
  changes: jsonb("changes").$type<{ key: string; label: string; from: string | null; to: string | null }[]>().notNull().default([]),
  createdAt: created(),
}, (t) => [index("reservation_changes_property").on(t.propertyId, t.createdAt), index("reservation_changes_resa").on(t.propertyId, t.externalId, t.createdAt), index("reservation_changes_tenant").on(t.tenantId)]);

/**
 * Point de réception des webhooks SuperHote (US-030). Un compte SuperHote n'accepte que 10 webhooks : on en crée UN par propriétaire et par jeton,
 * et la livraison est aiguillée vers le logement par `rental_id`. L'identifiant (`id`) est opaque et fait partie de l'URL publique ; le secret
 * `whsec_…`, renvoyé une seule fois par SuperHote à la création, est chiffré (AES-256-GCM) et sert à vérifier la signature HMAC de chaque livraison.
 */
export const superhoteWebhooks = pgTable("superhote_webhooks", {
  id: id(),
  tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  /** Empreinte (HMAC) du jeton API : relie les logements qui partagent le même compte SuperHote, sans stocker le jeton. */
  tokenFingerprint: text("token_fingerprint").notNull(),
  /** Identifiant du webhook chez SuperHote (pour le supprimer). */
  remoteId: text("remote_id").notNull(),
  secretEnc: text("secret_enc").notNull(),
  url: text("url").notNull(),
  events: jsonb("events").$type<string[]>().notNull().default([]),
  lastReceivedAt: ts("last_received_at"),
  createdBy: text("created_by").notNull(),
  createdAt: created(),
}, (t) => [uniqueIndex("superhote_webhooks_token").on(t.tenantId, t.tokenFingerprint), index("superhote_webhooks_tenant").on(t.tenantId)]);

/**
 * Boîte de réception des livraisons (US-030) : chaque livraison reçue y est inscrite AVANT tout traitement, sous la clé d'idempotence
 * `X-Superhote-Delivery` (une nouvelle tentative de SuperHote garde le même identifiant). Le corps n'est conservé qu'après filtrage par liste blanche
 * (aucune donnée du voyageur, US-034). Statuts : RECEIVED (inscrite, pas encore traitée) · PROCESSING (réclamée) · PROCESSED · IGNORED (événement ou logement hors périmètre) · FAILED (à rejouer, US-033).
 */
export const webhookDeliveries = pgTable("webhook_deliveries", {
  id: id(),
  tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  /** null après la suppression du point de réception : l'historique des livraisons est conservé. */
  endpointId: text("endpoint_id").references(() => superhoteWebhooks.id, { onDelete: "set null" }),
  deliveryId: text("delivery_id").notNull(),
  event: text("event").notNull(),
  propertyId: text("property_id").references(() => properties.id, { onDelete: "set null" }),
  /** Identifiant de la réservation SuperHote concernée. */
  externalId: text("external_id"),
  status: text("status").notNull().default("RECEIVED"),
  /** Résultat du traitement : CREATED | MODIFIED | CANCELLED | REACTIVATED | UNCHANGED | STALE, ou la raison d'un IGNORED. */
  outcome: text("outcome"),
  attempts: integer("attempts").notNull().default(0),
  error: text("error"),
  payload: jsonb("payload").$type<Record<string, any>>().notNull().default({}),
  /** Début du traitement en cours (statut PROCESSING) : une livraison n'est traitée que par celui qui la « réclame », et une réclamation de plus d'une minute est considérée abandonnée. */
  claimedAt: ts("claimed_at"),
  receivedAt: ts("received_at").notNull().defaultNow(),
  processedAt: ts("processed_at"),
  /** US-123 : date à laquelle la tâche de conservation (mode actif) a examiné et, si besoin, pseudonymisé cette livraison terminée ; elle n'est plus relue ensuite. */
  retentionCheckedAt: ts("retention_checked_at"),
}, (t) => [uniqueIndex("webhook_deliveries_unique").on(t.endpointId, t.deliveryId), index("webhook_deliveries_status").on(t.tenantId, t.status, t.receivedAt), index("webhook_deliveries_tenant").on(t.tenantId)]);

export const calendarDays = pgTable("calendar_days", {
  propertyId: text("property_id").notNull().references(() => properties.id, { onDelete: "cascade" }),
  date: date("date", { mode: "string" }).notNull(),
  tenantId: text("tenant_id").notNull(),
  /** Prix publié par PriceLabs, centimes. null = inconnu */
  priceCents: integer("price_cents"),
  /** `price` PriceLabs : prix recommandé, centimes. null = inconnu */
  recommendedPriceCents: integer("recommended_price_cents"),
  /** `user_price` PriceLabs : prix envoyé à SuperHote, centimes. null = inconnu, réservé ou bloqué (−1) */
  sentPriceCents: integer("sent_price_cents"),
  minStay: integer("min_stay"),
  /** FREE | BOOKED | BLOCKED */
  state: text("state").notNull(),
  rule: text("rule"),
  observedAt: ts("observed_at").notNull().defaultNow(),
  /** Lineage (US-043) : snapshot d'où vient cette ligne. null = ligne antérieure aux snapshots ou issue d'une autre source. */
  snapshotId: text("snapshot_id"),
}, (t) => [primaryKey({ columns: [t.propertyId, t.date] })]);

export const marketDays = pgTable("market_days", {
  propertyId: text("property_id").notNull().references(() => properties.id, { onDelete: "cascade" }),
  date: date("date", { mode: "string" }).notNull(),
  tenantId: text("tenant_id").notNull(),
  marketOccupancy: real("market_occupancy"),
  marketAdrCents: integer("market_adr_cents"),
  pricePercentile: integer("price_percentile"),
  event: text("event"),
  observedAt: ts("observed_at").notNull().defaultNow(),
  /** Lineage (US-043) : snapshot d'où vient cette ligne. */
  snapshotId: text("snapshot_id"),
}, (t) => [primaryKey({ columns: [t.propertyId, t.date] })]);

/**
 * Snapshot immuable d'une lecture externe (US-043, blueprint §7.4, §8.1, §12.4) : ce que la source a répondu, à quel moment, avec quelle qualité.
 * Jamais modifié ni supprimé par l'application (le rôle applicatif n'a que SELECT et INSERT). Une lecture identique à la précédente n'est pas dupliquée :
 * elle crée une ligne sans payload qui pointe la première (`unchangedOf`) et fait avancer la fraîcheur.
 */
export const sourceSnapshots = pgTable("source_snapshots", {
  id: id(),
  tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  propertyId: text("property_id").notNull().references(() => properties.id, { onDelete: "cascade" }),
  /** PRICING | MARKET */
  kind: text("kind").notNull(),
  /** PRICELABS */
  source: text("source").notNull(),
  /** HTTP | FAKE | REPLAY : jamais d'ambiguïté sur l'origine réelle ou simulée. */
  adapter: text("adapter").notNull(),
  observedAt: ts("observed_at").notNull(),
  validFrom: date("valid_from", { mode: "string" }),
  validTo: date("valid_to", { mode: "string" }),
  contentHash: text("content_hash").notNull(),
  unchangedOf: text("unchanged_of"),
  /** Réponse brute de la source (sans clé ni secret). null quand la lecture est identique à `unchangedOf`. */
  payload: jsonb("payload").$type<unknown>(),
  /** 0 à 100 : part des données exploitables. */
  qualityScore: integer("quality_score").notNull(),
  lineage: jsonb("lineage").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: created(),
}, (t) => [index("source_snapshots_latest").on(t.propertyId, t.kind, t.observedAt), index("source_snapshots_tenant").on(t.tenantId)]);

export const promotions = pgTable("promotions", {
  id: id(),
  tenantId: text("tenant_id").notNull(),
  propertyId: text("property_id").notNull().references(() => properties.id, { onDelete: "cascade" }),
  channel: text("channel").notNull(),
  kind: text("kind").notNull(),
  label: text("label").notNull(),
  discountPct: real("discount_pct").notNull(),
  stayFrom: date("stay_from", { mode: "string" }),
  stayTo: date("stay_to", { mode: "string" }),
  /** ACTIVE | ENDED | PLANNED */
  status: text("status").notNull().default("ACTIVE"),
  source: text("source").notNull().default("MANUAL"),
  verifiedAt: ts("verified_at"),
  createdAt: created(),
  /** US-100 : annonce du canal visée (null = toutes les annonces du canal pour ce logement). Référence souple : l'annonce peut être archivée sans effacer l'historique. */
  listingId: text("listing_id"),
  /** US-100 : fenêtre de réservation (dates auxquelles le voyageur doit réserver), bornes incluses ; null = toujours */
  bookFrom: date("book_from", { mode: "string" }),
  bookTo: date("book_to", { mode: "string" }),
  /** US-100 : durée de séjour minimale exigée par la promotion, en nuits (null = aucune) */
  minLos: integer("min_los"),
  /** US-100 : ALL | MOBILE | MEMBERS | COUNTRY (déduit du type de promotion) */
  audience: text("audience").notNull().default("ALL"),
  /** US-100 : identifiant de la promotion relevé dans l'extranet du canal */
  externalRef: text("external_ref"),
  /** US-100 : qui a déclaré la promotion, qui l'a vérifiée en dernier */
  createdBy: text("created_by"),
  verifiedBy: text("verified_by"),
  /** US-103 : action approuvée dont cette promotion est issue (null = déclarée à la main dans le registre) */
  actionId: text("action_id"),
  /** US-103 : date d'entrée en vigueur déclarée par l'opérateur (jour où la promotion a été posée dans l'extranet) */
  effectiveOn: date("effective_on", { mode: "string" }),
  /** US-103 : preuve saisie par l'opérateur (numéro de confirmation, lien vers une capture) ; du texte, jamais une instruction */
  proof: text("proof"),
  /** US-100 : fin de la promotion (quand elle est terminée) et pourquoi */
  endedAt: ts("ended_at"),
  endReason: text("end_reason"),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [index("promotions_prop").on(t.tenantId, t.propertyId), uniqueIndex("promotions_action_id_uniq").on(t.actionId).where(sql`action_id is not null`)]);

export const opportunities = pgTable("opportunities", {
  id: id(),
  tenantId: text("tenant_id").notNull(),
  propertyId: text("property_id").notNull().references(() => properties.id, { onDelete: "cascade" }),
  code: text("code").notNull(),
  playbook: text("playbook").notNull(),
  reasonCode: text("reason_code").notNull(),
  title: text("title").notNull(),
  stayFrom: date("stay_from", { mode: "string" }).notNull(),
  stayTo: date("stay_to", { mode: "string" }).notNull(),
  dedupeKey: text("dedupe_key").notNull(),
  signals: jsonb("signals").$type<any>().notNull(),
  diagnosis: jsonb("diagnosis").$type<any>().notNull(),
  /** Options instruites : paramètres, simulation, audit */
  candidates: jsonb("candidates").$type<any[]>().notNull(),
  selected: integer("selected").notNull().default(0),
  priority: real("priority").notNull().default(0),
  confidence: real("confidence").notNull().default(0),
  risk: text("risk").notNull().default("LOW"),
  /** Impact net simulé de l'option retenue ; null = non chiffrable */
  impactCents: integer("impact_cents"),
  veto: boolean("veto").notNull().default(false),
  /** OPEN | DECIDED | DEFERRED | EXPIRED */
  status: text("status").notNull().default("OPEN"),
  decision: text("decision"),
  deferUntil: date("defer_until", { mode: "string" }),
  /** Date de la décision humaine : point de départ de la période de repos du playbook (US-061). Remise à null à la réouverture. */
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  /** Regroupement (US-061) : les dossiers d'un même logement dont les nuits se touchent partagent cette clé. */
  groupKey: text("group_key"),
  narrative: jsonb("narrative").$type<any>(),
  createdAt: created(),
  expiresAt: date("expires_at", { mode: "string" }).notNull(),
}, (t) => [uniqueIndex("opps_code").on(t.tenantId, t.code), index("opps_status").on(t.tenantId, t.status), index("opps_dedupe").on(t.tenantId, t.dedupeKey), index("opps_group").on(t.tenantId, t.propertyId, t.groupKey)]);

export const revenueActions = pgTable("revenue_actions", {
  id: id(),
  tenantId: text("tenant_id").notNull(),
  propertyId: text("property_id").notNull().references(() => properties.id, { onDelete: "cascade" }),
  opportunityId: text("opportunity_id").notNull().references(() => opportunities.id, { onDelete: "cascade" }),
  type: text("type").notNull(),
  label: text("label").notNull(),
  target: jsonb("target").$type<any>().notNull(),
  parameters: jsonb("parameters").$type<any>().notNull(),
  simulation: jsonb("simulation").$type<any>().notNull(),
  audit: jsonb("audit").$type<any>().notNull(),
  /** Machine à états du blueprint §6.6 */
  status: text("status").notNull(),
  riskLevel: text("risk_level").notNull(),
  rollbackPlan: text("rollback_plan").notNull(),
  idempotencyKey: text("idempotency_key").notNull().unique(),
  approvalComment: text("approval_comment"),
  approvedById: text("approved_by_id"),
  approvedAt: ts("approved_at"),
  executedAt: ts("executed_at"),
  /** US-094 : dernière relecture chez PriceLabs pour détecter une dérive (jamais plus d'une fois par période) */
  driftCheckedAt: ts("drift_checked_at"),
  execution: jsonb("execution").$type<any>(),
  verifiedAt: ts("verified_at"),
  measureDueAt: date("measure_due_at", { mode: "string" }),
  measurement: jsonb("measurement").$type<any>(),
  createdAt: created(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [index("actions_status").on(t.tenantId, t.status)]);

/** Historique des transitions d'état d'une action (US-065), écrit par un déclencheur de la base : aucune transition ne peut manquer. */
export const actionTransitions = pgTable("action_transitions", {
  id: id(),
  tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  actionId: text("action_id").notNull().references(() => revenueActions.id, { onDelete: "cascade" }),
  /** null = création de l'action */
  fromStatus: text("from_status"),
  toStatus: text("to_status").notNull(),
  createdAt: created(),
}, (t) => [index("action_transitions_action").on(t.actionId, t.createdAt)]);

export const agentRuns = pgTable("agent_runs", {
  id: id(),
  tenantId: text("tenant_id").notNull(),
  agentId: text("agent_id").notNull(),
  opportunityId: text("opportunity_id"),
  operation: text("operation").notNull(),
  /** LLM | DETERMINISTIC */
  mode: text("mode").notNull(),
  model: text("model"),
  promptVersion: text("prompt_version"),
  /** US-074 : trace d'un appel de modèle. Fournisseur, prompt (identifiant, version, empreinte), nombre d'appels, correction, cause du repli et cibles essayées. */
  provider: text("provider"),
  promptId: text("prompt_id"),
  promptHash: text("prompt_hash"),
  attempts: integer("attempts"),
  repaired: boolean("repaired"),
  /** NO_PROVIDER | BUDGET_CALLS | BUDGET_TOKENS | BUDGET | PROVIDER_ERROR | INVALID_OUTPUT : pourquoi la version déterministe a été utilisée */
  fallbackReason: text("fallback_reason"),
  trace: jsonb("trace").$type<any>(),
  summary: text("summary").notNull(),
  output: jsonb("output").$type<any>(),
  inputTokens: integer("input_tokens"),
  outputTokens: integer("output_tokens"),
  durationMs: integer("duration_ms").notNull().default(0),
  error: text("error"),
  /** Routeur LLM (PR 1) : coût réel de l'appel en USD (tous les essais, corrections comprises), au prix validé du jour ; null = prix inconnu. Jamais inventé. */
  costUsd: numeric("cost_usd", { precision: 14, scale: 6 }),
  /** Coût estimé avant l'appel par le routeur (renseigné à partir de la PR 2) */
  costEstimatedUsd: numeric("cost_estimated_usd", { precision: 14, scale: 6 }),
  /** Instantané de prix appliqué au modèle finalement retenu */
  priceSnapshotId: text("price_snapshot_id"),
  createdAt: created(),
}, (t) => [index("runs_agent").on(t.tenantId, t.agentId, t.createdAt), index("runs_opp").on(t.opportunityId)]);

export const auditEvents = pgTable("audit_events", {
  id: id(),
  tenantId: text("tenant_id").notNull(),
  actor: text("actor").notNull(),
  type: text("type").notNull(),
  entity: text("entity").notNull(),
  entityId: text("entity_id").notNull(),
  summary: text("summary").notNull(),
  payload: jsonb("payload").$type<any>(),
  createdAt: created(),
}, (t) => [index("audit_tenant").on(t.tenantId, t.createdAt), index("audit_entity").on(t.tenantId, t.entity, t.entityId, t.createdAt)]);

export const integrations = pgTable("integrations", {
  id: id(),
  tenantId: text("tenant_id").notNull(),
  provider: text("provider").notNull(),
  /** DEMO | CONNECTED | NOT_CONNECTED | DEGRADED */
  status: text("status").notNull(),
  capabilities: jsonb("capabilities").$type<Record<string, boolean>>().notNull(),
  killSwitch: boolean("kill_switch").notNull().default(false),
  lastSyncAt: ts("last_sync_at"),
  note: text("note"),
}, (t) => [uniqueIndex("integrations_provider").on(t.tenantId, t.provider)]);

/** Drapeaux de fonctionnalité (US-013) : une ligne par drapeau coupé ou rétabli, à un niveau (propriétaire, logement, intégration). Voir lib/flags/catalog.ts */
export const featureFlags = pgTable("feature_flags", {
  id: id(),
  tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  flag: text("flag").notNull(),
  /** TENANT | PROPERTY | INTEGRATION */
  scope: text("scope").notNull(),
  /** Vide pour le propriétaire, identifiant du logement, ou fournisseur */
  scopeId: text("scope_id").notNull().default(""),
  enabled: boolean("enabled").notNull(),
  updatedBy: text("updated_by").notNull(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("feature_flags_key").on(t.tenantId, t.flag, t.scope, t.scopeId)]);

/** Clé API LLM propre à chaque propriétaire (chiffrée) + cache de la liste des modèles que cette clé peut utiliser */
export const llmCredentials = pgTable("llm_credentials", {
  tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  /** anthropic | openai | mistral | agnes | oneminai : une clé par propriétaire ET par fournisseur */
  provider: text("provider").notNull().default("anthropic"),
  apiKeyEnc: text("api_key_enc").notNull(),
  keyHint: text("key_hint").notNull(),
  models: jsonb("models").$type<{ id: string; name: string; createdAt: string | null }[]>().notNull().default([]),
  modelsFetchedAt: ts("models_fetched_at"),
  verifiedAt: ts("verified_at"),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.tenantId, t.provider] })]);

export const reviewRuns = pgTable("review_runs", {
  id: id(),
  tenantId: text("tenant_id").notNull(),
  kind: text("kind").notNull().default("DAILY"),
  startedAt: ts("started_at").notNull().defaultNow(),
  finishedAt: ts("finished_at"),
  steps: jsonb("steps").$type<any[]>().notNull().default([]),
  stats: jsonb("stats").$type<Record<string, any>>().notNull().default({}),
}, (t) => [index("reviews_tenant").on(t.tenantId, t.startedAt)]);

/**
 * Historique daté de l'écart d'occupation au marché, une ligne par logement, jour et fenêtre (J+0…J+90). Écrite à chaque revue (la dernière du jour fait foi).
 * Sert à PB-12 : un retard « qui dure » se lit sur des jours observés, pas sur l'âge d'un dossier. `gap` null = marché inconnu ce jour-là (jamais zéro).
 */
export const marketGapHistory = pgTable("market_gap_history", {
  id: id(),
  tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  propertyId: text("property_id").notNull().references(() => properties.id, { onDelete: "cascade" }),
  day: date("day", { mode: "string" }).notNull(),
  windowKey: text("window_key").notNull(),
  gap: doublePrecision("gap"),
  occupancy: doublePrecision("occupancy"),
  marketOccupancy: doublePrecision("market_occupancy"),
  avgPercentile: doublePrecision("avg_percentile"),
  freeNights: integer("free_nights").notNull().default(0),
  observedAt: ts("observed_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("market_gap_history_day").on(t.propertyId, t.day, t.windowKey),
  index("market_gap_history_tenant").on(t.tenantId, t.propertyId, t.day),
]);

export const chatMessages = pgTable("chat_messages", {
  id: id(),
  tenantId: text("tenant_id").notNull(),
  agentId: text("agent_id").notNull(),
  opportunityId: text("opportunity_id"),
  role: text("role").notNull(),
  content: text("content").notNull(),
  mode: text("mode"),
  createdAt: created(),
}, (t) => [index("chat_agent").on(t.tenantId, t.agentId, t.createdAt)]);

/** Liens de réinitialisation du mot de passe : seul le hash SHA-256 du jeton est conservé, jamais le jeton lui-même. */
export const passwordResets = pgTable("password_resets", {
  id: id(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull(),
  expiresAt: ts("expires_at").notNull(),
  usedAt: ts("used_at"),
  createdAt: created(),
}, (t) => [uniqueIndex("password_resets_token").on(t.tokenHash), index("password_resets_user").on(t.userId)]);

/** Tentatives sensibles (demande de lien, essai de réinitialisation) pour la limitation de débit. La clé est un hash : aucune adresse e-mail ni IP en clair. */
export const authAttempts = pgTable("auth_attempts", {
  id: id(),
  kind: text("kind").notNull(),
  keyHash: text("key_hash").notNull(),
  createdAt: created(),
}, (t) => [index("auth_attempts_lookup").on(t.kind, t.keyHash, t.createdAt)]);

/** Inscriptions en attente de confirmation par e-mail : le compte n'existe qu'après clic sur le lien. Seul le hash du jeton est conservé. */
export const signupConfirmations = pgTable("signup_confirmations", {
  id: id(),
  email: text("email").notNull(),
  name: text("name").notNull(),
  passwordHash: text("password_hash").notNull(),
  tokenHash: text("token_hash").notNull(),
  expiresAt: ts("expires_at").notNull(),
  usedAt: ts("used_at"),
  createdAt: created(),
}, (t) => [uniqueIndex("signup_confirmations_token").on(t.tokenHash), index("signup_confirmations_email").on(t.email)]);

/**
 * Versions du modèle économique d'un logement (US-022) : commissions, frais de paiement, coûts, seuils, taxe de séjour.
 * Chaque changement crée une version horodatée avec son auteur et la liste de ce qui a changé ; une version n'est jamais modifiée
 * ni supprimée par l'application (le rôle applicatif n'a que SELECT et INSERT). Les montants sont en centimes, les pourcentages en %.
 */
export const economicModelVersions = pgTable("economic_model_versions", {
  id: id(),
  tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  propertyId: text("property_id").notNull().references(() => properties.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  /** Modèle complet à cette version (sans les réponses brutes du parcours). */
  model: jsonb("model").$type<Record<string, any>>().notNull(),
  /** Ce qui a changé par rapport à la version précédente : [{ key, label, from, to }] (texte lisible, null = inconnu). */
  changes: jsonb("changes").$type<{ key: string; label: string; from: string | null; to: string | null }[]>().notNull().default([]),
  /** Auteur : identifiant de l'utilisateur, ou « system » (reprise des logements existants). */
  createdBy: text("created_by").notNull(),
  createdAt: created(),
}, (t) => [uniqueIndex("economic_versions_property_version").on(t.propertyId, t.version), index("economic_versions_tenant").on(t.tenantId)]);

/**
 * Versions de la stratégie d'un logement (US-023) : prix de base, minimum, maximum, séjour minimum, objectif, positionnement, garde-fous.
 * Une version naît à chaque changement, quelle qu'en soit l'origine (Strategy Builder, formulaire du dossier, relecture PriceLabs,
 * action approuvée, restauration). Jamais modifiée ni supprimée par l'application (le rôle applicatif n'a que SELECT et INSERT).
 */
export const strategyVersions = pgTable("strategy_versions", {
  id: id(),
  tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  propertyId: text("property_id").notNull().references(() => properties.id, { onDelete: "cascade" }),
  /** Même numéro que properties.strategy_version au moment de la version. */
  version: integer("version").notNull(),
  strategy: jsonb("strategy").$type<Record<string, any>>().notNull(),
  changes: jsonb("changes").$type<{ key: string; label: string; from: string | null; to: string | null }[]>().notNull().default([]),
  /** BUILDER | FORM | PRICELABS_SYNC | ACTION | ACTION_ROLLBACK | ROLLBACK | SYSTEM */
  source: text("source").notNull(),
  /** Auteur : identifiant de l'utilisateur, ou « system ». */
  createdBy: text("created_by").notNull(),
  note: text("note"),
  createdAt: created(),
}, (t) => [uniqueIndex("strategy_versions_property_version").on(t.propertyId, t.version), index("strategy_versions_tenant").on(t.tenantId)]);

/**
 * Validations humaines nécessaires à l'activation d'un logement (US-024) : floors validés, échantillon de réservations rapproché.
 * Ajout seul : on ne modifie ni ne supprime une validation, la dernière de chaque type fait foi.
 */
export const activationValidations = pgTable("activation_validations", {
  id: id(),
  tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  propertyId: text("property_id").notNull().references(() => properties.id, { onDelete: "cascade" }),
  /** FLOORS | RECONCILIATION */
  kind: text("kind").notNull(),
  /** FLOORS : empreinte de la grille de planchers validée. RECONCILIATION : vide. */
  fingerprint: text("fingerprint"),
  /** FLOORS : la grille validée. RECONCILIATION : { auto: true, sampleSize, maxGapPct, source } (calculé sur les relevés importés) ; sans `auto`, ancienne saisie manuelle. */
  payload: jsonb("payload").$type<Record<string, any>>().notNull(),
  validatedBy: text("validated_by").notNull(),
  validatedByName: text("validated_by_name").notNull(),
  note: text("note"),
  createdAt: created(),
}, (t) => [index("activation_validations_property_kind").on(t.propertyId, t.kind, t.createdAt), index("activation_validations_tenant").on(t.tenantId)]);

/**
 * Dernier relevé de plateforme importé pour un logement et un canal (US-054). Le fichier n'est pas conservé : seules les lignes lues
 * (référence, nom de l'annonce, dates, statut, montants), sans aucune donnée de voyageur ni bancaire. Un nouvel import remplace le précédent.
 */
export const statementImports = pgTable("statement_imports", {
  id: id(),
  tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  propertyId: text("property_id").notNull().references(() => properties.id, { onDelete: "cascade" }),
  /** AIRBNB | BOOKING */
  channel: text("channel").notNull(),
  lines: jsonb("lines").$type<StatementLine[]>().notNull(),
  /** Lignes du fichier non retenues, comptées par motif. */
  ignored: jsonb("ignored").$type<Record<string, number>>().notNull(),
  importedBy: text("imported_by").notNull(),
  importedByName: text("imported_by_name").notNull(),
  importedAt: ts("imported_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("statement_imports_property_channel").on(t.propertyId, t.channel), index("statement_imports_tenant").on(t.tenantId)]);

/**
 * Remboursement accordé à un voyageur, constaté sur un relevé et confirmé par une personne (US-054). Rattaché à (logement, identifiant externe)
 * pour survivre à une relecture qui recrée les réservations. La part réellement déduite (`reservations.refund_cents`) diminue de ce que la
 * source retire ensuite elle-même (montant en baisse, commission ou frais en hausse), pour ne pas le compter deux fois.
 */
export const guestRefunds = pgTable("guest_refunds", {
  id: id(),
  tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  propertyId: text("property_id").notNull().references(() => properties.id, { onDelete: "cascade" }),
  externalId: text("external_id").notNull(),
  channel: text("channel").notNull(),
  /** Référence de la réservation sur le relevé de la plateforme. */
  reference: text("reference").notNull(),
  /** Centimes — montant confirmé. */
  amountCents: integer("amount_cents").notNull(),
  /** Centimes — hébergement + ménage lus à la source au moment de la confirmation. */
  basisCents: integer("basis_cents").notNull(),
  /** Centimes — commission + frais de paiement lus à la source au moment de la confirmation. */
  basisFeesCents: integer("basis_fees_cents").notNull(),
  confirmedBy: text("confirmed_by").notNull(),
  confirmedByName: text("confirmed_by_name").notNull(),
  createdAt: created(),
}, (t) => [uniqueIndex("guest_refunds_property_ext").on(t.propertyId, t.externalId), index("guest_refunds_tenant").on(t.tenantId)]);

/**
 * Montant qu'une personne a confirmé d'après un relevé parce que la source des réservations ne le transmet pas (US-054) : taxe de séjour
 * absente (`TAX`, comparaison seulement) ou réservation reçue à 0 € (`AMOUNTS`, montants repris sur la réservation). Rattaché à (logement,
 * identifiant externe) pour survivre aux relectures ; sans effet dès que la source change ; supprimé si son relevé est retiré ou si un nouvel import montre sa ligne changée.
 */
export const statementConfirmations = pgTable("statement_confirmations", {
  id: id(),
  tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  propertyId: text("property_id").notNull().references(() => properties.id, { onDelete: "cascade" }),
  externalId: text("external_id").notNull(),
  channel: text("channel").notNull(),
  /** Référence de la réservation sur le relevé de la plateforme. */
  reference: text("reference").notNull(),
  /** TAX | AMOUNTS | ADDED */
  kind: text("kind").notNull(),
  /** Centimes — taxe de séjour confirmée. */
  taxCents: integer("tax_cents").notNull(),
  /** Dates de la ligne du relevé confirmée. */
  checkIn: date("check_in", { mode: "string" }).notNull(),
  checkOut: date("check_out", { mode: "string" }).notNull(),
  /** Centimes — montants de la ligne du relevé au moment de la confirmation ; null = non détaillé. */
  lineAmountCents: integer("line_amount_cents").notNull(),
  lineCommissionCents: integer("line_commission_cents"),
  linePaymentFeeCents: integer("line_payment_fee_cents"),
  lineTaxWithheldCents: integer("line_tax_withheld_cents"),
  linePayoutCents: integer("line_payout_cents"),
  /** Statut et montants (centimes) lus à la source des réservations ; ils reviennent si une reprise est retirée, et sont tenus à jour à chaque reprise réappliquée. */
  sourceStatus: text("source_status").notNull(),
  sourceGrossRoomCents: integer("source_gross_room_cents").notNull(),
  sourceCleaningCents: integer("source_cleaning_cents"),
  sourceCommissionCents: integer("source_commission_cents"),
  sourcePaymentFeeCents: integer("source_payment_fee_cents"),
  sourceCityTaxCents: integer("source_city_tax_cents"),
  /** Fiche « Direct » de la source déclarée être ce même séjour, telle que vue : identifiant et montants en centimes ; null sinon. Elle sort des calculs tant qu'elle ne change pas. */
  replaced: jsonb("replaced").$type<{ externalId: string; grossRoomCents: number; cleaningCents: number | null }>(),
  confirmedBy: text("confirmed_by").notNull(),
  confirmedByName: text("confirmed_by_name").notNull(),
  createdAt: created(),
}, (t) => [uniqueIndex("statement_confirmations_property_ext_kind").on(t.propertyId, t.externalId, t.kind), index("statement_confirmations_tenant").on(t.tenantId)]);

/**
 * Journal des écritures vers un fournisseur externe (US-090, blueprint §11.4 idempotence, §12.3 `ExecutionAttempt`). Une ligne par tentative d'écriture
 * (application ou retour arrière d'une action), créée AVANT l'appel et mise à jour après : une panne au milieu laisse une trace lisible, et la clé
 * d'idempotence (unique) empêche d'envoyer deux fois la même écriture. Jamais de clé API ni de donnée personnelle dans `plan` ni `receipt`.
 */
export const externalWrites = pgTable("external_writes", {
  id: id(),
  tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  propertyId: text("property_id").notNull().references(() => properties.id, { onDelete: "cascade" }),
  /** Action approuvée à l'origine de l'écriture ; null pour une écriture témoin (alors `witnessId` est renseigné : une ligne a toujours l'un des deux). */
  actionId: text("action_id").references(() => revenueActions.id, { onDelete: "cascade" }),
  /** Écriture témoin à l'origine de la ligne (`write_witnesses`) ; null pour l'écriture d'une action. Pas de clé étrangère : le journal des écritures survit à tout. */
  witnessId: text("witness_id"),
  /** `<actionId>:APPLY` ou `<actionId>:ROLLBACK` (ou `<témoin>:…`) : une seule écriture de chaque sorte par action ou par témoin */
  idempotencyKey: text("idempotency_key").notNull().unique(),
  /** APPLY | ROLLBACK */
  phase: text("phase").notNull(),
  provider: text("provider").notNull().default("pricelabs"),
  /** LISTING_LIMITS | OVERRIDES_SET | OVERRIDES_DELETE | OVERRIDES_RESTORE */
  kind: text("kind").notNull(),
  /** PENDING (créée, rien d'envoyé de sûr) | SENT (acceptée par le fournisseur, pas encore relue) | CONFIRMED (relue et conforme) | FAILED */
  status: text("status").notNull(),
  /** Ce qu'on a voulu écrire : valeurs cibles, dates (sans clé ni secret) */
  plan: jsonb("plan").$type<Record<string, any>>().notNull(),
  /** Reçu du fournisseur : méthode, chemin, statut HTTP, empreinte du corps, date d'envoi */
  receipt: jsonb("receipt").$type<Record<string, any>>(),
  /** US-092 : instantané de l'état chez PriceLabs juste avant l'envoi, et relu juste après (limites, grille et prix datés sur les dates visées), avec leur empreinte SHA-256. Jamais de clé ni de donnée de voyageur. */
  stateBefore: jsonb("state_before").$type<Record<string, unknown>>(),
  stateAfter: jsonb("state_after").$type<Record<string, unknown>>(),
  stateBeforeHash: text("state_before_hash"),
  stateAfterHash: text("state_after_hash"),
  /** Message lisible de l'échec, jamais le texte brut d'une réponse */
  error: text("error"),
  /** HTTP | FAKE : jamais d'ambiguïté sur l'origine réelle ou simulée */
  adapter: text("adapter").notNull(),
  createdAt: created(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [index("external_writes_action").on(t.actionId), index("external_writes_witness").on(t.witnessId), index("external_writes_tenant").on(t.tenantId, t.createdAt)]);

/**
 * Écriture témoin (épic 9) : preuve, sans effet commercial, que l'écriture fonctionne sur un compte PriceLabs avant d'ouvrir le verrou pour de vrai.
 * Un prix daté ÉGAL au prix déjà recommandé est posé sur une date lointaine et libre, relu, puis retiré. Les lignes du journal `external_writes`
 * (clés `<témoin>:APPLY` et `<témoin>:ROLLBACK:…`) portent les reçus et les empreintes ; `steps` en garde le déroulé lisible, avec l'horodatage de chaque étape.
 * RUNNING (en cours) | VERIFIED (écrit, relu, retiré, relu) | REVERT_FAILED (écrit puis NON retiré : prix daté à supprimer) | FAILED (écriture non confirmée ou refusée par PriceLabs)
 * | REFUSED (précondition ou verrou : rien n'a été écrit) | INTERRUPTED (restée « en cours » trop longtemps : le processus s'est arrêté).
 */
export const writeWitnesses = pgTable("write_witnesses", {
  id: id(),
  tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  propertyId: text("property_id").notNull().references(() => properties.id, { onDelete: "cascade" }),
  status: text("status").notNull(),
  /** Date de séjour choisie (J+45 à J+89), null tant que la lecture préalable n'a pas abouti */
  witnessDate: date("witness_date", { mode: "string" }),
  /** Prix écrit, en centimes : le prix envoyé à SuperHote (`user_price`) pour cette date, jamais le recommandé */
  priceCents: integer("price_cents"),
  /** Annonce et indice de la clé au moment du témoin : le témoin ne vaut que pour ce rattachement */
  listingId: text("listing_id"),
  keyHint: text("key_hint"),
  startedBy: text("started_by").notNull(),
  /** Déroulé : [{ id, label, status OK|FAILED|SKIPPED, at, detail, receipt?, beforeHash?, afterHash?, writeId? }] */
  steps: jsonb("steps").$type<Record<string, any>[]>().notNull().default(sql`'[]'::jsonb`),
  /** HTTP | FAKE */
  adapter: text("adapter"),
  /** Message lisible du refus ou de l'échec */
  error: text("error"),
  startedAt: ts("started_at").notNull().defaultNow(),
  finishedAt: ts("finished_at"),
  /** Date de la vérification complète (écriture, relecture, retour arrière, relecture) : seule celle-ci alimente l'indicateur « Écriture vérifiée » */
  verifiedAt: ts("verified_at"),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [
  index("write_witnesses_property").on(t.propertyId, t.startedAt),
  index("write_witnesses_tenant").on(t.tenantId, t.startedAt),
  // un seul témoin à la fois par logement : la base le garantit, pas seulement l'écran
  uniqueIndex("write_witnesses_running").on(t.propertyId).where(sql`status = 'RUNNING'`),
]);

/** US-094 : alertes d'exécution PriceLabs (échec, écriture non confirmée, retour arrière en échec, dérive, exécution bloquée). */
export const executionAlerts = pgTable("execution_alerts", {
  id: id(),
  tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  propertyId: text("property_id").references(() => properties.id, { onDelete: "cascade" }),
  actionId: text("action_id").references(() => revenueActions.id, { onDelete: "cascade" }),
  writeId: text("write_id"),
  /** WRITE_FAILED | WRITE_UNCONFIRMED | ROLLBACK_FAILED | PRECONDITION_FAILED | DRIFT | STUCK */
  kind: text("kind").notNull(),
  /** CRITICAL | WARNING */
  severity: text("severity").notNull(),
  title: text("title").notNull(),
  /** Texte lisible : jamais de clé API ni de donnée de voyageur */
  detail: text("detail").notNull(),
  /** Une seule alerte non résolue par clé (ex. `DRIFT:<action>:<empreinte des écarts>`) */
  dedupeKey: text("dedupe_key").notNull(),
  /** OPEN | ACKNOWLEDGED | RESOLVED */
  status: text("status").notNull().default("OPEN"),
  notifiedAt: ts("notified_at"),
  /** Envois d'e-mail tentés (le premier compris) : une alerte ouverte jamais notifiée est renotifiée à chaque passage de la surveillance, jusqu'à MAX_NOTIFY_ATTEMPTS */
  notifyAttempts: integer("notify_attempts").notNull().default(0),
  /** Dernière tentative d'envoi : espace deux tentatives d'au moins une minute et réserve la relance à un seul serveur */
  notifyAttemptedAt: ts("notify_attempted_at"),
  acknowledgedBy: text("acknowledged_by"),
  acknowledgedAt: ts("acknowledged_at"),
  resolvedAt: ts("resolved_at"),
  resolution: text("resolution"),
  createdAt: created(),
}, (t) => [
  index("execution_alerts_tenant").on(t.tenantId, t.status, t.createdAt),
  index("execution_alerts_action").on(t.actionId),
  uniqueIndex("execution_alerts_open_dedupe").on(t.tenantId, t.dedupeKey).where(sql`status <> 'RESOLVED'`),
]);

/**
 * Tâches en arrière-plan (retours visuels, PR 5) : revue, lectures SuperHote et PriceLabs, rapport, import de relevé.
 * Le bouton enregistre la tâche et répond ; le processus Node la reprend, et la reprend après un redémarrage.
 */
export const backgroundJobs = pgTable("background_jobs", {
  id: id(),
  tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  /** Logement visé ; vide pour une revue de tous les logements. */
  propertyId: text("property_id").references(() => properties.id, { onDelete: "cascade" }),
  /** Personne qui a lancé la tâche : elle seule voit la progression et la notification de fin. */
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  /** REVIEW | SUPERHOTE_SYNC | PRICELABS_SYNC | REPORT | STATEMENT_IMPORT */
  type: text("type").notNull(),
  /** Ce qui distingue deux tâches du même type sur un même logement (le mois d'un rapport) ; vide sinon. */
  scope: text("scope").notNull().default(""),
  /** Libellé lisible, fixé au lancement (« Lecture PriceLabs · Châtillon »). */
  label: text("label").notNull(),
  /** QUEUED | RUNNING | SUCCEEDED | FAILED */
  status: text("status").notNull().default("QUEUED"),
  /** Étapes annoncées par le type de tâche, dans l'ordre. */
  steps: jsonb("steps").$type<string[]>().notNull().default([]),
  /** Étape en cours (indice dans `steps`) ; -1 tant que rien n'a démarré. */
  stepIndex: integer("step_index").notNull().default(-1),
  /** Paramètres propres au type (mois du rapport…). Pour un relevé : le texte du fichier, effacé à la fin. */
  input: jsonb("input").$type<Record<string, unknown> | null>(),
  /** Message de réussite ou de refus, tel qu'affiché. Jamais de donnée de voyageur ni de clé. */
  message: text("message"),
  isError: boolean("is_error").notNull().default(false),
  /** Nombre de démarrages : une tâche interrompue est reprise, mais pas indéfiniment. */
  attempts: integer("attempts").notNull().default(0),
  /** Processus qui exécute la tâche (identifiant propre à chaque démarrage du serveur). */
  workerId: text("worker_id"),
  /** Dernier signe de vie du processus qui exécute la tâche. */
  heartbeatAt: ts("heartbeat_at"),
  /** Dernier changement d'étape : au-delà de JOBS_TIMEOUT_SECONDS sans changement, la tâche est déclarée en échec. */
  stepAt: ts("step_at"),
  /** Notification de fin déjà montrée à la personne. */
  seenAt: ts("seen_at"),
  createdAt: created(),
  startedAt: ts("started_at"),
  finishedAt: ts("finished_at"),
}, (t) => [
  index("background_jobs_tenant_user").on(t.tenantId, t.userId, t.status),
  index("background_jobs_status").on(t.status, t.createdAt),
  /** Une seule tâche active par type, par logement et par périmètre (revue sans logement : une par propriétaire ; rapport : une par mois). */
  uniqueIndex("background_jobs_active_unique").on(t.tenantId, t.type, sql`coalesce(property_id, '')`, t.scope).where(sql`status in ('QUEUED', 'RUNNING')`),
]);

/** US-102 : étapes cochées du guide pas-à-pas d'une action appliquée à la main. Une ligne = une étape faite (qui, quand) ; décocher supprime la ligne, l'audit garde la trace. */
export const runbookSteps = pgTable("runbook_steps", {
  id: id(),
  tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  actionId: text("action_id").notNull().references(() => revenueActions.id, { onDelete: "cascade" }),
  /** Identifiant stable de l'étape (voir `promotions/runbook.ts`) */
  stepId: text("step_id").notNull(),
  doneBy: text("done_by").notNull(),
  doneAt: ts("done_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("runbook_steps_unique").on(t.actionId, t.stepId), index("runbook_steps_tenant").on(t.tenantId, t.actionId)]);

/**
 * US-110 : une expérience par action exécutée (blueprint §12.1 « RevenueAction 0─1 Experiment 1─* Measurement »).
 * Elle fige la baseline AVANT l'effet de l'action (jamais modifiée : déclencheur de la base) et porte les fenêtres de mesure.
 * AWAITING_VERIFICATION : baseline figée, action pas encore vérifiée · OBSERVING : fenêtre d'observation fixée · MEASURED : résultat rendu · CANCELLED : action annulée avant mesure.
 */
export const experiments = pgTable("experiments", {
  id: id(),
  tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  propertyId: text("property_id").notNull().references(() => properties.id, { onDelete: "cascade" }),
  actionId: text("action_id").notNull().references(() => revenueActions.id, { onDelete: "cascade" }),
  opportunityId: text("opportunity_id").notNull(),
  status: text("status").notNull().default("AWAITING_VERIFICATION"),
  /** Jour d'entrée en vigueur : date déclarée (procédure manuelle) ou jour de l'exécution. */
  effectiveOn: date("effective_on", { mode: "string" }).notNull(),
  /** Séjours visés, ramenés aux nuits encore à vendre à l'entrée en vigueur (null = toutes déjà passées). */
  stayFrom: date("stay_from", { mode: "string" }),
  stayTo: date("stay_to", { mode: "string" }),
  baselineFrom: date("baseline_from", { mode: "string" }).notNull(),
  baselineTo: date("baseline_to", { mode: "string" }).notNull(),
  /** Fixée à la vérification de l'action ; null avant. */
  observeFrom: date("observe_from", { mode: "string" }),
  observeTo: date("observe_to", { mode: "string" }),
  /** Baseline figée (voir `experiments/baseline.ts`). Immuable. */
  baseline: jsonb("baseline").$type<any>().notNull(),
  capturedAt: ts("captured_at").notNull().defaultNow(),
  createdAt: created(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("experiments_action").on(t.actionId), index("experiments_tenant").on(t.tenantId, t.status), index("experiments_property").on(t.tenantId, t.propertyId, t.createdAt)]);

/**
 * US-111 : la mesure finale d'une expérience (blueprint §12.1 « Experiment 1─* Measurement »). Une seule mesure finale par expérience.
 * Immuable (déclencheur de la base : aucune modification) : un résultat rendu ne se réécrit pas. `legacy` : mesure des actions refermées avant l'épic 11,
 * sans référence figée (résultat repris tel quel, jamais recalculé).
 * outcome : POSITIVE · NEUTRAL · NEGATIVE · INCONCLUSIVE.
 */
export const experimentMeasurements = pgTable("experiment_measurements", {
  id: id(),
  tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  propertyId: text("property_id").notNull().references(() => properties.id, { onDelete: "cascade" }),
  experimentId: text("experiment_id").notNull().references(() => experiments.id, { onDelete: "cascade" }),
  actionId: text("action_id").notNull().references(() => revenueActions.id, { onDelete: "cascade" }),
  outcome: text("outcome").notNull(),
  reasons: jsonb("reasons").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  observeFrom: date("observe_from", { mode: "string" }),
  observeTo: date("observe_to", { mode: "string" }),
  /** Chiffres comparés (attendu, observé, net par nuit…) : voir `experiments/outcome.ts`. */
  metrics: jsonb("metrics").$type<any>().notNull(),
  summary: text("summary").notNull(),
  interpretation: text("interpretation").notNull(),
  confidence: text("confidence").notNull().default("faible"),
  legacy: boolean("legacy").notNull().default(false),
  measuredAt: ts("measured_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("experiment_measurements_experiment").on(t.experimentId), index("experiment_measurements_tenant").on(t.tenantId, t.measuredAt), index("experiment_measurements_property").on(t.tenantId, t.propertyId, t.measuredAt)]);

/**
 * Rapport mensuel certifié (US-112, blueprint §6.5). Un rapport = un instantané des métriques du mois + un texte.
 * Brouillon : le texte se retouche, l'instantané se régénère. Certifié : plus rien ne se modifie (déclencheur en base) ; corriger = ouvrir une nouvelle version.
 * status : DRAFT · CERTIFIED. `certified_hash` : empreinte de l'instantané et du texte au moment de la certification.
 */
export const monthlyReports = pgTable("monthly_reports", {
  id: id(),
  tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  propertyId: text("property_id").notNull().references(() => properties.id, { onDelete: "cascade" }),
  month: text("month").notNull(),
  version: integer("version").notNull().default(1),
  status: text("status").notNull().default("DRAFT"),
  snapshot: jsonb("snapshot").$type<any>().notNull(),
  narrative: text("narrative").notNull(),
  edited: boolean("edited").notNull().default(false),
  createdBy: text("created_by").notNull(),
  certifiedBy: text("certified_by"),
  certifiedByName: text("certified_by_name"),
  certifiedHash: text("certified_hash"),
  certifiedAt: ts("certified_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("monthly_reports_version").on(t.tenantId, t.propertyId, t.month, t.version),
  uniqueIndex("monthly_reports_one_draft").on(t.tenantId, t.propertyId, t.month).where(sql`${t.status} = 'DRAFT'`),
  index("monthly_reports_tenant").on(t.tenantId, t.month),
]);


/** Routeur LLM : registre des modèles (disponibilité, cycle de vie, tailles). Global : le comportement d'un modèle ne dépend pas du propriétaire. */
export const llmModels = pgTable("llm_models", {
  /** Identifiant API figé du modèle (jamais un alias mouvant « -latest ») */
  modelId: text("model_id").primaryKey(),
  /** anthropic | openai | mistral | agnes (oneminai n'a aucune ligne : ses modèles ne sont pas au registre) */
  provider: text("provider").notNull(),
  label: text("label").notNull(),
  /** eco | intermediaire | premium */
  tier: text("tier").notNull(),
  /** Clé de ce modèle dans le fichier de prix LiteLLM (table de correspondance du catalogue) */
  priceKey: text("price_key"),
  /** UNKNOWN (jamais listé) | ACTIVE | DEPRECATED | RETIRED | ABSENT (le fournisseur ne le liste plus) */
  lifecycle: text("lifecycle").notNull().default("UNKNOWN"),
  deprecatedAt: ts("deprecated_at"),
  retiresAt: ts("retires_at"),
  maxInputTokens: integer("max_input_tokens"),
  maxOutputTokens: integer("max_output_tokens"),
  /** JSON structuré pris en charge : null = inconnu */
  supportsJson: boolean("supports_json"),
  /** Alias mouvant : jamais routé */
  isAlias: boolean("is_alias").notNull().default(false),
  lastSeenAt: ts("last_seen_at"),
  createdAt: created(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

/** Routeur LLM : instantanés de prix par modèle (USD par million de jetons). Le prix en vigueur est le dernier VALIDATED ; un changement détecté reste PENDING jusqu'à validation. */
export const llmPriceSnapshots = pgTable("llm_price_snapshots", {
  id: id(),
  /** Ordre d'insertion strictement croissant : départage deux instantanés de même horodatage (le dernier validé est toujours le plus récent) */
  seq: bigserial("seq", { mode: "number" }).notNull(),
  modelId: text("model_id").notNull().references(() => llmModels.modelId, { onDelete: "cascade" }),
  inputUsdPerMtok: numeric("input_usd_per_mtok", { precision: 14, scale: 6 }).notNull(),
  outputUsdPerMtok: numeric("output_usd_per_mtok", { precision: 14, scale: 6 }).notNull(),
  /** Palier « long prompt » : au-delà de ce nombre de jetons d'entrée, toute la requête est facturée au prix long */
  longThresholdTokens: integer("long_threshold_tokens"),
  longInputUsdPerMtok: numeric("long_input_usd_per_mtok", { precision: 14, scale: 6 }),
  longOutputUsdPerMtok: numeric("long_output_usd_per_mtok", { precision: 14, scale: 6 }),
  /** LITELLM | OVERRIDE (variable LLM_PRICE_OVERRIDES) | OFFICIEL (prix publié par le fournisseur, relevé dans le catalogue) */
  source: text("source").notNull(),
  /** VALIDATED | PENDING | REJECTED */
  status: text("status").notNull(),
  observedAt: ts("observed_at").notNull().defaultNow(),
  validatedAt: ts("validated_at"),
  /** Compte ayant validé (identifiant utilisateur) ; « system » pour une première observation ou une surcharge */
  validatedBy: text("validated_by"),
}, (t) => [
  index("llm_prices_model").on(t.modelId, t.status, t.observedAt),
  // un seul changement de prix en attente par modèle
  uniqueIndex("llm_prices_one_pending").on(t.modelId).where(sql`${t.status} = 'PENDING'`),
]);

/** Routeur LLM : journal des synchronisations (prix, disponibilité) : sert à la fréquence du job et à l'écran des modèles. */
export const llmSyncRuns = pgTable("llm_sync_runs", {
  id: id(),
  startedAt: ts("started_at").notNull().defaultNow(),
  finishedAt: ts("finished_at"),
  ok: boolean("ok").notNull().default(false),
  /** Compteurs et erreurs par étape (prix, disponibilité) */
  stats: jsonb("stats").$type<any>().notNull().default({}),
}, (t) => [index("llm_sync_started").on(t.startedAt)]);

/** Routeur LLM : aptitude d'un modèle pour une tâche (partagée par tous les comptes : le comportement d'un modèle ne dépend pas de la clé). Absence de ligne = « non évalué ». */
export const llmQualifications = pgTable("llm_qualifications", {
  modelId: text("model_id").notNull().references(() => llmModels.modelId, { onDelete: "cascade" }),
  /** Identifiant de prompt de la tâche (ex. direction.explain_action) */
  task: text("task").notNull(),
  /** QUALIFIED | SUSPENDED */
  status: text("status").notNull(),
  /** Taux de réussite du dernier banc d'évaluation (0 à 1) */
  benchScore: numeric("bench_score", { precision: 5, scale: 4 }),
  benchCases: integer("bench_cases"),
  /** Pourquoi : banc d'évaluation insuffisant, ou échecs observés en production */
  reason: text("reason"),
  /** Détail du dernier banc ou du dernier contrôle de production */
  details: jsonb("details").$type<any>(),
  evaluatedAt: ts("evaluated_at").notNull().defaultNow(),
  /** Compte ayant lancé le banc (aucune donnée de logement n'y est envoyée) ; « system » pour une suspension automatique */
  evaluatedBy: text("evaluated_by"),
}, (t) => [primaryKey({ columns: [t.modelId, t.task] })]);

/**
 * Battement de cœur des tâches planifiées (US-120) : une ligne par passage (planificateur, surveillance d'exécution, synchro LLM, surveillance d'exploitation).
 * Table plate, sans propriétaire : ce sont des tâches de la plateforme. Purgée au-delà de `HEARTBEAT_RETENTION_DAYS` (lib/observability/heartbeat.ts).
 */
export const jobHeartbeats = pgTable("job_heartbeats", {
  id: id(),
  /** Nom de la tâche (clé de JOBS dans lib/observability/jobs.ts) */
  job: text("job").notNull(),
  startedAt: ts("started_at").notNull().defaultNow(),
  finishedAt: ts("finished_at"),
  durationMs: integer("duration_ms"),
  /** RUNNING | OK | ERROR */
  status: text("status").notNull().default("RUNNING"),
  /** Compteurs du passage (lectures faites, alertes ouvertes…), jamais de donnée personnelle */
  result: jsonb("result").$type<Record<string, unknown>>(),
  /** Message d'erreur masqué (PII) et tronqué */
  error: text("error"),
}, (t) => [index("job_heartbeats_job_started").on(t.job, t.startedAt)]);

/**
 * Alertes d'exploitation (US-120) : adressées à l'exploitant de la plateforme (LLM_ADMIN_EMAILS), pas à un propriétaire, donc sans tenant_id.
 * Une seule alerte non résolue par clé (`job:scheduler`, `ingestion-queue`, `integration:superhote`, `http-5xx`…) ; résolue d'elle-même au retour à la normale.
 */
export const platformAlerts = pgTable("platform_alerts", {
  id: id(),
  dedupeKey: text("dedupe_key").notNull(),
  /** JOB_LATE | INGESTION_QUEUE | INTEGRATION_FAILING | HTTP_5XX */
  kind: text("kind").notNull(),
  /** CRITICAL | WARNING */
  severity: text("severity").notNull(),
  title: text("title").notNull(),
  /** Texte lisible : compteurs seulement, jamais de nom de propriétaire, de clé ni de donnée de voyageur */
  detail: text("detail").notNull(),
  /** OPEN | RESOLVED */
  status: text("status").notNull().default("OPEN"),
  openedAt: ts("opened_at").notNull().defaultNow(),
  /** Dernière évaluation qui a confirmé l'anomalie */
  lastSeenAt: ts("last_seen_at").notNull().defaultNow(),
  resolvedAt: ts("resolved_at"),
  resolution: text("resolution"),
  /** Dernier e-mail accepté par Resend ; null tant qu'aucun n'est parti */
  notifiedAt: ts("notified_at"),
  /** E-mails acceptés pour cette alerte (le premier, puis un rappel par jour au plus) */
  notifyCount: integer("notify_count").notNull().default(0),
  /** Tentatives d'envoi sans succès depuis le dernier envoi accepté (plafonnées) */
  notifyAttempts: integer("notify_attempts").notNull().default(0),
  notifyAttemptedAt: ts("notify_attempted_at"),
}, (t) => [
  index("platform_alerts_status").on(t.status, t.openedAt),
  index("platform_alerts_key").on(t.dedupeKey, t.openedAt),
  uniqueIndex("platform_alerts_open_dedupe").on(t.dedupeKey).where(sql`status <> 'RESOLVED'`),
]);

/**
 * US-123 : journal des passages de la tâche de conservation des données (pseudonymisation des voyageurs, purge des comptes supprimés).
 * Une ligne par passage ; `report` ne contient que des comptes par catégorie, jamais une donnée personnelle. Sert à la fréquence de la tâche (une par 24 h,
 * sous verrou) et à l'écran de l'exploitant. `mode` : REPORT (rapport à blanc : les voyageurs ne sont pas modifiés ; la purge des comptes échus a lieu quand même) ou ACTIVE (RETENTION_MODE=active).
 */
export const retentionRuns = pgTable("retention_runs", {
  id: id(),
  startedAt: ts("started_at").notNull().defaultNow(),
  /** Dernier signe de vie du passage (battement de cœur) : un passage « en cours » sans signe depuis longtemps s'est arrêté. */
  heartbeatAt: ts("heartbeat_at").notNull().defaultNow(),
  finishedAt: ts("finished_at"),
  /** REPORT | ACTIVE */
  mode: text("mode").notNull().default("REPORT"),
  ok: boolean("ok").notNull().default(false),
  report: jsonb("report").$type<Record<string, any>>().notNull().default({}),
  error: text("error"),
}, (t) => [index("retention_runs_started").on(t.startedAt)]);

/**
 * US-123 : demande de suppression d'un compte (droit à l'effacement). Pas de clé étrangère : la ligne survit à la purge comme preuve (identifiants opaques,
 * aucune donnée personnelle). Délai de grâce de 30 jours (`purge_at`) ; annulable en se reconnectant (`LOGIN`) ou par le lien de l'e-mail (`LINK`, seul le hash du jeton est conservé).
 * Une seule demande en attente par utilisateur (index unique partiel).
 */
export const accountDeletions = pgTable("account_deletions", {
  id: id(),
  tenantId: text("tenant_id").notNull(),
  userId: text("user_id").notNull(),
  requestedAt: ts("requested_at").notNull().defaultNow(),
  purgeAt: ts("purge_at").notNull(),
  cancelTokenHash: text("cancel_token_hash"),
  cancelledAt: ts("cancelled_at"),
  /** LOGIN | LINK */
  cancelledVia: text("cancelled_via"),
  purgedAt: ts("purged_at"),
}, (t) => [
  uniqueIndex("account_deletions_pending").on(t.userId).where(sql`cancelled_at is null and purged_at is null`),
  index("account_deletions_due").on(t.purgeAt),
  uniqueIndex("account_deletions_token").on(t.cancelTokenHash).where(sql`cancel_token_hash is not null`),
]);
