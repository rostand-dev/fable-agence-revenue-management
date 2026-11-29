/**
 * Relevés des plateformes (US-054). Un relevé est lu réservation par réservation ; aucune donnée de voyageur ni bancaire n'est retenue
 * (seulement référence de réservation, nom de l'annonce, dates, statut et montants).
 */
import type { ISODate } from "../dates";

export type StatementChannel = "AIRBNB" | "BOOKING";

export type StatementLine = {
  channel: StatementChannel;
  /** Code de confirmation Airbnb ou numéro de réservation Booking.com. */
  reference: string;
  /** Nom de l'annonce (Airbnb) ; null si le relevé ne le donne pas. */
  listing: string | null;
  checkIn: ISODate | null;
  checkOut: ISODate | null;
  cancelled: boolean;
  /** Montant avant retenues : « Revenus bruts » (Airbnb), « Montant » (Booking, taxe de séjour comprise). */
  amountCents: number | null;
  /** Commission retenue, en valeur positive. */
  commissionCents: number | null;
  /** Frais de paiement retenus, en valeur positive. */
  paymentFeeCents: number | null;
  /** Taxe de séjour retenue sur ce versement par la plateforme (positive) ; null si le relevé n'a pas cette colonne pour la ligne. */
  taxWithheldCents: number | null;
  /** Somme versée à l'hôte pour la réservation, régularisations comprises. */
  payoutCents: number | null;
  /** Régularisations incluses dans le versement (signées). */
  adjustments: { label: string; cents: number }[];
  /** Raisons pour lesquelles la ligne ne peut pas être comparée. Vide = comparable. */
  issues: string[];
};

export type Statement = {
  channel: StatementChannel;
  lines: StatementLine[];
  /** Lignes du fichier écartées volontairement (versements, dédommagements), par motif. */
  ignored: Record<string, number>;
};

export class StatementError extends Error {}
