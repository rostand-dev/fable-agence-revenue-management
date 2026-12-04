"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useRef, useState, useTransition } from "react";
import { saveCostsAction } from "@/app/actions/costs";
import { contributionBasis, fixedMonthly, modelFromAnswers, parseNum, touristTaxPct, touristTaxPctByChannel, variablePerNight, withTaxMeasure, type CostAnswers } from "@/lib/engine/costs";
import { breakEvenNights, breakEvenPriceCents, hardFloorCents, minPriceCheck, priceLabsEquivalentCents, missingEconomics, NIGHTS_PER_MONTH, strategyFloorCents } from "@/lib/engine/economics";
import { CHANNEL_LABEL, type Channel, type EconomicModel } from "@/lib/engine/types";
import { euro } from "@/lib/format";
import { TOURIST_TAX_GAP_PTS, type ObservedCommission, type ObservedTouristTax } from "@/lib/integrations/superhote-map";
import { Avatar } from "./Avatar";
import { Icon } from "./Icon";
import { AmountLegend, FloorCalc, MinPriceCard } from "./FloorViews";
import { useDelayed, useFocusBack } from "./pending";
import { moveToTop } from "./StepTop";
import { navActive } from "@/lib/nav-progress";
import { isUnreachable, OFFLINE_ERROR, OFFLINE_TOAST } from "@/lib/network";
import { SLOW_AFTER_MS, SLOW_LABEL } from "@/lib/pending";
import { DEMO_READONLY_MESSAGE } from "@/lib/demo-mode";
import { dismissRetries, dismissToast, toast } from "@/lib/toasts";

export type CostHints = {
  ines: string;
  /** Taux relevés via PriceLabs (repli : la commission y est souvent absente) */
  observed: Record<string, { pct: number; n: number }>;
  /** Frais de paiement Booking.com relevés chez SuperHote (écart de versement), null = inconnus */
  observedFeeSh: { pct: number; n: number; from: string; to: string } | null;
  /** Taux relevés chez SuperHote, source de vérité, avec la période des séjours utilisés */
  observedSh: Record<string, ObservedCommission>;
  /** Part de taxe de séjour mesurée par canal chez SuperHote (séjours de l'année), facultative */
  observedTax?: Record<string, ObservedTouristTax>;
  nightsSold: number | null; monthsCovered: number | null; avgStay: number | null;
  minPriceCents: number | null;
  /** Majoration SuperHote par canal, en % (null = inconnue). Sert à convertir un prix affiché en prix PriceLabs. */
  markups?: Partial<Record<Channel, number | null>>;
};
const STEPS = ["Commissions", "Taxe de séjour", "Ménage et linge", "Coût d'une nuit", "Dérangement", "Charges fixes", "Objectif", "Résultat"];
const LAST = STEPS.length - 1;
const frDate = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
/** Suggestion de commission : SuperHote d'abord (avec sa période), sinon PriceLabs signalé comme plus approximatif. */
function commissionSuggest(sh: CostHints["observedSh"][string] | undefined, pl: CostHints["observed"][string] | undefined): { label: string; value: string } | undefined {
  const plural = (n: number) => `réservation${n > 1 ? "s" : ""}`;
  if (sh?.previous) return { label: `Reprendre ${fr(sh.pct, 1)} % — barème actuel, relevé sur ${sh.n} ${plural(sh.n)} SuperHote depuis le ${frDate(sh.from)}`, value: fr(sh.pct, 1) };
  if (sh) return { label: `Reprendre ${fr(sh.pct, 1)} % — relevé sur ${sh.n} ${plural(sh.n)} SuperHote, séjours du ${frDate(sh.from)} au ${frDate(sh.to)}`, value: fr(sh.pct, 1) };
  if (pl) return { label: `Reprendre ${fr(pl.pct, 1)} % — relevé sur ${pl.n} ${plural(pl.n)} via PriceLabs (moins fiable que SuperHote)`, value: fr(pl.pct, 1) };
  return undefined;
}
const fr = (x: number, d = 2) => (Math.round(x * 10 ** d) / 10 ** d).toString().replace(".", ",");

/* Champs définis hors du composant : redéfinis à chaque rendu, ils feraient perdre le curseur à chaque frappe. */
type WizCtx = { a: CostAnswers; set: (k: keyof CostAnswers, v: string) => void; prov: string[]; toggle: (k: string) => void; ines: string };
const Ctx = createContext<WizCtx>(null as any);
const PROV_STYLE: React.CSSProperties = { display: "inline-flex", alignItems: "center", gap: 8, fontSize: 13, color: "var(--quiet)", minHeight: 32, cursor: "pointer" };

