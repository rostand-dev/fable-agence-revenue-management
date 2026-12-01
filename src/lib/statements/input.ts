/** Montant en euros saisi à la main (« 12,34 », « 12.34 », « 1 234,50 € ») → centimes ; null si ce n'est pas un montant positif à 2 décimales au plus. Module pur. */
export function parseAmountCents(text: string): number | null {
  const t = text.replace(/[\s\u00a0\u202f€]/g, "").replace(",", ".");
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(t)) return null;
  return Math.round(Number(t) * 100);
}
