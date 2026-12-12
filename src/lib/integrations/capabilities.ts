/**
 * Catalogue des capacités réelles des intégrations (US-002, blueprint §4.2).
 *
 * Source de vérité : ce que le CODE sait faire aujourd'hui, pas ce qu'une ligne de base de données affirme.
 * Une capacité d'écriture non développée est impossible à exécuter : le garde `checkWrite` est appelé côté API
 * (`services/decisions.ts`), la règle d'audit CAPABILITY le répercute, et l'interface désactive le bouton.
 * Module pur (aucun accès base) : testable, et sert aussi à générer `docs/capacites-integrations.md`.
 */
import { API_WRITE_TYPES } from "./pricelabs-write-types";
export type Provider = "superhote" | "pricelabs" | "booking" | "airbnb";
export const PROVIDERS: Provider[] = ["superhote", "pricelabs", "booking", "airbnb"];
export const isProvider = (v: unknown): v is Provider => typeof v === "string" && (PROVIDERS as string[]).includes(v);

export type CapabilityId =
  | "pricelabs.read" | "pricelabs.write"
  | "superhote.reconcile" | "superhote.webhooks"
  | "booking.promotions.read" | "booking.promotions.write"
  | "airbnb.promotions.read" | "airbnb.promotions.write";

/** REAL : développée, fonctionne sur un logement réel · DEMO_ONLY : simulée sur les logements de démonstration seulement · NONE : non développée */
export type Built = "REAL" | "DEMO_ONLY" | "NONE";
/** Ce qui empêche de la développer : un accès partenaire que nous n'avons pas, ou les conditions du canal */
export type Blocker = "PARTNER_ACCESS" | "POLICY";

export type CapabilityDef = {
  id: CapabilityId;
  provider: Provider;
  kind: "read" | "write";
  label: string;
  built: Built;
  blocker?: Blocker;
  /** Variable d'environnement qui doit valoir « true » pour que cette capacité s'exerce sur un logement réel (fermée par défaut). La démonstration n'est pas concernée. */
  envGate?: string;
  /** Ce que le code fait, ou ce qui manque, en une phrase */
  detail: string;
};

export const PROVIDER_INFO: Record<Provider, { name: string; role: string; next: string }> = {
  superhote: { name: "SuperHote", role: "PMS et channel manager · source des réservations", next: "Les réservations sont reçues en temps réel par webhooks (à activer dans l'onglet SuperHote, adresse publique en https exigée) et relues par l'API selon la cadence du logement, qui sert de filet de sécurité. Connexion par logement : fiche du logement, onglet SuperHote." },
  pricelabs: { name: "PriceLabs", role: "Moteur de prix · grille, réglages et marché", next: "La connexion se fait par logement : fiche du logement, onglet PriceLabs, clé API. L'écriture (prix minimum, prix de base, prix datés) n'est ouverte sur un environnement que par la variable PRICELABS_WRITE_ENABLED ; fermée, toute modification de prix passe par la procédure manuelle guidée. Avant de l'ouvrir pour de vrai, l'écriture témoin (onglet PriceLabs, sur un logement réel) en fait la preuve sans effet sur les prix." },
  booking: { name: "Booking.com", role: "Canal · promotions et commissions", next: "L'API Promotions exige un accès Connectivity Partner. D'ici là : procédure manuelle guidée, avec preuve." },
  airbnb: { name: "Airbnb", role: "Canal · promotions et commissions", next: "Aucune automatisation de navigateur : les conditions d'Airbnb l'interdisent. Procédure manuelle guidée, avec preuve." },
};

