import { describe, expect, it } from "vitest";
import { addDays } from "../dates";
import { checkPreconditions } from "./pricelabs-preconditions";
import { chooseWitnessDate, completeSteps, noWitnessDateMessage, WITNESS_FROM_DAYS, WITNESS_STEP_LABEL, WITNESS_TO_DAYS, witnessBlock, witnessDates, witnessParameters, witnessPlan, witnessVerdict, type WitnessStep } from "./pricelabs-witness";
import { planWrite } from "./pricelabs-write";

const TODAY = "2026-11-21";
const dates = witnessDates(TODAY);
const free = () => Object.fromEntries(dates.map((d) => [d, { state: "FREE" }]));
const prices = (c = 12300) => Object.fromEntries(dates.map((d) => [d, c]));
const base = { today: TODAY, local: free(), reservedNights: [] as string[], remotePrices: prices(), sentPrices: prices(12500) as Record<string, number | null>, remoteOverrides: [], limits: { minCents: 8000, maxCents: 30000 } };

describe("écriture témoin : choix de la date", () => {
  it("la fenêtre va de J+45 à J+89, 45 dates", () => {
    expect(WITNESS_FROM_DAYS).toBe(45); expect(WITNESS_TO_DAYS).toBe(89);
    expect(dates).toHaveLength(45);
    expect(dates[0]).toBe(addDays(TODAY, WITNESS_FROM_DAYS));
    expect(dates[44]).toBe(addDays(TODAY, WITNESS_TO_DAYS));
  });
  it("retient la première date libre, au prix envoyé à SuperHote ; le recommandé n'est qu'une information", () => {
    const sentPrices = Object.fromEntries(dates.map((d) => [d, 12700]));
    const { chosen, verdicts } = chooseWitnessDate({ ...base, sentPrices });
    expect(chosen).toEqual({ date: dates[0], priceCents: 12700, recommendedCents: 12300 });
    expect(verdicts.every((v) => v.eligible)).toBe(true);
  });
  it("écarte une date réservée, bloquée, couverte par une nuit de réservation ou absente du calendrier local", () => {
    const local = free() as Record<string, { state: string } | undefined>;
    local[dates[0]] = { state: "BOOKED" }; local[dates[1]] = { state: "BLOCKED" }; delete local[dates[3]];
    const r = chooseWitnessDate({ ...base, local, reservedNights: [dates[2]] });
    expect(r.chosen?.date).toBe(dates[4]);
    expect(r.verdicts.slice(0, 4).map((v) => v.reason)).toEqual(["date réservée", "date bloquée", "une réservation couvre cette nuit", expect.stringContaining("absente du calendrier local")]);
  });
  it("écarte une date qui porte déjà un prix daté (on ne touche jamais à un prix posé par quelqu'un)", () => {
    const r = chooseWitnessDate({ ...base, remoteOverrides: [{ date: dates[0] }, { date: dates[1] }] });
    expect(r.chosen?.date).toBe(dates[2]);
    expect(r.verdicts[0].reason).toContain("prix daté existe déjà");
  });
  it("distingue « absente de la grille » de « réservée ou bloquée côté PriceLabs » (libre localement, user_price −1)", () => {
    const remotePrices: Record<string, number | null | undefined> = prices(), sentPrices: Record<string, number | null> = { ...Object.fromEntries(dates.map((d) => [d, 12700])) };
    delete remotePrices[dates[0]]; remotePrices[dates[1]] = null; sentPrices[dates[1]] = null;
    const r = chooseWitnessDate({ ...base, remotePrices, sentPrices });
    expect(r.verdicts[0].reason).toBe("date absente de la grille relue chez PriceLabs");
    expect(r.verdicts[1].reason).toBe("date réservée ou bloquée côté PriceLabs");
    expect(r.chosen?.date).toBe(dates[2]);
  });
  it("un recommandé inexploitable (nul, non entier) ne fait jamais écarter une date dont le prix envoyé est connu", () => {
    const remotePrices: Record<string, number | null | undefined> = prices();
    remotePrices[dates[0]] = 0; remotePrices[dates[1]] = 1234.5;
    const r = chooseWitnessDate({ ...base, remotePrices, sentPrices: prices(12700) });
    expect(r.chosen).toEqual({ date: dates[0], priceCents: 12700, recommendedCents: 0 });
    expect(r.verdicts[1].eligible).toBe(true);
  });
  it("prix envoyé inconnu (absent, null, −1 ou nul) : la date est écartée, sans repli sur le recommandé", () => {
    const sentPrices: Record<string, number | null> = { [dates[0]]: null, [dates[1]]: 0, ...Object.fromEntries(dates.slice(3).map((d) => [d, 12700])) };
    const r = chooseWitnessDate({ ...base, sentPrices });
    expect(r.verdicts.slice(0, 3).map((v) => v.reason)).toEqual(Array(3).fill("prix envoyé à SuperHote inconnu"));
    expect(r.chosen).toMatchObject({ date: dates[3], priceCents: 12700 });
    expect(chooseWitnessDate({ ...base, sentPrices: {} }).chosen).toBeNull(); // aucun prix envoyé du tout
  });
  it("prix envoyé hors des bornes de l'annonce : la date est écartée, même si le recommandé y est", () => {
    const sentPrices: Record<string, number | null> = { [dates[0]]: 7000, [dates[1]]: 31000, ...Object.fromEntries(dates.slice(2).map((d) => [d, 12500])) };
    const r = chooseWitnessDate({ ...base, sentPrices });
    expect(r.verdicts[0].reason).toContain("envoyé à SuperHote est sous le prix minimum");
    expect(r.verdicts[1].reason).toContain("envoyé à SuperHote dépasse le prix maximum");
    expect(r.chosen?.date).toBe(dates[2]);
  });
  it("les bornes s'appliquent au prix envoyé, pas au recommandé", () => {
    expect(chooseWitnessDate({ ...base, sentPrices: prices(14000), limits: { minCents: 13000, maxCents: null } }).chosen?.priceCents).toBe(14000);
    expect(chooseWitnessDate({ ...base, sentPrices: prices(12300), limits: { minCents: 13000, maxCents: null } }).chosen).toBeNull();
    expect(chooseWitnessDate({ ...base, sentPrices: prices(12300), limits: { minCents: null, maxCents: null } }).chosen?.priceCents).toBe(12300);
  });
  it("aucune date convenable : pas de choix, chaque date dit pourquoi", () => {
    const r = chooseWitnessDate({ ...base, local: {} });
    expect(r.chosen).toBeNull();
    expect(r.verdicts).toHaveLength(45);
    expect(r.verdicts.every((v) => !v.eligible && !!v.reason)).toBe(true);
  });
  it("ne regarde jamais en dehors de la fenêtre : une date proche est libre mais pas retenue", () => {
    const near = addDays(TODAY, 5);
    const r = chooseWitnessDate({ ...base, local: { ...free(), [near]: { state: "FREE" } }, remotePrices: { ...prices(), [near]: 9000 }, remoteOverrides: dates.map((date) => ({ date })) });
    expect(r.chosen).toBeNull();
  });
});

