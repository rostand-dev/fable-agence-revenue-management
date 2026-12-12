/**
 * Codes de secours : 10 codes à usage unique, remis une seule fois, enregistrés hachés. Module pur (la base est dans service.ts).
 * Un code compte 10 caractères d'un alphabet de 32 signes sans ambiguïté (50 bits) : un SHA-256 salé par APP_SECRET suffit, la force brute reste hors de portée.
 */
import { createHmac, randomInt } from "node:crypto";
import { hmacSecret } from "@/lib/secret";

export const RECOVERY_CODE_COUNT = 10;
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // sans I, O, 0, 1
const LENGTH = 10;

/** `ABCDE-FGHJK` : deux groupes de cinq, plus lisibles. */
export function generateRecoveryCode(): string {
  let s = "";
  for (let i = 0; i < LENGTH; i++) s += ALPHABET[randomInt(ALPHABET.length)];
  return `${s.slice(0, 5)}-${s.slice(5)}`;
}
export const generateRecoveryCodes = (n = RECOVERY_CODE_COUNT): string[] => Array.from({ length: n }, generateRecoveryCode);

/** Forme canonique : majuscules, sans espace ni tiret. Retourne null si ça ne peut pas être un de nos codes. */
export function normalizeRecoveryCode(raw: string): string | null {
  const c = raw.toUpperCase().replace(/[\s-]/g, "");
  return new RegExp(`^[${ALPHABET}]{${LENGTH}}$`).test(c) ? c : null;
}
export function hashRecoveryCode(canonical: string, secret: string | undefined = process.env.APP_SECRET): string {
  return createHmac("sha256", secret || hmacSecret()).update("mfa-recovery\0" + canonical).digest("hex");
}