export const CAPABILITIES: CapabilityDef[] = [
  { id: "superhote.reconcile", provider: "superhote", kind: "read", label: "Lecture planifiée des réservations et du calendrier", built: "REAL",
    detail: "API v2 SuperHote en lecture seule (jeton par logement : rentals.read, calendar.read, reservations.read), relue selon la cadence du logement." },
  { id: "superhote.webhooks", provider: "superhote", kind: "read", label: "Réception des événements en temps réel (webhooks)", built: "REAL",
    detail: "Point d'entrée signé (HMAC-SHA256) et idempotent : SuperHote pousse les réservations créées, modifiées et annulées. L'abonnement se crée depuis la fiche du logement (jeton avec le scope public-api:webhooks.manage) et demande une adresse publique en https. La lecture planifiée reste le filet de sécurité." },
  { id: "pricelabs.read", provider: "pricelabs", kind: "read", label: "Lecture de la grille de prix, du marché et des réservations relayées", built: "REAL",
    detail: "API client PriceLabs en lecture seule (clé API par logement) : annonces, prix, marché, réservations." },
  { id: "pricelabs.write", provider: "pricelabs", kind: "write", label: "Écriture des prix minimum, de base et datés, après approbation", built: "REAL", envGate: "PRICELABS_WRITE_ENABLED",
    detail: "Écriture par l'API client PriceLabs (POST /listings pour le prix minimum et de base, /listings/{id}/overrides pour un prix daté), après approbation, avec relecture de confirmation. Fermée tant que la variable PRICELABS_WRITE_ENABLED n'est pas posée sur l'environnement ; le séjour minimum daté reste en procédure manuelle guidée. Simulée sur les logements de démonstration. Une écriture témoin (fiche du logement, onglet PriceLabs) prouve sans effet commercial que l'écriture fonctionne sur le compte : un prix daté égal au prix envoyé à SuperHote (user_price) pour la date est écrit, relu puis retiré, et la date de cette vérification s'affiche ici." },
  { id: "booking.promotions.read", provider: "booking", kind: "read", label: "Lecture des promotions", built: "NONE", blocker: "PARTNER_ACCESS",
    detail: "L'API Promotions de Booking.com exige un accès Connectivity Partner, non obtenu. Le registre des promotions se tient à la main." },
  { id: "booking.promotions.write", provider: "booking", kind: "write", label: "Écriture des promotions", built: "NONE", blocker: "PARTNER_ACCESS",
    detail: "Même dépendance que la lecture : accès Connectivity Partner non obtenu. Procédure manuelle guidée, avec preuve." },
  { id: "airbnb.promotions.read", provider: "airbnb", kind: "read", label: "Lecture des promotions", built: "NONE", blocker: "POLICY",
    detail: "Aucune API branchée ; l'automatisation du navigateur est exclue (conditions d'Airbnb, ADR-006). Le registre des promotions se tient à la main." },
  { id: "airbnb.promotions.write", provider: "airbnb", kind: "write", label: "Écriture des promotions", built: "NONE", blocker: "POLICY",
    detail: "Aucune automatisation de navigateur : les conditions d'Airbnb l'interdisent. Procédure manuelle guidée, avec preuve." },
];
export const capability = (id: string): CapabilityDef | undefined => CAPABILITIES.find((c) => c.id === id);
export const capabilitiesOf = (p: Provider): CapabilityDef[] => CAPABILITIES.filter((c) => c.provider === p);

/** État affiché d'une capacité. Le libellé dit toujours ce qui se passe : l'état n'est jamais porté par la couleur seule. */
export type Availability = "AVAILABLE" | "SIMULATED" | "NEEDS_CONNECTION" | "NOT_BUILT" | "NEEDS_ACCESS" | "FORBIDDEN" | "DISABLED";
export const AVAILABILITY: Record<Availability, { label: string; role: "sain" | "tech" | "neutre" }> = {
  AVAILABLE: { label: "Disponible", role: "sain" },
  SIMULATED: { label: "Simulée (démonstration)", role: "tech" },
  NEEDS_CONNECTION: { label: "À connecter", role: "neutre" },
  NOT_BUILT: { label: "Non développée", role: "neutre" },
  NEEDS_ACCESS: { label: "Accès partenaire requis", role: "neutre" },
  FORBIDDEN: { label: "Exclue (conditions du canal)", role: "neutre" },
  DISABLED: { label: "Désactivée sur cet environnement", role: "neutre" },
};

/** Ce que l'on sait du compte : logements réels (hors démonstration), ceux qui sont branchés au fournisseur, logements de démonstration */
/** Dernière écriture témoin vérifiée sur ce compte (écrite, relue, retirée) : alimente « Écriture vérifiée sur ce compte le … ». */
export type WitnessFact = { verifiedAt: string; propertyId: string; propertyName: string };
export type AccountFacts = { /** Dernière écriture témoin vérifiée du compte, null si jamais (seule l'écriture PriceLabs en a une) */ witness?: WitnessFact | null; realTotal: number; realLinked: number; demoCount: number; killSwitch: boolean; /** Variables d'environnement qui ouvrent une capacité sur un logement réel : absente = fermée (défaut sûr). Voir `envGateOpen`. */ gates?: Record<string, boolean> };
export type ResolvedCapability = {
  id: CapabilityId; label: string; kind: "read" | "write"; status: Availability;
  /** Utilisable maintenant : développée, branchée (ou simulée) et, pour une écriture, coupe-circuit levé */
  usable: boolean;
  /** Écriture bloquée par le coupe-circuit alors qu'elle serait sinon disponible */
  killed: boolean;
  reason: string;
  /** Écriture PriceLabs seulement : dernière écriture témoin vérifiée sur ce compte (null = jamais vérifiée), undefined pour les autres capacités */
  witness?: WitnessFact | null;
};

