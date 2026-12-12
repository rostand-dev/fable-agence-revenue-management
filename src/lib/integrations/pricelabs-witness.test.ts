import { describe, expect, it } from "vitest";
import { addDays } from "../dates";
import { checkPreconditions } from "./pricelabs-preconditions";
import { chooseWitnessDate, completeSteps, noWitnessDateMessage, WITNESS_FROM_DAYS, WITNESS_STEP_LABEL, WITNESS_TO_DAYS, witnessBlock, witnessDates, witnessParameters, witnessPlan, witnessVerdict, type WitnessStep } from "./pricelabs-witness";
import { planWrite } from "./pricelabs-write";

const TODAY = "2026-11-21";
const dates = witnessDates(TODAY);
const free = () => Object.fromEntries(dates.map((d) => [d, { state: "FREE" }]));
const prices = (c = 12300) => Object.fromEntries(dates.map((d) => [d, c]));
const base = { today: TODAY, local: free(), reservedNights: [] as string[], remotePrices: prices(), remoteOverrides: [], limits: { minCents: 8000, maxCents: 30000 } };

describe("écriture témoin : choix de la date", () => {
  it("la fenêtre va de J+45 à J+89, 45 dates", () => {
    expect(WITNESS_FROM_DAYS).toBe(45); expect(WITNESS_TO_DAYS).toBe(89);
    expect(dates).toHaveLength(45);
    expect(dates[0]).toBe(addDays(TODAY, WITNESS_FROM_DAYS));
    expect(dates[44]).toBe(addDays(TODAY, WITNESS_TO_DAYS));
  });
  it("retient la première date libre ; sans prix publié connu, au prix recommandé de PriceLabs", () => {
    const { chosen, verdicts } = chooseWitnessDate(base);
    expect(chosen).toEqual({ date: dates[0], priceCents: 12300, source: "RECOMMENDED", recommendedCents: 12300 });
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
  it("prix publié connu et différent du recommandé : la date est acceptée et c'est le publié qui est écrit", () => {
    const sentPrices = Object.fromEntries(dates.map((d) => [d, 12700]));
    const r = chooseWitnessDate({ ...base, sentPrices });
    expect(r.chosen).toEqual({ date: dates[0], priceCents: 12700, source: "PUBLISHED", recommendedCents: 12300 });
    expect(r.verdicts.every((v) => v.eligible)).toBe(true);
  });
  it("prix publié inconnu (absent ou null) : repli sur le prix recommandé", () => {
    const sentPrices: Record<string, number | null> = { [dates[0]]: null };
    expect(chooseWitnessDate({ ...base, sentPrices }).chosen).toMatchObject({ date: dates[0], priceCents: 12300, source: "RECOMMENDED" });
    expect(chooseWitnessDate({ ...base, sentPrices: {} }).chosen).toMatchObject({ priceCents: 12300, source: "RECOMMENDED" });
  });
  it("prix publié hors des bornes de l'annonce ou inexploitable : la date est écartée, même si le recommandé y est", () => {
    const sentPrices: Record<string, number | null> = { [dates[0]]: 7000, [dates[1]]: 31000, [dates[2]]: 12345.5, [dates[3]]: 0 };
    const r = chooseWitnessDate({ ...base, sentPrices });
    expect(r.verdicts[0].reason).toContain("publié est sous le prix minimum");
    expect(r.verdicts[1].reason).toContain("publié dépasse le prix maximum");
    expect(r.verdicts[2].reason).toContain("publié inexploitable");
    expect(r.verdicts[3].reason).toContain("publié inexploitable");
    expect(r.chosen?.date).toBe(dates[4]);
  });
  it("un recommandé hors bornes ne gêne pas si le publié y est ; sans publié, il est écarté (la précondition refuserait l'écriture)", () => {
    expect(chooseWitnessDate({ ...base, sentPrices: prices(14000), limits: { minCents: 13000, maxCents: null } }).chosen?.priceCents).toBe(14000);
    expect(chooseWitnessDate({ ...base, limits: { minCents: 13000, maxCents: null } }).chosen).toBeNull();
    expect(chooseWitnessDate({ ...base, limits: { minCents: null, maxCents: 12000 } }).chosen).toBeNull();
    expect(chooseWitnessDate({ ...base, limits: { minCents: null, maxCents: null } }).chosen?.priceCents).toBe(12300);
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
  it("détaille les 3 premiers motifs puis compte les autres, sans lister les 45 dates", () => {
    const msg = noWitnessDateMessage(chooseWitnessDate({ ...base, local: {} }).verdicts);
    expect(msg).toContain("Aucune date de J+45 à J+89 ne convient");
    expect(msg).toContain(`${dates[2]} : date absente`);
    expect(msg).not.toContain(dates[3] + " :");
    expect(msg).toContain("et 42 autres dates écartées (42 × date absente");
    expect(msg).toContain("Rien n'a été écrit.");
    expect(msg.length).toBeLessThan(700);
  });
  it("moins de 3 refus : pas de décompte", () => {
    expect(noWitnessDateMessage([{ date: dates[0], eligible: false, reason: "date réservée" }])).not.toContain("autres");
  });
});

describe("écriture témoin : plan d'écriture", () => {
  it("un prix daté fixe, égal au prix écrit (publié), sur la date choisie", () => {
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
