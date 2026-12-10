import { describe, expect, it } from "vitest";
import { addDays } from "../dates";
import { checkPreconditions } from "./pricelabs-preconditions";
import { chooseWitnessDate, completeSteps, WITNESS_FROM_DAYS, WITNESS_STEP_LABEL, WITNESS_TO_DAYS, witnessBlock, witnessDates, witnessParameters, witnessPlan, witnessVerdict, type WitnessStep } from "./pricelabs-witness";
import { planWrite } from "./pricelabs-write";

const TODAY = "2026-11-21";
const dates = witnessDates(TODAY);
const free = () => Object.fromEntries(dates.map((d) => [d, { state: "FREE" }]));
const prices = (c = 12300) => Object.fromEntries(dates.map((d) => [d, c]));
const base = { today: TODAY, local: free(), reservedNights: [] as string[], remotePrices: prices(), remoteOverrides: [], limits: { minCents: 8000, maxCents: 30000 } };

describe("écriture témoin : choix de la date", () => {
  it("la fenêtre va de J+80 à J+89, dix dates", () => {
    expect(dates).toHaveLength(10);
    expect(dates[0]).toBe(addDays(TODAY, WITNESS_FROM_DAYS));
    expect(dates[9]).toBe(addDays(TODAY, WITNESS_TO_DAYS));
  });
  it("retient la première date libre, au prix recommandé de PriceLabs", () => {
    const { chosen, verdicts } = chooseWitnessDate(base);
    expect(chosen).toEqual({ date: dates[0], priceCents: 12300 });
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
  it("écarte une date absente de la grille relue ou au prix inconnu, nul ou non entier", () => {
    const remotePrices: Record<string, number | null | undefined> = prices();
    delete remotePrices[dates[0]]; remotePrices[dates[1]] = null; remotePrices[dates[2]] = 0; remotePrices[dates[3]] = 1234.5;
    const r = chooseWitnessDate({ ...base, remotePrices });
    expect(r.chosen?.date).toBe(dates[4]);
    expect(r.verdicts.slice(0, 4).every((v) => !v.eligible)).toBe(true);
  });
  it("écarte une date dont le prix envoyé aux canaux est connu et différent du prix recommandé ; inconnu ou égal, elle reste possible", () => {
    const rec = prices();
    const sentPrices: Record<string, number | null | undefined> = { ...rec };
    sentPrices[dates[0]] = (rec[dates[0]] as number) + 500; // envoyé ≠ recommandé : un prix daté changerait le prix publié
    sentPrices[dates[1]] = null; // inconnu : pas écartée pour ce motif
    const r = chooseWitnessDate({ ...base, sentPrices });
    expect(r.verdicts[0]).toMatchObject({ eligible: false, reason: expect.stringContaining("prix publié") });
    expect(r.chosen?.date).toBe(dates[1]);
    expect(chooseWitnessDate({ ...base, sentPrices: Object.fromEntries(dates.map((d) => [d, (rec[d] as number) + 100])) }).chosen).toBeNull();
    expect(chooseWitnessDate({ ...base, sentPrices: rec }).chosen?.date).toBe(dates[0]);
  });
  it("écarte un prix recommandé hors des limites de l'annonce (la précondition refuserait l'écriture)", () => {
    expect(chooseWitnessDate({ ...base, limits: { minCents: 13000, maxCents: null } }).chosen).toBeNull();
    expect(chooseWitnessDate({ ...base, limits: { minCents: null, maxCents: 12000 } }).chosen).toBeNull();
    expect(chooseWitnessDate({ ...base, limits: { minCents: null, maxCents: null } }).chosen?.priceCents).toBe(12300);
  });
  it("aucune date convenable : pas de choix, chaque date dit pourquoi", () => {
    const r = chooseWitnessDate({ ...base, local: {} });
    expect(r.chosen).toBeNull();
    expect(r.verdicts).toHaveLength(10);
    expect(r.verdicts.every((v) => !v.eligible && !!v.reason)).toBe(true);
  });
  it("ne regarde jamais en dehors de la fenêtre : une date proche est libre mais pas retenue", () => {
    const near = addDays(TODAY, 5);
    const r = chooseWitnessDate({ ...base, local: { ...free(), [near]: { state: "FREE" } }, remotePrices: { ...prices(), [near]: 9000 }, remoteOverrides: dates.map((date) => ({ date })) });
    expect(r.chosen).toBeNull();
  });
});

describe("écriture témoin : plan d'écriture", () => {
  it("un prix daté fixe, égal au prix recommandé, sur la date choisie", () => {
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
