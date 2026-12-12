/**
 * TOTP (RFC 6238) et HOTP (RFC 4226) avec node:crypto, sans dépendance. Module pur : aucun accès base, aucune variable d'environnement.
 * Paramètres fixés à ceux que toutes les applications d'authentification comprennent : SHA-1, 6 chiffres, pas de 30 s.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const TOTP_DIGITS = 6;
export const TOTP_PERIOD_S = 30;
/** Pas de tolérance de chaque côté du pas courant (±30 s) : absorbe l'écart d'horloge d'un téléphone. */
export const TOTP_WINDOW = 1;
/** Taille du secret : 20 octets (160 bits), la longueur de la clé SHA-1 recommandée par la RFC 4226. */
export const TOTP_SECRET_BYTES = 20;

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buf: Buffer): string {
  let bits = 0, value = 0, out = "";
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

/** Décode du base32 (casse, espaces, tirets et « = » ignorés). Lève une erreur sur un autre caractère. */
export function base32Decode(text: string): Buffer {
  const clean = text.toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const c of clean) {
    const i = B32.indexOf(c);
    if (i < 0) throw new Error("Caractère base32 invalide");
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

export const generateSecret = (): string => base32Encode(randomBytes(TOTP_SECRET_BYTES));

/** HOTP (RFC 4226 §5.3) : troncature dynamique du HMAC-SHA1 du compteur. */
export function hotp(secret: Buffer, counter: number, digits = TOTP_DIGITS): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac("sha1", secret).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const bin = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(bin % 10 ** digits).padStart(digits, "0");
}

/** Numéro du pas de 30 s contenant l'instant `nowMs`. */
export const stepAt = (nowMs: number = Date.now(), period = TOTP_PERIOD_S): number => Math.floor(nowMs / 1000 / period);

/** Code attendu à un instant donné (sert aux tests et à l'affichage de secours ; la vérification passe par `verifyTotp`). */
export const totpAt = (secretBase32: string, nowMs: number = Date.now(), digits = TOTP_DIGITS, period = TOTP_PERIOD_S): string => hotp(base32Decode(secretBase32), stepAt(nowMs, period), digits);

/** Comparaison à temps constant de deux chaînes de même nature. */
function sameCode(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Ce que la personne a saisi, sans espace ni tiret (« 123 456 » et « 123-456 » sont acceptés). */
export const normalizeCode = (raw: string): string => raw.replace(/[\s-]/g, "");
export const looksLikeTotpCode = (raw: string): boolean => /^\d{6}$/.test(normalizeCode(raw));

/**
 * Vérifie un code TOTP dans la fenêtre ±`window` pas. Retourne le pas qui correspond, ou null.
 * `lastUsedStep` : dernier pas déjà accepté pour ce secret. Un pas inférieur ou égal est refusé : un code ne sert qu'une fois (anti-rejeu),
 * et un code plus ancien que le dernier accepté ne redevient pas valable. Tous les pas de la fenêtre sont calculés, sans sortie anticipée.
 */
export function verifyTotp(secretBase32: string, rawCode: string, opts: { nowMs?: number; window?: number; lastUsedStep?: number | null } = {}): number | null {
  const code = normalizeCode(rawCode);
  if (!/^\d{6}$/.test(code)) return null;
  const secret = base32Decode(secretBase32), now = stepAt(opts.nowMs), w = opts.window ?? TOTP_WINDOW, last = opts.lastUsedStep ?? -1;
  let found: number | null = null;
  for (let s = now - w; s <= now + w; s++) {
    if (s < 0) continue;
    if (sameCode(hotp(secret, s), code) && s > last && (found === null || s > found)) found = s;
  }
  return found;
}

/** URI `otpauth://` lue par les applications d'authentification (format Google Authenticator, « Key URI Format »). */
export function otpauthUri(o: { secret: string; account: string; issuer: string }): string {
  const label = `${encodeURIComponent(o.issuer)}:${encodeURIComponent(o.account)}`;
  const q = new URLSearchParams({ secret: o.secret, issuer: o.issuer, algorithm: "SHA1", digits: String(TOTP_DIGITS), period: String(TOTP_PERIOD_S) });
  return `otpauth://totp/${label}?${q.toString()}`;
}

/** Secret affiché pour une saisie manuelle : groupes de quatre lettres, plus faciles à recopier. */
export const groupSecret = (secret: string): string => secret.replace(/(.{4})(?=.)/g, "$1 ");