function Field({ k, label, unit, help, provKey, suggest }: { k: keyof CostAnswers; label: string; unit: string; help?: string; provKey?: string; suggest?: { label: string; value: string } }) {
  const { a, set, prov, toggle } = useContext(Ctx);
  return (
    <div className="field">
      <label htmlFor={k}>{label} <span className="muted">({unit})</span></label>
      <input id={k} type="text" inputMode="decimal" value={(a[k] as string) ?? ""} onChange={(e) => set(k, e.target.value)} placeholder="je ne sais pas encore" aria-describedby={help ? k + "-h" : undefined} />
      {help && <span className="help" id={k + "-h"}>{help}</span>}
      {suggest && (a[k] ?? "") !== suggest.value && <button type="button" className="btn btn-ghost btn-sm" style={{ justifySelf: "start", whiteSpace: "normal", textAlign: "left", height: "auto", padding: "8px 12px" }} onClick={() => set(k, suggest.value)}><Icon name="check" />{suggest.label}</button>}
      {provKey && <label style={PROV_STYLE}><input type="checkbox" checked={prov.includes(provKey)} onChange={() => toggle(provKey)} style={{ width: 16, height: 16, accentColor: "var(--blue-core)" }} />C'est une estimation provisoire, à confirmer</label>}
    </div>
  );
}
function Say({ children }: { children: React.ReactNode }) {
  const { ines } = useContext(Ctx);
  return (
    <div style={{ display: "flex", gap: 12, alignItems: "flex-start", marginBottom: 18 }}>
      <Avatar agent="onboarding" size={44} />
      <div className="talk-bubble" style={{ maxWidth: "none" }}><span className="talk-who" style={{ display: "block", marginBottom: 4 }}>{ines}</span>{children}</div>
    </div>
  );
}
function Choice({ field, value, label, note }: { field: "linenMode" | "taxMode" | "nightMode"; value: string; label: string; note: string }) {
  const { a, set } = useContext(Ctx);
  const on = (a[field] ?? "") === value;
  return (
    <label className={`option${on ? " is-selected" : ""}`} style={{ cursor: "pointer", gridTemplateColumns: "auto minmax(0,1fr)", alignItems: "start", columnGap: 12 }}>
      <input type="radio" name={field} checked={on} onChange={() => set(field, value)} style={{ marginTop: 3 }} />
      <span><strong style={{ fontSize: 14.5 }}>{label}</strong><br /><span className="muted">{note}</span></span>
    </label>
  );
}

/** Seuil de rentabilité : combien de nuits à quel prix pour couvrir les charges du mois. Objectif de pilotage mensuel, jamais un plancher par nuit. */
function BreakEven({ model, fixed, nightsM, avgStay, rentCounted }: { model: EconomicModel; fixed: number; nightsM: number | null; avgStay: number | null; rentCounted: boolean }) {
  const STAYS = [2, 7, 28];
  const [stay, setStay] = useState(avgStay ? STAYS.reduce((b, x) => (Math.abs(x - avgStay) < Math.abs(b - avgStay) ? x : b), STAYS[0]) : 2);
  const [soldTxt, setSoldTxt] = useState(nightsM ? String(Math.round(nightsM)) : "");
  const [priceTxt, setPriceTxt] = useState("");
  const channels = Object.keys(model.channels) as Channel[];
  const fixedCents = Math.round(fixed * 100);
  const sold = parseNum(soldTxt), price = parseNum(priceTxt);
  const soldOk = sold !== null && sold >= 1 && sold <= NIGHTS_PER_MONTH;
  const safe = <T,>(f: () => T): T | null => { try { return f(); } catch { return null; } };
  return (
    <section aria-labelledby="be-h" style={{ marginTop: 22 }}>
      <h2 className="fn-h2" id="be-h">Votre seuil de rentabilité</h2>
      <p className="section-note" style={{ margin: "0 0 12px" }}>Pour couvrir {fr(fixed)} € de charges par mois{rentCounted ? ", loyer ou crédit compris" : ", hors loyer et crédit"}. C'est un objectif du mois pour savoir où vous en êtes. Il ne sert pas à baisser un prix : un logement déjà disponible reste proposé à son bon prix.</p>
      <div className="filters" role="group" aria-label="Durée de séjour">
        {STAYS.map((n) => <button key={n} type="button" className="chip" aria-pressed={stay === n} onClick={() => setStay(n)}>Séjour de {n} nuits</button>)}
      </div>
      <div className="form-grid" style={{ marginTop: 12 }}>
        <div className="field">
          <label htmlFor="be-sold">Nuits vendues par mois <span className="muted">(nuits)</span></label>
          <input id="be-sold" type="text" inputMode="decimal" value={soldTxt} onChange={(e) => setSoldTxt(e.target.value)} placeholder="par exemple 15" aria-describedby="be-sold-h" />
          <span className="help" id="be-sold-h" role={soldTxt.trim() !== "" && !soldOk ? "alert" : undefined}>{soldTxt.trim() !== "" && !soldOk ? `Indiquez un nombre de nuits entre 1 et ${NIGHTS_PER_MONTH} (mois moyen de ${NIGHTS_PER_MONTH} nuits).` : `Pour connaître le prix minimum de la nuit. Entre 1 et ${NIGHTS_PER_MONTH} (mois moyen de ${NIGHTS_PER_MONTH} nuits).`}</span>
        </div>
        <div className="field">
          <label htmlFor="be-price">Prix moyen d'une nuit vendue <span className="muted">(€, hors ménage et taxe de séjour, avant commission)</span></label>
          <input id="be-price" type="text" inputMode="decimal" value={priceTxt} onChange={(e) => setPriceTxt(e.target.value)} placeholder="par exemple 110" aria-describedby="be-price-h" />
          <span className="help" id="be-price-h" role={priceTxt.trim() !== "" && (price === null || price <= 0) ? "alert" : undefined}>{priceTxt.trim() !== "" && (price === null || price <= 0) ? "Indiquez un prix en euros, supérieur à 0." : "Pour connaître le nombre de nuits à vendre dans le mois."}</span>
        </div>
      </div>
      <div aria-live="polite">
      {channels.map((c) => {
        const minPrice = soldOk ? safe(() => breakEvenPriceCents(model, c, stay, Math.round(sold!), fixedCents)) : null;
        const need = price !== null && price > 0 ? safe(() => breakEvenNights(model, c, stay, Math.round(price * 100), fixedCents)) : undefined;
        return (
          <div className="block block-faits" key={c} style={{ marginTop: 10 }}>
            <h3>{CHANNEL_LABEL[c]} · séjour de {stay} nuits</h3>
            <dl>
              <div><dt>{soldOk ? `Prix minimum à ${Math.round(sold!)} nuits vendues par mois` : "Prix minimum de la nuit"}</dt><dd>{minPrice === null ? "à renseigner" : euro(minPrice)}</dd></div>
              <div><dt>{price !== null && price > 0 ? `Nuits à vendre à ${euro(Math.round(price * 100))}` : "Nuits à vendre par mois"}</dt><dd>{price === null || price <= 0 ? "à renseigner" : need === null || need === undefined ? "impossible : la nuit ne laisse rien à ce prix" : need === 0 ? "aucune : pas de charge à couvrir" : need > NIGHTS_PER_MONTH ? `${need} nuits : plus que les ${NIGHTS_PER_MONTH} d'un mois` : `${need} nuit${need > 1 ? "s" : ""} sur ${NIGHTS_PER_MONTH}`}</dd></div>
            </dl>
          </div>
        );
      })}
      </div>
    </section>
  );
}

/** Suggestion de taux de taxe mesuré pour un canal. */
const taxSuggest = (o: ObservedTouristTax | undefined) => o ? { label: `Reprendre ${fr(o.pct, 1)} % — mesuré sur ${o.n} séjour${o.n > 1 ? "s" : ""} SuperHote, du ${frDate(o.from)} au ${frDate(o.to)}`, value: fr(o.pct, 1) } : undefined;

/**
 * `doneHref` : où aller après validation (par défaut la fiche, onglet Économie).
 * `quitHref` : dans le parcours de création, le bouton « Enregistrer et quitter » de l'en-tête soumet le formulaire `funnel-form` rendu ici.
 */
export function CostWizard({ propertyId, propertyName, initial, hints, startAt, doneHref, quitHref }: { propertyId: string; propertyName: string; initial: CostAnswers; hints: CostHints; startAt: number; doneHref?: string; quitHref?: string }) {
  const [a, setA] = useState<CostAnswers>({ nightMode: "calc", linenMode: "", taxMode: "calc", provisional: [], ...initial });
  const [step, setStep] = useState(startAt);
  // étape 2 affichée : la mesure d'Inès est proposée (voir `withTaxMeasure`)
  useEffect(() => { if (step === 1) setA((s) => withTaxMeasure(s, hints.observedTax)); }, [step, hints.observedTax]);
  // chaque changement de question ramène en haut, focus sur « Étape X sur 8 » (pas au premier affichage)
  const here = useRef<HTMLParagraphElement>(null), firstStep = useRef(true);
  useEffect(() => { if (firstStep.current) { firstStep.current = false; return; } moveToTop(here.current); }, [step]);
  // refus d'enregistrement : affiché jusqu'à la saisie suivante ; la réussite s'annonce par une notification
  const [msg, setMsg] = useState<{ error: string; offline?: boolean } | null>(null);
  const [pending, start] = useTransition();
  // « en cours » ne concerne que le bouton cliqué ; le reste de l'assistant est seulement verrouillé, sans changer d'aspect les 300 premières ms
  const [asked, setAsked] = useState<"next" | "final" | "later" | "quit">("next");
  const shown = useDelayed(pending), slow = useDelayed(pending, SLOW_AFTER_MS);
  const waitLabel = (label = "Enregistrement…") => (slow ? SLOW_LABEL : label);
  const body = useRef<HTMLDivElement>(null);
  const keepFocus = useFocusBack(pending);
  const running = (k: typeof asked) => pending && asked === k;
  const router = useRouter();
  const go = (i: number) => { withdraw(); setMsg(null); setStep(i); };
  const set = (k: keyof CostAnswers, v: string) => { withdraw(); setMsg(null); setA((s) => ({ ...s, [k]: v })); };
  const prov = a.provisional ?? [];
  const toggle = (k: string) => (withdraw(), setMsg(null), setA((s) => ({ ...s, provisional: prov.includes(k) ? prov.filter((x) => x !== k) : [...prov, k] })));

  const model = modelFromAnswers(a);
  const miss = missingEconomics(model);
  const channels = Object.keys(model.channels) as Channel[];
  const v = variablePerNight(a), fixed = fixedMonthly(a), nightsM = parseNum(a.nightsMonth);
  const basis = contributionBasis(a);
  const minCheck = miss.length === 0 && hints.minPriceCents !== null && hints.minPriceCents > 0 && channels.length > 0 ? minPriceCheck(model, hints.markups, hints.minPriceCents) : null;
  const monthly = hints.nightsSold !== null && hints.monthsCovered ? Math.round(hints.nightsSold / hints.monthsCovered) : null;

  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  // « Réessayer » rejoue le dernier enregistrement ; la proposition tombe dès que la saisie ou la question change, ou que la page est quittée
  const offered = useRef(0);
  const withdraw = () => dismissToast(offered.current);
  useEffect(() => () => dismissToast(offered.current), []);
  const save = (final: boolean, then?: () => void, resumeAt = step) => {
    const again = () => { if (alive.current) latest.current(final, then, resumeAt); };
    dismissRetries();
    keepFocus(body.current);
    start(async () => {
      setMsg(null);
      let r: Awaited<ReturnType<typeof saveCostsAction>>;
      try { r = await saveCostsAction(propertyId, a, final, resumeAt); }
      catch (e) {
        if (e instanceof Error && e.message === DEMO_READONLY_MESSAGE) return setMsg({ error: e.message });
        if (!isUnreachable(e)) throw e;
        if (!alive.current || navActive()) toast({ kind: "error", text: OFFLINE_TOAST });
        else offered.current = toast({ kind: "error", text: OFFLINE_TOAST, action: { label: "Réessayer", run: again }, retry: true });
        return setMsg({ error: OFFLINE_ERROR, offline: true });
      }
      // la personne est partie pendant l'envoi : le résultat s'annonce, et on ne la ramène nulle part
      const away = !alive.current || navActive();
      if (r.error) { if (away) toast({ kind: "error", text: r.error }); return setMsg({ error: r.error }); }
      if (r.done && !away) return router.push(doneHref ?? `/logements/${propertyId}?tab=economie`);
      if (then && !away) then(); else toast({ text: r.done ? "Coûts enregistrés." : "Réponses enregistrées : reprise possible à cette étape." });
    });
  };

  const latest = useRef(save);
  latest.current = save;

  const tax = touristTaxPct(a);
  const taxByCh = touristTaxPctByChannel(a);
  const taxObs = (["AIRBNB", "BOOKING"] as const).filter((c) => hints.observedTax?.[c]).map((c) => [c, hints.observedTax![c]] as [string, ObservedTouristTax]);
  // canal sans aucune taxe alors que l'autre en a : taxe absente de l'API plutôt que vraiment nulle (alerte dédiée, pas d'écart affiché)
  const untaxed = taxObs.filter(([, o]) => o.pct === 0).map(([c]) => c);
  const taxGap = hints.observedTax?.AIRBNB && hints.observedTax?.BOOKING && untaxed.length !== 1 ? Math.abs(hints.observedTax.AIRBNB.pct - hints.observedTax.BOOKING.pct) : null;
  const taxTooHigh = [a.taxAirbnb, a.taxBooking, a.taxPct].some((x) => (parseNum(x) ?? 0) >= 50);
  return (
    <Ctx.Provider value={{ a, set, prov, toggle, ines: hints.ines }}>
    {quitHref && <form id="funnel-form" hidden data-pending={pending ? "" : undefined} onSubmit={(e) => { e.preventDefault(); if (pending) return; setAsked("quit"); save(false, () => router.push(quitHref)); }} />}
    <div className="dcols">
      <div ref={body} aria-busy={pending || undefined}>
        <fieldset className="form-lock" disabled={pending} data-hold={pending && !shown ? "" : undefined}>
        <nav className="wiz-steps" aria-label="Étapes du parcours">
          <p className="wiz-here" ref={here}><span className="mono">Étape {step + 1} sur {STEPS.length}</span> · <strong>{STEPS[step]}</strong></p>
          <ol>
            {STEPS.map((s, i) => (
              <li key={s}><button type="button" className={i < step ? "is-done" : i === step ? "is-here" : ""} aria-current={i === step ? "step" : undefined} aria-label={`Étape ${i + 1} : ${s}`} title={s} onClick={() => go(i)}>{i < step ? <Icon name="check" /> : i + 1}</button></li>
            ))}
          </ol>
        </nav>

        {step === 0 && (<>
          <Say>Commençons par ce que les plateformes prélèvent sur chaque réservation. {Object.keys(hints.observedSh).length + Object.keys(hints.observed).length ? "J'ai relevé les taux réellement appliqués sur vos réservations : reprenez-les s'ils vous semblent justes." : "Vous les trouvez sur vos relevés de versement."}</Say>
          <div className="form-grid">
            <Field k="airbnbPct" label="Commission Airbnb" unit="%" provKey="airbnbPct" help="Frais de service prélevés sur l'hôte." suggest={commissionSuggest(hints.observedSh.AIRBNB, hints.observed.AIRBNB)} />
            <Field k="bookingPct" label="Commission Booking.com" unit="%" provKey="bookingPct" suggest={commissionSuggest(hints.observedSh.BOOKING, hints.observed.BOOKING)} />
            <Field k="bookingFeePct" label="Frais de paiement Booking.com" unit="%" help="Seulement si Booking.com encaisse pour vous. Sinon, laissez vide." suggest={hints.observedFeeSh ? { label: `Reprendre ${fr(hints.observedFeeSh.pct, 1)} % — écart de versement relevé sur ${hints.observedFeeSh.n} réservation${hints.observedFeeSh.n > 1 ? "s" : ""} Booking.com SuperHote, séjours du ${frDate(hints.observedFeeSh.from)} au ${frDate(hints.observedFeeSh.to)}`, value: fr(hints.observedFeeSh.pct, 1) } : undefined} />
          </div>
          {Object.entries(hints.observedSh).filter(([, v]) => v.previous).map(([ch, v]) => <p key={`${ch}-prev`} className="kpi-note">{CHANNEL_LABEL[ch as Channel] ?? ch} a changé de barème : {v.previous!.n} réservation{v.previous!.n > 1 ? "s" : ""} à l'ancien taux ({fr(v.previous!.pct, 1)} %, séjours du {frDate(v.previous!.from)} au {frDate(v.previous!.to)}) ne {v.previous!.n > 1 ? "sont" : "est"} plus représentative{v.previous!.n > 1 ? "s" : ""} et {v.previous!.n > 1 ? "sont écartées" : "est écartée"}.</p>)}
          {Object.entries(hints.observedSh).filter(([, v]) => v.excluded > 0).map(([ch, v]) => <p key={ch} className="kpi-note">{CHANNEL_LABEL[ch as Channel] ?? ch} : {v.excluded} réservation{v.excluded > 1 ? "s" : ""} SuperHote écartée{v.excluded > 1 ? "s" : ""} du calcul, car {v.excluded > 1 ? "leur" : "son"} taux serait invraisemblable (plus de 40 %).</p>)}
          {hints.observedSh.BOOKING ? <p className="kpi-note">Le taux SuperHote de Booking.com est la commission seule : les frais de paiement sont relevés à part, dans leur champ.</p> : hints.observed.BOOKING && <p className="kpi-note">Le taux relevé via PriceLabs sur Booking.com peut déjà contenir les frais de paiement : dans ce cas, laissez le champ « frais de paiement » vide.</p>}
        </>)}

        {step === 1 && (<>
          {taxObs.length ? (
            <Say>Le montant que votre logiciel de réservation me transmet est ce que paie le voyageur, taxe de séjour comprise. Or cette taxe est collectée puis reversée à la commune : ce n'est pas un revenu. J'ai relu vos réservations SuperHote de l'année et mesuré sa part sur chaque plateforme. Le tarif de la commune est fixe, mais sa part varie selon les voyageurs : elle est due par adulte et par nuit, et plafonnée.</Say>
          ) : (
            <Say>Le montant que votre logiciel de réservation me transmet est ce que paie le voyageur, taxe de séjour comprise. Or cette taxe est collectée puis reversée à la commune : ce n'est pas un revenu. Dites-moi quelle part elle représente, pour que je ne gonfle pas vos chiffres.</Say>
          )}
          {taxObs.length > 0 && (
            <div className="block block-faits" style={{ marginBottom: 14 }}>
              <h3>Part de taxe de séjour mesurée</h3>
              <dl>
                {taxObs.map(([ch, o]) => <div key={ch}><dt>{CHANNEL_LABEL[ch as Channel] ?? ch} · {o.n} séjour{o.n > 1 ? "s" : ""}, du {frDate(o.from)} au {frDate(o.to)}</dt><dd>{fr(o.pct, 1)} %</dd></div>)}
              </dl>
            </div>
          )}
          {taxGap !== null && taxGap >= TOURIST_TAX_GAP_PTS && (
            <div className="banner banner-attention" role="note" style={{ marginBottom: 10 }}><Icon name="alert" /><div><p className="banner-title">Airbnb et Booking.com n'appliquent pas la même part : {fr(taxGap, 1)} point{taxGap >= 1.95 ? "s" : ""} d'écart</p><p className="banner-body">La règle de la commune est la même partout : vérifiez le paramétrage de la taxe sur chaque plateforme (classement de l'annonce, taux). L'écart peut aussi venir de voyageurs différents (plus d'enfants, prix au plafond).</p></div></div>
          )}
          {untaxed.length === 1 && (
            <div className="banner banner-attention" role="note" style={{ marginBottom: 10 }}><Icon name="alert" /><div><p className="banner-title">Aucune taxe de séjour lue sur {CHANNEL_LABEL[untaxed[0] as Channel] ?? untaxed[0]}</p><p className="banner-body">L'autre plateforme en a : vérifiez le paramétrage de la taxe sur {CHANNEL_LABEL[untaxed[0] as Channel] ?? untaxed[0]}, ou sa remontée par SuperHote. Je ne reprends pas ce 0 % : la plateforme prendra la part la plus haute.</p></div></div>
          )}
          {taxObs.filter(([, o]) => o.zeroTax > 0).map(([ch, o]) => (
            <div key={`${ch}-zero`} className="banner banner-attention" role="note" style={{ marginBottom: 10 }}><Icon name="alert" /><div><p className="banner-title">{o.zeroTax} séjour{o.zeroTax > 1 ? "s" : ""} {CHANNEL_LABEL[ch as Channel] ?? ch} sans taxe de séjour</p><p className="banner-body">Taxe sans doute ajoutée dans SuperHote sans remonter par son API : {o.zeroTax > 1 ? "ils sont écartés" : "il est écarté"} de la mesure. À confirmer d'après le relevé, dans Validations{quitHref ? ", une fois le logement créé" : ""}.{!quitHref && <> <Link href={`/logements/${propertyId}/validations`}>Ouvrir Validations</Link></>}</p></div></div>
          ))}
          <div className="options">
            {(taxObs.length > 0 || a.taxMode === "channels" || a.taxMode === "max") && (<>
              <Choice field="taxMode" value="channels" label="Un taux par plateforme (recommandé)" note="Chaque réservation garde la part de sa plateforme. Les réservations directes prennent la plus haute, par prudence." />
              <Choice field="taxMode" value="max" label="Un seul taux, le plus prudent" note="La plus haute des deux parts, pour toutes les plateformes : votre revenu net sera un peu sous-estimé sur l'autre." />
            </>)}
            <Choice field="taxMode" value="calc" label="Je la calcule avec mes statistiques" note="Dans SuperHote : Statistiques → Général, sur une année. Relevez « Taxes de séjour » et « Revenus bruts des réservations »." />
            <Choice field="taxMode" value="direct" label="Je connais le pourcentage" note="La part de la taxe dans le montant total payé par le voyageur." />
            <Choice field="taxMode" value="none" label="Aucune taxe de séjour n'est comprise dans mes montants" note="Je compte alors 0 % : c'est un zéro que vous déclarez." />
          </div>
          {(a.taxMode === "channels" || a.taxMode === "max") && <div className="form-grid" style={{ marginTop: 14 }}><Field k="taxAirbnb" label="Part de taxe sur Airbnb" unit="%" suggest={taxSuggest(hints.observedTax?.AIRBNB)} /><Field k="taxBooking" label="Part de taxe sur Booking.com" unit="%" suggest={taxSuggest(hints.observedTax?.BOOKING)} /></div>}
          {a.taxMode === "calc" && <div className="form-grid" style={{ marginTop: 14 }}><Field k="taxYear" label="Taxes de séjour sur l'année" unit="€" /><Field k="grossYear" label="Revenus bruts des réservations sur la même année" unit="€" help="Le total payé par les voyageurs." /></div>}
          {a.taxMode === "direct" && <div className="form-grid" style={{ marginTop: 14 }}><Field k="taxPct" label="Part de la taxe de séjour" unit="% du montant" /></div>}
          {taxTooHigh && <p className="help" role="alert" style={{ color: "var(--attention-ink)" }}>Une part de 50 % ou plus n'est pas plausible : elle serait ignorée. Vérifiez la valeur saisie.</p>}
          <p className="kpi-note">{tax === null ? "Sans réponse, je ne retire rien : votre revenu net affiché restera surestimé du montant de la taxe. Cette étape n'empêche pas de calculer les planchers." : taxByCh && Object.keys(taxByCh).length ? <>Parts retenues : {(Object.entries(taxByCh) as [Channel, number][]).map(([c, v], i) => <span key={c}>{i ? " · " : ""}{CHANNEL_LABEL[c]} <strong style={{ color: "var(--ink)" }}>{fr(v, 1)} %</strong></span>)} · autres réservations <strong style={{ color: "var(--ink)" }}>{fr(tax, 1)} %</strong>. Quand SuperHote fournit la taxe d'une réservation, je retire la taxe réelle ; ces parts servent sinon.</> : <>Part retenue : <strong style={{ color: "var(--ink)" }}>{fr(tax, 1)} %</strong> du montant de chaque réservation, retirée du revenu et de la base des commissions estimées{a.taxMode === "max" ? ", sur toutes les plateformes" : ""}.</>}</p>
        </>)}

        {step === 2 && (<>
          <Say>Maintenant, ce que coûte un séjour, quelle que soit sa durée : le ménage et le linge. C'est ce qui rend les séjours d'une nuit peu rentables.</Say>
          <div className="form-grid">
            <Field k="cleaningFee" label="Frais de ménage que vous facturez au voyageur" unit="€ par séjour" provKey="cleaningFee" help="Le montant affiché sur vos annonces. Écrivez 0 si vous n'en facturez pas." />
            <Field k="cleaningCost" label="Ce que le ménage vous coûte réellement" unit="€ par séjour" provKey="cleaningCost" help="La facture de votre prestataire, ou ce que vous estimez pour votre temps." />
          </div>
          <p className="gauge-label" style={{ margin: "20px 0 8px" }}>Et le linge ?</p>
          <div className="options">
            <Choice field="linenMode" value="included" label="Il est compris dans ma prestation de ménage" note="Je compte alors 0 € : c'est un zéro que vous déclarez, pas une valeur manquante." />
            <Choice field="linenMode" value="self" label="Je le lave moi-même" note="Comptez la lessive, l'eau et l'électricité d'une machine, plus un peu d'usure." />
            <Choice field="linenMode" value="service" label="Je le loue ou je le confie à un pressing" note="Reprenez le prix facturé par séjour." />
          </div>
          {(a.linenMode === "self" || a.linenMode === "service") && <div className="form-grid" style={{ marginTop: 14 }}><Field k="linenCost" label="Coût du linge" unit="€ par séjour" provKey="linenCost" /></div>}
        </>)}

        {step === 3 && (<>
          <Say>Combien vous coûte une nuit occupée de plus ? Chauffage, eau, électricité, café, savon. Difficile à chiffrer nuit par nuit : si ces dépenses figurent déjà dans vos charges du mois, dites-le simplement, je ne les compterai pas deux fois.</Say>
          <div className="filters" role="group" aria-label="Mode de saisie">
            <button type="button" className="chip" aria-pressed={a.nightMode === "included"} onClick={() => setA((s) => ({ ...s, nightMode: "included", provisional: (s.provisional ?? []).filter((x) => x !== "variable") }))}>Déjà dans mes charges du mois</button>
            <button type="button" className="chip" aria-pressed={a.nightMode !== "direct" && a.nightMode !== "included"} onClick={() => set("nightMode", "calc")}>Calculer avec mes factures</button>
            <button type="button" className="chip" aria-pressed={a.nightMode === "direct"} onClick={() => set("nightMode", "direct")}>Je connais le montant par nuit</button>
          </div>
          {a.nightMode === "included" ? (
            <div className="banner banner-tech" role="status" style={{ marginTop: 14 }}><Icon name="info" /><div><p className="banner-title">Je compte 0 € par nuit</p><p className="banner-body">C'est un zéro que vous déclarez, pas une valeur manquante. Pensez à inclure l'énergie, l'eau et les consommables dans vos charges fixes, à l'étape « Charges fixes » : elles seront alors couvertes par le seuil de rentabilité du mois.</p></div></div>
          ) : a.nightMode === "direct" ? (
            <div className="form-grid"><Field k="variableDirect" label="Coût d'une nuit occupée" unit="€ par nuit" provKey="variable" /></div>
          ) : (<>
            <div className="form-grid">
              <Field k="energyYear" label="Électricité et chauffage" unit="€ par an" help="La part liée au logement loué. Hors abonnement si vous le payez de toute façon." />
              <Field k="waterYear" label="Eau" unit="€ par an" />
              <Field k="nightsYear" label="Nuits occupées sur la même année" unit="nuits" help={hints.nightsSold !== null ? `J'ai relevé ${hints.nightsSold} nuits vendues sur ${hints.monthsCovered} mois d'historique.` : "Je n'ai pas encore d'historique pour vous le proposer."} suggest={hints.nightsSold !== null && hints.monthsCovered ? { label: `Reprendre ${Math.round(hints.nightsSold * 12 / hints.monthsCovered)} nuits (ramené à 12 mois)`, value: String(Math.round(hints.nightsSold * 12 / hints.monthsCovered)) } : undefined} />
              <Field k="consumablesStay" label="Consommables par séjour" unit="€" help="Café, thé, savon, papier, produits d'accueil." />
              <Field k="avgStay" label="Durée moyenne d'un séjour" unit="nuits" suggest={hints.avgStay ? { label: `Reprendre ${hints.avgStay} nuits — durée médiane relevée`, value: String(hints.avgStay) } : undefined} />
            </div>
            <label className="pick" style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 13, color: "var(--quiet)", marginTop: 12, cursor: "pointer" }}><input type="checkbox" checked={prov.includes("variable")} onChange={() => toggle("variable")} style={{ width: 16, height: 16, accentColor: "var(--blue-core)" }} />Ces montants sont des estimations provisoires</label>
          </>)}
          {a.nightMode !== "included" && <p className="kpi-note">{v === null ? "Pas encore assez d'éléments pour calculer le coût d'une nuit." : <>Coût retenu : <strong style={{ color: "var(--ink)" }}>{fr(v)} € par nuit occupée</strong>{a.nightMode !== "direct" && " — (énergie + eau) ÷ nuits occupées, plus consommables ÷ durée moyenne."}</>}</p>}
        </>)}

        {step === 4 && (<>
          <Say>Il reste trois questions, une par écran. Je ne vous demande pas de « contribution par nuit » : répondez simplement, je fais la conversion. La première : votre seuil de dérangement.</Say>
          <p className="section-note" style={{ margin: "0 0 10px" }}>Une fois le ménage, la commission et les consommations payés, en dessous de combien par nuit préférez-vous laisser le logement vide ? Pensez à l'usure et au temps passé. C'est le plancher absolu quand vous en fixez un : en dessous, l'auditeur oppose son veto.</p>
          <div className="filters" role="group" aria-label="Seuil de dérangement">
            <button type="button" className="chip" aria-pressed={a.hardMode !== "none"} onClick={() => set("hardMode", "set")}>Je fixe un seuil</button>
            <button type="button" className="chip" aria-pressed={a.hardMode === "none"} onClick={() => setA((s) => ({ ...s, hardMode: "none", provisional: (s.provisional ?? []).filter((x) => x !== "hard") }))}>Couvrir les coûts de la nuit me suffit</button>
          </div>
          {a.hardMode === "none" ? (
            <div className="banner banner-tech" role="status" style={{ marginTop: 14 }}><Icon name="info" /><div><p className="banner-title">Pas de seuil de dérangement : le plancher absolu reprend vos charges fixes</p><p className="banner-body">Sans seuil, le plancher absolu est le prix qui couvre les coûts de la nuit <strong>et</strong> sa part de vos charges fixes par nuit vendue (à renseigner à la question suivante). Il est donc égal au plancher stratégique : l'équipe ne propose jamais de prix en dessous, et l'auditeur y oppose son veto. Fixez un seuil plus haut si vous voulez une marge de sécurité.</p></div></div>
          ) : (
            <div className="form-grid" style={{ marginTop: 14 }}><Field k="hard" label="Seuil de dérangement" unit="€ par nuit" provKey="hard" /></div>
          )}
          <p className="kpi-note" data-testid="hard-vs-fixed-note" style={{ marginTop: 10 }}>Ce seuil ne s&apos;ajoute pas à vos charges fixes (question suivante) : <strong style={{ color: "var(--ink)" }}>le plus élevé des deux</strong> fixe le plancher stratégique, c&apos;est-à-dire le prix sous lequel une validation commentée vous est demandée.{a.hardMode === "none" ? " Sans seuil, ce sont vos charges fixes qui fixent aussi le plancher absolu." : basis.hardCents !== null && basis.fixedPerNightCents !== null ? ` Aujourd'hui : ${fr(basis.hardCents / 100)} € de seuil contre ${fr(basis.fixedPerNightCents / 100)} € de charges fixes par nuit vendue.` : ""}</p>
        </>)}

        {step === 5 && (<>
          <Say>Deuxième question : ce que le logement vous coûte chaque mois, qu'il soit loué ou non. Avec ce total, je calcule votre seuil de rentabilité : combien de nuits vendre, et à quel prix, pour ne pas perdre d'argent sur le mois.</Say>
          <p className="section-note" style={{ margin: "0 0 10px" }}>Ce que le logement vous coûte chaque mois, loué ou non. N'indiquez que les charges que la location doit couvrir ; laissez vide ce qui ne vous concerne pas.</p>
          <div className="form-grid">
            <Field k="rent" label="Loyer ou mensualité de crédit" unit="€ par mois" help="Mensualité de crédit (capital et intérêts) si vous êtes propriétaire, loyer si vous louez le logement." /><Field k="coop" label="Charges de copropriété" unit="€ par mois" />
            <Field k="insurance" label="Assurance" unit="€ par mois" /><Field k="subs" label="Abonnements (internet, énergie, logiciels)" unit="€ par mois" help={a.nightMode === "included" ? "Ajoutez ici l'énergie, l'eau et les consommables : vous avez indiqué qu'ils sont dans vos charges du mois." : undefined} />
            <Field k="taxes" label="Taxes et impôts, ramenés au mois" unit="€ par mois" /><Field k="other" label="Autres charges fixes" unit="€ par mois" />
            <Field k="nightsMonth" label="Nuits vendues un mois ordinaire" unit="nuits" provKey="nightsMonth" help="Sert à répartir les charges fixes sur chaque nuit vendue." suggest={monthly ? { label: `Reprendre ${monthly} nuits — moyenne relevée sur ${hints.monthsCovered} mois`, value: String(monthly) } : undefined} />
          </div>
          <label className="pick" style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14, color: "var(--ink)", marginTop: 14, minHeight: 44, cursor: "pointer" }}><input type="checkbox" checked={a.rentCounted !== "no"} aria-describedby="rent-counted-h" onChange={(e) => set("rentCounted", e.target.checked ? "yes" : "no")} style={{ width: 16, height: 16, accentColor: "var(--blue-core)" }} />Compter mon loyer ou mon crédit dans les charges à couvrir</label>
          <p className="kpi-note" id="rent-counted-h" style={{ marginTop: 2 }}>{a.rentCounted === "no" ? "Décoché : le seuil de rentabilité ne couvre que les autres charges, vous ne récupérez pas votre mensualité ou votre loyer. Le plancher stratégique en tient compte : il sera plus bas." : "Coché : le seuil de rentabilité inclut votre mensualité ou votre loyer, c'est le vrai seuil à partir duquel vous ne perdez plus d'argent."}</p>
          <label className="pick" style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 13, color: "var(--quiet)", marginTop: 10, cursor: "pointer" }}><input type="checkbox" checked={prov.includes("fixed")} onChange={() => toggle("fixed")} style={{ width: 16, height: 16, accentColor: "var(--blue-core)" }} />Ces charges sont des estimations provisoires</label>
          <p className="kpi-note">{fixed === null ? "Aucune charge fixe indiquée pour l'instant." : !nightsM ? `Charges fixes : ${fr(fixed)} € par mois. Indiquez vos nuits vendues pour les répartir.` : <>Charges fixes : {fr(fixed)} € par mois, soit <strong style={{ color: "var(--ink)" }}>{fr(fixed / nightsM)} € à couvrir par nuit vendue</strong>.{basis.binding === "hard" ? <> Votre seuil de dérangement ({fr(basis.hardCents! / 100)} €) est plus élevé : c&apos;est lui qui fixe le plancher stratégique, ces charges ne le font pas monter.</> : basis.binding === "fixed" ? <> C&apos;est plus que votre seuil de dérangement ({fr(basis.hardCents! / 100)} €) : ce montant fixe le plancher stratégique, et en dessous une validation commentée vous est demandée.</> : <> C&apos;est la contribution que retient le plancher stratégique : en dessous, une validation commentée vous est demandée.</>}</>}</p>

        </>)}

        {step === 6 && (<>
          <Say>Dernière question : ce que vous attendez du logement. Elle est facultative et ne bloque rien, mais elle donne un cap à l'équipe.</Say>
          <p className="section-note" style={{ margin: "0 0 10px" }}>Le revenu mensuel que vous visez une fois toutes les charges payées. Ce n'est pas un plancher : c'est la cible que l'équipe cherche à atteindre.</p>
          <div className="form-grid"><Field k="goalMonth" label="Revenu mensuel visé" unit="€ par mois" provKey="goalMonth" /></div>
        </>)}

        {step === LAST && (<>
          <Say>{miss.length === 0 ? `Voici ce que vos réponses donnent pour ${propertyName}. Vérifiez que ces planchers vous paraissent sensés avant de valider.` : "Il me manque encore quelques réponses pour calculer vos planchers. Une estimation provisoire suffit pour démarrer : vous la confirmerez plus tard."}</Say>
          {miss.length > 0 ? (
            <div className="banner banner-attention" role="status"><Icon name="alert" /><div><p className="banner-title">Encore {miss.length} valeur{miss.length > 1 ? "s" : ""} à renseigner</p><p className="banner-body">{miss.join(", ")}. Revenez à l'étape concernée en cliquant sur son nom dans la frise.</p></div></div>
          ) : (<>
            <div className="table-wrap"><table className="econ">
              <thead><tr><th scope="col">Canal</th><th scope="col" className="num">Séjour</th><th scope="col" className="num">Plancher absolu</th><th scope="col" className="num">Plancher stratégique</th></tr></thead>
              <tbody>{channels.flatMap((c) => [2, 7, 28].map((n) => <tr key={c + n}><th scope="row">{CHANNEL_LABEL[c]}</th><td className="num">{n} nuits</td><td className="num">{euro(hardFloorCents(model, c, n))}</td><td className="num">{euro(strategyFloorCents(model, c, n))}</td></tr>))}</tbody>
            </table></div>
            <p className="kpi-note">Prix affiché minimal par nuit (majoration SuperHote comprise, après remises de la plateforme). Il baisse quand le séjour s'allonge, car le ménage se répartit sur plus de nuits.</p>
            {fixed !== null && <BreakEven model={model} fixed={fixed} nightsM={nightsM} avgStay={hints.avgStay} rentCounted={a.rentCounted !== "no"} />}
            {prov.length > 0 && <div className="banner banner-tech" role="status" style={{ marginTop: 14 }}><Icon name="info" /><div><p className="banner-title">{model.provisional!.length} valeur{model.provisional!.length > 1 ? "s" : ""} provisoire{model.provisional!.length > 1 ? "s" : ""}</p><p className="banner-body">{model.provisional!.join(", ")}. La revue démarre quand même ; chaque dossier portera la mention « planchers provisoires » jusqu'à votre confirmation.</p></div></div>}
          </>)}
        </>)}

        {msg?.error && <div className="banner banner-attention" role="alert" style={{ marginTop: 16 }}><Icon name="alert" /><div><p className="banner-title">{msg.offline ? "Connexion perdue" : "Je ne peux pas valider"}</p><p className="banner-body">{msg.error}</p></div></div>}
        <div className="row-wrap" style={{ marginTop: 22 }}>
          {step > 0 && <button type="button" className="btn btn-ghost" onClick={() => go(step - 1)}><Icon name="back" />Précédent</button>}
          {step < LAST && <button type="button" className="btn btn-primary" aria-busy={running("next") || undefined} data-pending={running("next") ? "" : undefined} onClick={() => { setAsked("next"); save(false, () => setStep(step + 1), step + 1); }}><Icon name={running("next") && shown ? "spin" : "arrow"} spinning={running("next") && shown} />{running("next") && shown ? waitLabel() : "Enregistrer et continuer"}</button>}
          {step === LAST && <button type="button" className="btn btn-primary" disabled={miss.length > 0} aria-busy={running("final") || undefined} data-pending={running("final") ? "" : undefined} onClick={() => { setAsked("final"); save(true); }}><Icon name={running("final") && shown ? "spin" : "check"} spinning={running("final") && shown} />{running("final") && shown ? waitLabel(doneHref ? "Enregistrement…" : "Validation et première revue…") : doneHref ? "Valider et passer à la vérification" : "Valider mes coûts et seuils"}</button>}
          {!quitHref && <button type="button" className="btn btn-ghost btn-sm" aria-busy={running("later") || undefined} data-pending={running("later") ? "" : undefined} onClick={() => { setAsked("later"); save(false); }}><Icon name={running("later") && shown ? "spin" : "clock"} spinning={running("later") && shown} />{running("later") && shown ? waitLabel() : "Enregistrer et reprendre plus tard"}</button>}
        </div>
        </fieldset>
      </div>

      <aside className="evidence" aria-labelledby="live-h">
        <header><h3 id="live-h">Ce que ça donne</h3><p>Mis à jour à chaque réponse.</p></header>
        <div className="evidence-body">
          {miss.length === 0 && <AmountLegend />}
          {miss.length === 0 ? channels.map((c) => {
            const pct = hints.markups?.[c];
            const hardC = hardFloorCents(model, c, 2), stratC = strategyFloorCents(model, c, 2);
            const pl = (cents: number) => { const r = priceLabsEquivalentCents(cents, pct); return r === null ? "majoration inconnue" : `${euro(r)} dans PriceLabs`; };
            return (
            <div className="block block-faits" key={c} data-testid={`panel-${c}`} style={{ marginBottom: 10 }}>
              <h3>{CHANNEL_LABEL[c]} · séjour de 2 nuits</h3>
              <dl>
                <div><dt>Plancher absolu · jamais en dessous de<span className="kpi-note" style={{ display: "block", margin: 0 }}>{pl(hardC)}</span></dt><dd>{euro(hardC)} affiché</dd></div>
                <div><dt>Plancher stratégique · validation commentée sous<span className="kpi-note" style={{ display: "block", margin: 0 }}>{stratC === hardC ? (a.hardMode === "none" ? "même prix : sans seuil de dérangement, vos charges fixes fixent aussi le plancher absolu" : "même prix : vos charges fixes ne montent pas au-dessus du seuil de dérangement") : pl(stratC)}</span></dt><dd>{euro(stratC)} affiché</dd></div>
              </dl>
              <FloorCalc model={model} channel={c} kind="hard" />
            </div>);
          }) : (
            <div className="block block-interpretations" style={{ marginBottom: 10 }}>
              <h3>Planchers pas encore calculables</h3>
              <p className="muted" style={{ margin: "6px 0 0" }}>Il manque : {miss.join(", ")}.</p>
            </div>
          )}
          {minCheck && hints.minPriceCents !== null && <MinPriceCard check={minCheck} minPriceCents={hints.minPriceCents} />}
          <div className="block" style={{ marginBottom: 0 }}>
            <h3>Vos réponses</h3>
            <dl>
              <div><dt>Coût d'un séjour non récupéré</dt><dd>{model.cleaningCostCents !== null && model.linenCostCents !== null && model.cleaningFeeChargedCents !== null ? euro(model.cleaningCostCents + model.linenCostCents - model.cleaningFeeChargedCents) + " avant commission" : "inconnu"}</dd></div>
              <div><dt>Coût d'une nuit occupée</dt><dd>{v === null ? "inconnu" : fr(v) + " €"}</dd></div>
              <div><dt>Charges à couvrir par mois</dt><dd>{fixed !== null ? fr(fixed) + " €" : "inconnu"}</dd></div>
              <div><dt>Charges fixes par nuit vendue</dt><dd>{fixed !== null && nightsM ? fr(fixed / nightsM) + " €" : "inconnu"}</dd></div>
              <div><dt>Seuil de dérangement</dt><dd>{basis.hardCents === null ? "inconnu" : euro(basis.hardCents)}</dd></div>
              <div><dt>Retenu pour le plancher stratégique</dt><dd>{basis.binding === null ? "inconnu" : basis.binding === "fixed" ? "Charges fixes par nuit" : basis.binding === "hard" ? "Seuil de dérangement" : "Les deux, à égalité"}</dd></div>
              <div><dt>Valeurs provisoires</dt><dd>{prov.length}</dd></div>
            </dl>
          </div>
        </div>
      </aside>
    </div>
    </Ctx.Provider>
  );
}
