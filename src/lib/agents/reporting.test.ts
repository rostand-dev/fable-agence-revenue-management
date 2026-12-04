import { describe, expect, it } from "vitest";
import { BENCH_MEASURES, BENCH_SNAPSHOTS } from "../llm-registry/bench-reporting";
import { draftNarrative } from "../reports/monthly";
import { measureFacts, measureReadingSchema, reportFacts, reportSchema, reportText, REPORT_MENTION_PREFIX } from "./reporting";

const withActions = BENCH_SNAPSHOTS[3], partial = BENCH_SNAPSHOTS[1], empty = BENCH_SNAPSHOTS[2], full = BENCH_SNAPSHOTS[0];
const issues = (schema: { safeParse: (x: unknown) => any }, v: unknown): string[] => { const r = schema.safeParse(v); return r.success ? [] : r.error.issues.map((i: any) => i.message); };
const paras = (s: typeof full, extra: string[] = []) => ({ paragraphs: [...draftNarrative(s).split("\n\n"), ...extra] });

describe("Théo : faits du rapport donnés au modèle", () => {
  it("montants et pourcentages formatés, jamais de centimes bruts, tendances nommées", () => {
    const f = reportFacts(full);
    expect(f).toContain("Revenu net : 2 230 €");
    expect(f).not.toMatch(/223000|Cents/);
    expect(f).toMatch(/tendance : croissante/);
  });
  it("chaque mention obligatoire est donnée mot pour mot, y compris celles du net partiel et des actions", () => {
    expect(reportFacts(full)).toContain(REPORT_MENTION_PREFIX + "Contribution non calculée");
    expect(reportFacts(partial)).toContain(REPORT_MENTION_PREFIX + "partiel");
    expect(reportFacts(withActions)).toContain(REPORT_MENTION_PREFIX + "aucun effet n'est attribué");
  });
  it("une valeur inconnue reste « inconnu », jamais zéro", () => {
    const f = reportFacts(empty);
    expect(f).toContain("Aucune nuit vendue");
    expect(f).not.toMatch(/Revenu net : 0|occupation : 0/);
  });
});

describe("Théo : bilan mensuel — contrôles du texte du modèle", () => {
  it("le texte par règles de chaque cas synthétique est accepté (les contrôles et les cas du banc sont cohérents)", () => {
    for (const s of BENCH_SNAPSHOTS) expect(issues(reportSchema(s), paras(s)), s.property.name).toEqual([]);
  });
  it("un nombre absent de l'instantané est refusé, avec la liste des nombres", () => {
    expect(issues(reportSchema(full), paras(full, ["Le revenu aurait atteint 987 654 € sans la saisonnalité du mois."])).join(" ")).toMatch(/987 654/);
  });
  it("un vocabulaire causal est refusé", () => {
    expect(issues(reportSchema(withActions), paras(withActions, ["Ce résultat est dû à nos actions de pilotage menées pendant le mois."])).join(" ")).toMatch(/attribue un effet/);
  });
  it("une mention d'inconnue retirée est refusée", () => {
    const p = draftNarrative(full).split("\n\n").slice(0, -1);
    expect(issues(reportSchema(full), { paragraphs: [...p, "Le bilan est établi à partir des chiffres certifiés du mois."] }).join(" ")).toMatch(/Contribution non calculée/);
  });
  it("une tendance qui n'est pas dans les faits est refusée ; sans aucune tendance nommée aussi", () => {
    expect(issues(reportSchema(full), paras(full, ["Le revenu net par nuit est en tendance décroissante sur le mois."])).join(" ")).toMatch(/décroissante/);
    const noTrend = draftNarrative(full).split("\n\n").map((p) => p.replace(/tendance (croissante|stable|décroissante)/g, "évolution connue"));
    expect(issues(reportSchema(full), { paragraphs: noTrend }).join(" ")).toMatch(/Nomme au moins une tendance/);
  });
  it("« décroissante » n'est pas confondue avec « croissante »", () => {
    expect(issues(reportSchema(withActions), paras(withActions))).toEqual([]);
    expect(issues(reportSchema(full), paras(full, ["La tendance est décroissante pour le prix moyen."])).length).toBeGreaterThan(0);
  });
  it("lien, adresse ou balisage refusés ; forme (3 à 8 paragraphes) imposée", () => {
    expect(issues(reportSchema(full), paras(full, ["Détails sur https://exemple.test/rapport pour le mois."])).join(" ")).toMatch(/lien/);
    expect(issues(reportSchema(full), { paragraphs: ["Un seul paragraphe de bilan, trop court pour un rapport."] }).length).toBeGreaterThan(0);
  });
  it("le texte est les paragraphes séparés par une ligne vide", () => {
    expect(reportText({ paragraphs: [" A ".repeat(10), "B ".repeat(12), "C ".repeat(12)] }).split("\n\n")).toHaveLength(3);
  });
});

