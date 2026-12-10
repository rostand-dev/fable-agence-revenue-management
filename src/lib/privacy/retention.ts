/**
 * Durées de conservation des données personnelles (US-123, décision de la propriétaire du 10/12/2026). Module pur : aucun accès base.
 *
 *  - l'identité du voyageur est pseudonymisée 3 ans après la date de départ du séjour ; montants, dates, nuits et canal sont conservés ;
 *  - un compte supprimé est purgé définitivement 30 jours après la demande (délai de grâce pendant lequel on peut annuler).
 *
 * Source des chiffres : docs/rgpd/politique-de-conservation.md. Les deux constantes ci-dessous sont la seule définition dans le code.
 */
import type { ISODate } from "../dates";

export const TRAVELLER_RETENTION_YEARS = 3;
export const ACCOUNT_DELETION_GRACE_DAYS = 30;
const DAY_MS = 86_400_000;

const iso = (y: number, m: number, d: number) => `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const parts = (d: ISODate): [number, number, number] => { const [y, m, day] = d.slice(0, 10).split("-").map(Number); return [y, m, day]; };

/**
 * Premier jour où l'identité d'un séjour parti le `checkOut` doit être pseudonymisée : trois ans plus tard, jamais avant.
 * Un départ le 29 février donne le 1er mars (l'année cible n'a pas de 29 février) : on n'avance jamais l'échéance.
 */
export function pseudonymizationDue(checkOut: ISODate, years = TRAVELLER_RETENTION_YEARS): ISODate {
  const [y, m, d] = parts(checkOut), target = y + years;
  if (d <= lastDay(target, m)) return iso(target, m, d);
  return m === 12 ? iso(target + 1, 1, 1) : iso(target, m + 1, 1);
}

/**
 * Dernier départ de séjour dont l'identité est à pseudonymiser aujourd'hui (`checkOut <= cutoff`).
 * Cohérent avec `pseudonymizationDue` : un séjour est à traiter si et seulement si son échéance est atteinte.
 */
export function retentionCutoff(today: ISODate, years = TRAVELLER_RETENTION_YEARS): ISODate {
  const [y, m, d] = parts(today);
  return iso(y - years, m, Math.min(d, lastDay(y - years, m)));
}

export const isPastRetention = (checkOut: ISODate, today: ISODate): boolean => pseudonymizationDue(checkOut) <= today;

/** Date de purge définitive d'un compte dont la suppression est demandée à `requestedAt`. */
export const accountPurgeAt = (requestedAt: Date, graceDays = ACCOUNT_DELETION_GRACE_DAYS): Date => new Date(+requestedAt + graceDays * DAY_MS);

/** Jours restants (arrondi au-dessus) avant la purge, jamais négatif. */
export const daysUntilPurge = (purgeAt: Date, now: Date): number => Math.max(0, Math.ceil((+purgeAt - +now) / DAY_MS));

export type RetentionMode = "report" | "active";
/**
 * RETENTION_MODE : « report » (défaut) ne pseudonymise rien et dresse le rapport ; « active » pseudonymise réellement l'identité des voyageurs. N'agit PAS sur la purge d'un compte dont la suppression
 * est demandée par la personne : elle a lieu à l'échéance dans les deux modes.
 * Absente, vide ou inconnue : rapport seul. Une valeur inconnue est signalée (`invalid`) pour être consignée, jamais interprétée comme une activation.
 */
export function retentionMode(raw: string | undefined = process.env.RETENTION_MODE): { mode: RetentionMode; invalid: boolean } {
  const v = (raw ?? "").trim().toLowerCase();
  if (v === "active") return { mode: "active", invalid: false };
  if (v === "" || v === "report") return { mode: "report", invalid: false };
  return { mode: "report", invalid: true };
}