describe("écriture témoin : message « aucune date ne convient »", () => {
  it("regroupe les dates écartées par motif, sans lister les 45 dates ni se répéter", () => {
    const msg = noWitnessDateMessage(chooseWitnessDate({ ...base, local: {} }).verdicts);
    expect(msg).toContain("Aucune date de J+45 à J+89 ne convient : 45 dates écartées (45 × date absente du calendrier local");
    expect(msg.match(/date absente du calendrier local/g)).toHaveLength(1);
    expect(msg).not.toContain(dates[3]);
    expect(msg).toContain("Rien n'a été écrit.");
    expect(msg.length).toBeLessThan(400);
  });
  it("plus de 3 motifs : les 3 plus fréquents, puis le décompte des autres", () => {
    const reasons = ["a", "a", "a", "b", "b", "c", "d", "e"];
    const msg = noWitnessDateMessage(reasons.map((reason, n) => ({ date: dates[n], eligible: false, reason })));
    expect(msg).toContain("8 dates écartées (3 × a ; 2 × b ; 1 × c ; 2 pour d'autres motifs)");
  });
  it("une seule date écartée : singulier ; aucune date examinée : pas de parenthèses vides", () => {
    expect(noWitnessDateMessage([{ date: dates[0], eligible: false, reason: "date réservée" }])).toContain("1 date écartée (1 × date réservée)");
    const none = noWitnessDateMessage([]);
    expect(none).toContain("aucune date n'a pu être examinée");
    expect(none).not.toContain("()");
  });
});