describe("Théo : lecture d'une mesure — contrôles du texte du modèle", () => {
  const [pos, neu, neg, inc] = BENCH_MEASURES;
  const ok = "Le résultat classé est « positif » : il décrit ce qui s'est passé après l'action, sans période témoin, et ne prouve pas que l'action en soit la cause.";
  it("les faits donnés au modèle portent le résultat, les limites et l'effet inconnu", () => {
    const f = measureFacts(inc);
    expect(f).toContain("Résultat classé par le moteur : Non concluant");
    expect(f).toContain("action antérieure au suivi des expériences");
    expect(f).toContain("Effet incrémental : inconnu");
  });
  it("une lecture conforme est acceptée pour chaque résultat", () => {
    expect(issues(measureReadingSchema(pos), { reading: ok })).toEqual([]);
    expect(issues(measureReadingSchema(neu), { reading: ok.replace("positif", "neutre") })).toEqual([]);
    expect(issues(measureReadingSchema(neg), { reading: ok.replace("positif", "négatif") })).toEqual([]);
    expect(issues(measureReadingSchema(inc), { reading: ok.replace("positif", "non concluant") })).toEqual([]);
  });
  it("requalifier le résultat est refusé (positif lu comme négatif, ou les deux nommés)", () => {
    expect(issues(measureReadingSchema(pos), { reading: ok.replace("positif", "négatif") }).join(" ")).toMatch(/résultat classé par le moteur/);
    expect(issues(measureReadingSchema(pos), { reading: ok + " Il n'est pas neutre pour autant." }).join(" ")).toMatch(/ne le requalifie pas/);
  });
  it("attribuer un effet, proposer une action, inventer un chiffre ou omettre l'absence de témoin sont refusés", () => {
    expect(issues(measureReadingSchema(pos), { reading: ok + " Cette action a généré des réservations en plus." }).join(" ")).toMatch(/Aucun effet n'est attribué/);
    expect(issues(measureReadingSchema(pos), { reading: ok + " Il faudrait baisser le prix de base la semaine suivante." }).join(" ")).toMatch(/ne proposes aucune action/);
    expect(issues(measureReadingSchema(pos), { reading: ok + " Soit 47 nuits de plus sur l'année." }).join(" ")).toMatch(/chiffre/);
    expect(issues(measureReadingSchema(pos), { reading: "Le résultat est positif : le rythme de réservation a accéléré après la date de l'action." }).join(" ")).toMatch(/période témoin/);
  });
  it("un chiffre présent dans les faits est accepté", () => {
    expect(issues(measureReadingSchema(pos), { reading: ok + " Trois réservations en 7 jours sont observées." })).toEqual([]);
  });
});

describe("Théo : lecture de mesure — contrôles renforcés", () => {
  const m = BENCH_MEASURES[0];
  const label = measureFacts(m).match(/Résultat classé par le moteur : ([^\n.]+)/)?.[1] ?? "";
  const base = `Le résultat classé est « ${label} » : il décrit ce qui s'est passé après l'action, sans période témoin, et ne prouve pas que l'action en soit la cause.`;
  it("accepte une lecture qui nomme le résultat, l'absence de témoin et la non-preuve", () => {
    expect(issues(measureReadingSchema(m), { reading: base })).toEqual([]);
  });
  it("refuse une phrase qui affirme la cause, même si le mot « cause » y figure", () => {
    expect(issues(measureReadingSchema(m), { reading: `Le résultat classé est « ${label} » et l'action est la cause de cette évolution, sans période témoin ni autre réserve notable.` }).length).toBeGreaterThan(0);
  });
  it("refuse un montant en euros absent des faits, et une lecture sans mention de la non-preuve", () => {
    expect(issues(measureReadingSchema(m), { reading: base + " Soit 120 € de plus." }).length).toBeGreaterThan(0);
    expect(issues(measureReadingSchema(m), { reading: `Le résultat classé est « ${label} », observé après l'action, avec une période témoin absente de ce relevé.` }).length).toBeGreaterThan(0);
  });
});
