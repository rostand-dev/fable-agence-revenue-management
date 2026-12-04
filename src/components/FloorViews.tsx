import { contributionBasis, type CostAnswers } from "@/lib/engine/costs";
import { floorBreakdown, priceLabsEquivalentCents, type MinPriceCheck } from "@/lib/engine/economics";
import { CHANNEL_LABEL, type Channel, type EconomicModel } from "@/lib/engine/types";
import { euro } from "@/lib/format";
import { Term } from "./Term";

/** Légende commune : les trois mots qui qualifient un montant (Net, Affiché, PriceLabs). */
export function AmountLegend() {
  return (
    <div className="kpi-note" data-testid="amount-legend" style={{ margin: "0 0 10px" }}>
      <strong style={{ color: "var(--ink)" }}>Net</strong> : ce qu&apos;il vous reste après commission, ménage et coûts de la nuit. <strong style={{ color: "var(--ink)" }}>Affiché</strong> : le prix que voit le voyageur par nuit, <Term id="majoration">majoration SuperHote</Term> comprise, hors ménage et taxe. <strong style={{ color: "var(--ink)" }}>PriceLabs</strong> : ce même prix avant majoration, arrondi à l&apos;euro supérieur.
    </div>
  );
}

/** « Voir le calcul » : du prix affiché au net par nuit, ligne à ligne. Fermé par défaut. */
export function FloorCalc({ model, channel, nights = 2, kind }: { model: EconomicModel; channel: Channel; nights?: number; kind: "hard" | "strategy" }) {
  const target = kind === "hard" ? model.hardContributionPerNightCents : (model.strategyContributionPerNightCents ?? model.hardContributionPerNightCents);
  if (target === null) return null;
  const b = floorBreakdown(model, channel, nights, target);
  return (
    <details className="calc" data-testid={`calc-${channel}-${kind}`} style={{ marginTop: 6 }}>
      <summary style={{ cursor: "pointer", minHeight: 44, display: "flex", alignItems: "center", gap: 6, fontSize: 13 }}><span aria-hidden="true">▸</span>Voir le calcul · {CHANNEL_LABEL[channel]}, {nights} nuits</summary>
      <dl>
        <div><dt>Prix affiché par nuit</dt><dd>{euro(b.displayedCents)}</dd></div>
        <div><dt>− Commission {CHANNEL_LABEL[channel]}</dt><dd>{euro(b.commissionCents)}</dd></div>
        {b.paymentFeeCents > 0 && <div><dt>− Frais de paiement</dt><dd>{euro(b.paymentFeeCents)}</dd></div>}
        <div><dt>{b.stayCostPerNightCents >= 0 ? "− Ménage et linge non récupérés, par nuit" : "+ Marge du ménage, par nuit"}</dt><dd>{euro(Math.abs(b.stayCostPerNightCents))}</dd></div>
        {b.nightlyCostCents > 0 && <div><dt>− Coût d&apos;une nuit occupée</dt><dd>{euro(b.nightlyCostCents)}</dd></div>}
        <div><dt><strong>= Net par nuit</strong></dt><dd><strong>{euro(b.netCents)}</strong></dd></div>
      </dl>
    </details>
  );
}

/** Le minimum PriceLabs, majoré canal par canal, protège-t-il le plancher absolu ? Trois états : ok, bas, majoration inconnue. */
export function MinPriceCard({ check, minPriceCents }: { check: MinPriceCheck; minPriceCents: number }) {
  const unknown = check.rows.filter((r) => r.state === "unknown");
  return (
    <div className="block block-comparaisons" data-testid="minprice-card" data-state={check.low ? "low" : unknown.length ? "unknown" : "ok"} style={{ marginBottom: 10 }}>
      <h3>Face à votre prix minimum PriceLabs</h3>
      <p className="muted" style={{ margin: "6px 0 8px" }}>Votre minimum PriceLabs est de {euro(minPriceCents)}, avant majoration SuperHote. Pour un séjour de 2 nuits, voici ce que le voyageur verrait au plus bas sur chaque canal :</p>
      <dl>
        {check.rows.map((r) => (
          <div key={r.channel} className="is-long">
            <dt>{CHANNEL_LABEL[r.channel]}{r.markupPct !== null ? ` · majoration ${r.markupPct} %` : ""}</dt>
            <dd>{r.markedUpCents === null ? "majoration inconnue" : `${euro(r.markedUpCents)} affiché, ${r.state === "ok" ? `${euro(r.gapCents!)} au-dessus du` : `${euro(-r.gapCents!)} sous le`} plancher (${euro(r.floorCents)})`}</dd>
          </div>
        ))}
      </dl>
      {check.low && check.advisedCents !== null && <p className="muted" role="note" style={{ margin: "8px 0 0" }}>Relevez votre minimum PriceLabs à au moins <strong style={{ color: "var(--ink)" }}>{euro(check.advisedCents)}</strong> : sinon PriceLabs peut publier un prix que l&apos;auditeur refusera.</p>}
      {!check.low && check.advisedCents !== null && !unknown.length && <p className="muted" style={{ margin: "8px 0 0" }}>Votre minimum protège le plancher sur chaque canal.</p>}
      {unknown.length > 0 && <p className="muted" role="note" style={{ margin: "8px 0 0" }}>Majoration inconnue sur {unknown.map((r) => CHANNEL_LABEL[r.channel]).join(", ")} : comparaison impossible. Renseignez-la dans la fiche du logement{check.advisedCents !== null ? `. Minimum conseillé sur les autres canaux : ${euro(check.advisedCents)}` : ""}.</p>}
    </div>
  );
}

/** « soit X € dans PriceLabs » sous un plancher exprimé en prix vendu ; majoration inconnue = signalée, jamais inventée. Rien si le plancher n'est pas calculable. */
export function PlEq({ cents, markupPct }: { cents: number; markupPct: number | null | undefined }) {
  if (!Number.isFinite(cents)) return null;
  const r = priceLabsEquivalentCents(cents, markupPct);
  return <span className="kpi-note" data-testid="pl-eq" style={{ display: "block", fontFamily: "var(--font)", textAlign: "inherit", color: "var(--quiet)" }}>{r === null ? "majoration inconnue : équivalent PriceLabs non calculable" : `soit ${euro(r)} dans PriceLabs si aucune remise n'est appliquée`}</span>;
}

/** Phrase « le plus élevé des deux » du plancher stratégique ; null si les réponses ne permettent pas de la dire. Fonction pure, testée. */
export function basisSentence(answers: CostAnswers | null | undefined): string | null {
  if (!answers) return null;
  const b = contributionBasis(answers);
  if (b.binding === null || b.fixedPerNightCents === null) return null;
  const fixed = euro(b.fixedPerNightCents);
  if (answers.hardMode === "none") return `Vous n'avez pas fixé de seuil de dérangement : le plancher absolu reprend vos charges fixes par nuit vendue (${fixed}), il est égal au plancher stratégique.`;
  if (b.hardCents === null) return null;
  const hard = euro(b.hardCents);
  return b.binding === "hard" ? `Le plancher stratégique suit votre seuil de dérangement (${hard}), plus élevé que vos charges fixes par nuit vendue (${fixed}).`
    : b.binding === "fixed" ? `Le plancher stratégique suit vos charges fixes par nuit vendue (${fixed}), plus élevées que votre seuil de dérangement (${hard}).`
    : `Votre seuil de dérangement et vos charges fixes par nuit vendue sont égaux (${hard}).`;
}
