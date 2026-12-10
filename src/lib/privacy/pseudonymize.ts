/**
 * Pseudonymisation de l'identité d'un voyageur (US-123, blueprint §16.3 : les agents travaillent sur des identifiants pseudonymisés).
 * Module pur : aucun accès base. La clé vient de APP_SECRET (jamais stockée avec les données).
 *
 *  - DÉTERMINISTE : une même valeur (même clé, même nature) donne toujours le même pseudonyme. On peut donc encore compter des voyageurs
 *    distincts ou rapprocher deux lignes sans savoir qui ils sont ;
 *  - IRRÉVERSIBLE : HMAC-SHA256 tronqué. Sans la clé, rien ne permet de retrouver la valeur ; avec la clé, seul un essai de valeurs connues
 *    permet de la confirmer (ce qui est la définition d'une pseudonymisation, pas d'une anonymisation : le RGPD continue de s'appliquer) ;
 *  - IDEMPOTENT : un pseudonyme repassé dans la fonction n'est pas modifié, ce qui rend la tâche de conservation rejouable.
 */
import { createHmac } from "node:crypto";
import { isPiiKey, maskPii, PII_MASK } from "./pii";

export const PSEUDONYM_PREFIX = "ps_";
const PSEUDONYM = /^ps_[0-9a-f]{24}$/;
export type PseudonymKind = "email" | "phone" | "name" | "text";

export const isPseudonym = (v: unknown): boolean => typeof v === "string" && PSEUDONYM.test(v);
/** Valeur déjà neutralisée (pseudonyme ou masque posé par le journal d'audit ou la passerelle LLM). */
const alreadyScrubbed = (v: string) => PSEUDONYM.test(v) || v === PII_MASK || v === "[masqué]" || /^\[[^\]]*masqué[e]?\]$/.test(v);

function normalize(value: string, kind: PseudonymKind): string {
  const v = value.normalize("NFC").trim();
  if (kind === "email") return v.toLowerCase();
  if (kind === "phone") return v.replace(/\D/g, "");
  if (kind === "name") return v.toLowerCase().replace(/\s+/g, " ");
  return v;
}

/** Pseudonyme d'une valeur : « ps_ » + 24 caractères hexadécimaux. Le secret doit compter 16 caractères au moins (comme pour le chiffrement des clés API). */
export function pseudonym(value: string, kind: PseudonymKind, secret: string): string {
  if (!secret || secret.length < 16) throw new Error("APP_SECRET manquant ou trop court : impossible de pseudonymiser de façon sûre.");
  const key = createHmac("sha256", "rgpd-pseudonym:v1").update(secret).digest();
  return PSEUDONYM_PREFIX + createHmac("sha256", key).update(kind + "\u0000" + normalize(value, kind)).digest("hex").slice(0, 24);
}

export function kindOfKey(key: string): PseudonymKind {
  const k = key.toLowerCase();
  if (/e_?mail/.test(k)) return "email";
  if (/phone|mobile|telephone/.test(k)) return "phone";
  if (/name|nom|surname/.test(k)) return "name";
  return "text";
}

export type ScrubResult<T> = { value: T; changed: number };
export type ScrubOptions = {
  /** Clé de pseudonymisation (APP_SECRET). Absente : les valeurs d'identité sont remplacées par un masque, sans pseudonyme. */
  secret?: string;
  /** Nettoie aussi les textes libres (e-mails, téléphones, IBAN, cartes, secrets) hors des clés d'identité. Désactivé à l'écriture d'un snapshot : on ne retouche pas ce que la source a répondu. */
  maskText?: boolean;
};
const MAX_DEPTH = 12;

/**
 * Copie d'une valeur JSON dont l'identité du voyageur (clés `guest_*`, `first_name`, `email`, `phone`… voir `isPiiKey`) est remplacée par des pseudonymes.
 * Tout le reste est conservé tel quel : montants, dates, nuits, canal. `changed` compte les valeurs modifiées : 0 = rien à faire (déjà pseudonymisé ou sans identité).
 */
export function scrubTravellerPayload<T>(input: T, opts: ScrubOptions = {}): ScrubResult<T> {
  let changed = 0;
  const leaf = (v: unknown, kind: PseudonymKind): unknown => {
    if (v === null || v === undefined || v === "" || typeof v === "boolean") return v;
    if (typeof v === "string" && alreadyScrubbed(v)) return v;
    if (typeof v === "object") return walk(v, 1, true, kind);
    changed++;
    return opts.secret ? pseudonym(String(v), kind, opts.secret) : PII_MASK;
  };
  const walk = (v: unknown, depth: number, insideIdentity: boolean, kind: PseudonymKind): unknown => {
    // Au-delà de la profondeur analysée, on ne laisse RIEN passer : la valeur est remplacée par le masque (une identité ne doit pas se cacher dans un objet très imbriqué).
    if (depth > MAX_DEPTH) {
      if (v === null || v === undefined || (typeof v === "string" && alreadyScrubbed(v))) return v;
      changed++;
      return PII_MASK;
    }
    if (typeof v === "string") {
      if (insideIdentity) return leaf(v, kind);
      if (!opts.maskText) return v;
      const m = maskPii(v);
      if (m !== v) changed++;
      return m;
    }
    if (v === null || typeof v !== "object") return insideIdentity ? leaf(v, kind) : v;
    if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1, insideIdentity, kind));
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (!insideIdentity && isPiiKey(k)) out[k] = leaf(x, kindOfKey(k));
      else out[k] = walk(x, depth + 1, insideIdentity, kind);
    }
    return out;
  };
  const value = walk(input, 0, false, "text") as T;
  return { value, changed };
}