describe("écriture témoin : plan d'écriture", () => {
  it("un prix daté fixe, égal au prix écrit (envoyé à SuperHote), sur la date choisie", () => {
    expect(witnessPlan(dates[0], 12300)).toEqual({ kind: "OVERRIDES", items: [{ date: dates[0], priceCents: 12300 }] });
  });
  it("même forme que le plan d'une vraie écriture (prix fixe) : mêmes préconditions, même journal", () => {
    expect(planWrite({ type: "PRICE_OVERRIDE", parameters: witnessParameters(dates[0], 12300) })).toEqual(witnessPlan(dates[0], 12300));
  });
  it("passe la précondition quand rien ne change, la refuse si un prix daté différent ou la synchronisation coupée", () => {
    const input = (extra: Partial<Parameters<typeof checkPreconditions>[0]["remote"]> = {}) => ({ plan: witnessPlan(dates[0], 12300), type: "PRICE_OVERRIDE", parameters: witnessParameters(dates[0], 12300), remote: { limits: { minCents: 8000, baseCents: 12000, maxCents: 30000 }, pushEnabled: true, prices: prices(), overrides: [], ...extra }, local: { prices: {}, baseCents: 12000 } });
    expect(checkPreconditions(input())).toEqual([]);
    expect(checkPreconditions(input({ pushEnabled: false }))[0]).toContain("synchronisation");
    expect(checkPreconditions(input({ overrides: [{ date: dates[0], priceCents: 15000, priceType: "fixed", minStay: null, raw: {} }] }))[0]).toContain("porte déjà un prix daté");
  });
});

const ok = (id: WitnessStep["id"]): WitnessStep => ({ id, label: WITNESS_STEP_LABEL[id], status: "OK", at: "2026-11-21T10:00:00Z", detail: "ok" });
const ko = (id: WitnessStep["id"]): WitnessStep => ({ ...ok(id), status: "FAILED", detail: "ko" });

describe("écriture témoin : verdict", () => {
  it("vérifié seulement si les quatre étapes réussissent", () => {
    expect(witnessVerdict(["PRECONDITION", "WRITE", "READBACK", "ROLLBACK"].map((i) => ok(i as any)))).toBe("VERIFIED");
  });
  it("précondition en échec : refusé, rien n'est écrit", () => {
    expect(witnessVerdict([ko("PRECONDITION")])).toBe("REFUSED");
  });
  it("écriture refusée : en échec ; relecture non conforme : en échec même si le retrait a réussi", () => {
    expect(witnessVerdict([ok("PRECONDITION"), ko("WRITE")])).toBe("FAILED");
    expect(witnessVerdict([ok("PRECONDITION"), ok("WRITE"), ko("READBACK"), ok("ROLLBACK")])).toBe("FAILED");
  });
  it("écrit puis non retiré : alerte, jamais vérifié", () => {
    expect(witnessVerdict([ok("PRECONDITION"), ok("WRITE"), ok("READBACK"), ko("ROLLBACK")])).toBe("REVERT_FAILED");
  });
  it("le déroulé complété affiche toujours les quatre étapes dans l'ordre, les non tentées en « non tentée »", () => {
    const steps = completeSteps([ok("PRECONDITION"), ko("WRITE")]);
    expect(steps.map((s) => [s.id, s.status])).toEqual([["PRECONDITION", "OK"], ["WRITE", "FAILED"], ["READBACK", "SKIPPED"], ["ROLLBACK", "SKIPPED"]]);
  });
});

describe("écriture témoin : garde-fous", () => {
  const ctx = { isDemo: false, killSwitch: false, gateOpen: true };
  it("tout est ouvert : aucun refus", () => { expect(witnessBlock(ctx)).toBeNull(); });
  it("verrou fermé : « Écriture désactivée sur cet environnement », nommant la variable", () => {
    expect(witnessBlock({ ...ctx, gateOpen: false })).toMatch(/^Écriture désactivée sur cet environnement.*PRICELABS_WRITE_ENABLED/);
  });
  it("coupe-circuit actif, drapeau coupé, logement de démonstration : refus", () => {
    expect(witnessBlock({ ...ctx, killSwitch: true })).toContain("Coupe-circuit actif");
    expect(witnessBlock({ ...ctx, flagOff: "Écriture automatique coupée." })).toBe("Écriture automatique coupée.");
    expect(witnessBlock({ ...ctx, isDemo: true })).toContain("démonstration");
  });
  it("la démonstration est refusée même verrou fermé ou ouvert", () => {
    expect(witnessBlock({ isDemo: true, killSwitch: false, gateOpen: false })).toContain("démonstration");
  });
});