const plural = (n: number, one: string, many: string) => (n > 1 ? many : one);
/** La variable d'environnement d'une capacité est-elle posée à « true » ? Sans variable à poser, la capacité n'a pas de verrou. Lue à chaque appel. */
export const envGateOpen = (def: CapabilityDef, env: Record<string, string | undefined> = process.env): boolean => !def.envGate || (env[def.envGate] ?? "").trim().toLowerCase() === "true";
/** Verrous d'environnement de toutes les capacités, pour `AccountFacts.gates`. */
export const currentGates = (env: Record<string, string | undefined> = process.env): Record<string, boolean> => Object.fromEntries(CAPABILITIES.filter((c) => c.envGate).map((c) => [c.envGate!, envGateOpen(c, env)]));
export function resolveCapability(def: CapabilityDef, f: AccountFacts): ResolvedCapability {
  let status: Availability, reason = def.detail;
  const gateClosed = !!def.envGate && f.gates?.[def.envGate] !== true;
  if (def.built === "NONE") status = def.blocker === "PARTNER_ACCESS" ? "NEEDS_ACCESS" : def.blocker === "POLICY" ? "FORBIDDEN" : "NOT_BUILT";
  else if (def.built === "DEMO_ONLY") status = f.demoCount > 0 ? "SIMULATED" : "NOT_BUILT";
  else if (f.realLinked > 0 && gateClosed) { status = "DISABLED"; reason = `Fermée sur cet environnement : la variable ${def.envGate} n'est pas posée à « true ». ${def.detail}`; }
  else if (f.realLinked > 0) { status = "AVAILABLE"; reason = `Branchée sur ${f.realLinked} logement${plural(f.realLinked, "", "s")} sur ${f.realTotal}. ${def.detail}`; }
  else if (f.demoCount > 0) status = "SIMULATED";
  else { status = "NEEDS_CONNECTION"; reason = (f.realTotal ? "Aucun de vos logements n'est branché. " : "Aucun logement réel pour l'instant. ") + def.detail; }
  const killed = def.kind === "write" && f.killSwitch && (status === "AVAILABLE" || status === "SIMULATED");
  return { id: def.id, label: def.label, kind: def.kind, status, usable: (status === "AVAILABLE" || status === "SIMULATED") && !killed, killed, reason, ...(def.id === "pricelabs.write" ? { witness: f.witness ?? null } : {}) };
}
export const resolveProvider = (p: Provider, f: AccountFacts): ResolvedCapability[] => capabilitiesOf(p).map((c) => resolveCapability(c, f));

/** Contrôle d'une écriture : la seule porte vers un fournisseur externe. Refus = aucune écriture, aucune exception à prévoir côté appelant. */
export type WriteCheck = { ok: true; simulated: boolean } | { ok: false; code: "UNKNOWN_CAPABILITY" | "KILL_SWITCH" | "NOT_SUPPORTED" | "DISABLED"; reason: string };
/** `gateOpen` : le verrou d'environnement de la capacité est-il ouvert ? Absent : lu dans l'environnement du processus. */
export function checkWrite(id: string, ctx: { isDemo: boolean; killSwitch: boolean; gateOpen?: boolean }): WriteCheck {
  const def = capability(id);
  if (!def || def.kind !== "write") return { ok: false, code: "UNKNOWN_CAPABILITY", reason: "Capacité d'écriture inconnue : aucune écriture n'est faite." };
  const name = PROVIDER_INFO[def.provider].name;
  if (ctx.killSwitch) return { ok: false, code: "KILL_SWITCH", reason: `Coupe-circuit actif sur ${name} : aucune écriture possible.` };
  if (def.built === "NONE") return { ok: false, code: "NOT_SUPPORTED", reason: `L'écriture vers ${name} n'est pas possible : ${def.detail}` };
  if (def.built === "DEMO_ONLY" && !ctx.isDemo) return { ok: false, code: "NOT_SUPPORTED", reason: `L'écriture vers ${name} n'est pas développée pour un logement réel : utilisez la procédure manuelle guidée.` };
  // la démonstration est toujours simulée ; un logement réel n'écrit que si le verrou d'environnement est ouvert
  if (!ctx.isDemo && def.envGate && !(ctx.gateOpen ?? envGateOpen(def))) return { ok: false, code: "DISABLED", reason: `L'écriture vers ${name} est fermée sur cet environnement (variable ${def.envGate}) : utilisez la procédure manuelle guidée.` };
  return { ok: true, simulated: def.built === "DEMO_ONLY" || ctx.isDemo };
}

/** Drapeaux de capacités d'UN logement, transmis au moteur et à l'auditeur. Coupe-circuit levé ou non, par fournisseur. */
export function capabilityFlags(ctx: { isDemo: boolean; killSwitch: Partial<Record<Provider, boolean>>; gates?: Record<string, boolean> }): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const c of CAPABILITIES) out[c.id] = c.kind === "write" ? checkWrite(c.id, { isDemo: ctx.isDemo, killSwitch: !!ctx.killSwitch[c.provider], gateOpen: c.envGate && ctx.gates ? ctx.gates[c.envGate] === true : undefined }).ok : c.built !== "NONE";
  return out;
}

/** Fournisseur visé par l'action (`target.system`), null pour une tâche interne */
export const providerOfTarget = (system: string | undefined | null): Provider | null =>
  system === "PRICELABS" ? "pricelabs" : system === "BOOKING" ? "booking" : system === "AIRBNB" ? "airbnb" : null;

/**
 * Raison pour laquelle une action approuvée ne peut PAS être exécutée maintenant, ou null si elle le peut.
 * Appelée par `execute()` (refus côté API, avant tout changement d'état) et par la fiche du dossier (bouton désactivé) : une seule règle.
 */
export function executionBlock(mode: string | undefined, ctx: { provider: Provider | null; isDemo: boolean; killSwitch: boolean; /** raison d'un drapeau « écriture automatique » coupé (US-013), null s'il est actif */ flagOff?: string | null; /** type de l'action : sur un logement réel, seuls les types écrits par l'API PriceLabs s'exécutent (épic 9) */ actionType?: string; gateOpen?: boolean }): string | null {
  // le coupe-circuit ne coupe que l'écriture automatique par API ; la procédure manuelle (geste humain, avec preuve) reste possible
  // liste blanche : tout mode inconnu ou toute future écriture « API_* » est refusé tant qu'il n'a pas de capacité
  if (mode === "INTERNAL" || mode === "MANUAL_RUNBOOK") return null;
  if (mode === "API_PRICELABS") {
    // le coupe-circuit consulté est celui de la cible : une écriture PriceLabs visant un autre fournisseur est incohérente, donc refusée
    if (ctx.provider !== "pricelabs") return "Écriture par API incohérente avec la cible de l'action : aucune exécution possible.";
    if (ctx.flagOff) return ctx.flagOff;
    const w = checkWrite("pricelabs.write", { isDemo: ctx.isDemo, killSwitch: ctx.killSwitch, gateOpen: ctx.gateOpen });
    if (!w.ok) return w.reason;
    // un logement réel n'écrit que ce que l'API PriceLabs permet d'écrire sans ambiguïté (voir API_WRITE_TYPES) : le reste se fait par la procédure manuelle guidée
    if (!ctx.isDemo && !(API_WRITE_TYPES as readonly string[]).includes(ctx.actionType ?? "")) return "Ce type d'action ne s'écrit pas par l'API PriceLabs : utilisez la procédure manuelle guidée.";
    return null;
  }
  return "Mode d'exécution inconnu : aucune exécution possible.";
}

/** Fournisseurs ayant une écriture automatique développée (même simulée) : seuls ceux-là ont un coupe-circuit utile */
export const KILL_SWITCH_PROVIDERS: Provider[] = PROVIDERS.filter((p) => CAPABILITIES.some((c) => c.provider === p && c.kind === "write" && c.built !== "NONE"));

/** Statut d'ensemble d'un fournisseur, déduit des logements : jamais lu dans une ligne de base qui pourrait être périmée */
export type ProviderStatus = "DEMO" | "CONNECTED" | "NOT_CONNECTED" | "DEGRADED";
export function providerStatus(p: Provider, f: AccountFacts & { degraded?: boolean }): ProviderStatus {
  if (p === "booking" || p === "airbnb") return "NOT_CONNECTED";
  if (f.realLinked > 0) return f.degraded ? "DEGRADED" : "CONNECTED";
  return f.demoCount > 0 ? "DEMO" : "NOT_CONNECTED";
}
