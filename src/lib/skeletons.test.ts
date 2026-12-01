import { describe, expect, it } from "vitest";
import { skeletonFor } from "./skeletons";

describe("silhouettes de chargement", () => {
  it("couvre les écrans les plus lourds et désigne le logement ou le dossier", () => {
    expect(skeletonFor("/")).toEqual({ kind: "opportunites" });
    expect(skeletonFor("/portefeuille")).toEqual({ kind: "tableau" });
    expect(skeletonFor("/historique")).toEqual({ kind: "historique" });
    expect(skeletonFor("/integrations")).toEqual({ kind: "integrations" });
    expect(skeletonFor("/logements/prop_abc")).toEqual({ kind: "logement", id: "prop_abc" });
    expect(skeletonFor("/dossier/S-2612-06")).toEqual({ kind: "dossier", code: "S-2612-06" });
  });
  it("suit l'adresse complète : rubriques de la fiche, écrans réservés à l'ordinateur", () => {
    expect(skeletonFor("/logements/prop_abc?tab=apercu")).toEqual({ kind: "logement", id: "prop_abc" });
    expect(skeletonFor("/logements/prop_abc?tab=economie")).toBeNull();
    expect(skeletonFor("/logements/prop_abc?tab=historique", true)).toBeNull();
    expect(skeletonFor("/dossier/S-1?option=2", true)).toEqual({ kind: "dossier", code: "S-1" });
    expect(skeletonFor("/integrations", true)).toBeNull();
    expect(skeletonFor("/?f=toutes", true)).toEqual({ kind: "opportunites" });
  });
  it("ne casse pas sur un code mal encodé", () => {
    expect(skeletonFor("/dossier/%zz")).toEqual({ kind: "dossier", code: "%zz" });
  });
  it("ne couvre ni la liste, ni la création, ni les sous-pages", () => {
    for (const chemin of ["/logements", "/logements/nouveau", "/logements/prop_abc/couts", "/integrations/superhote", "/alertes", "/dossier", "/toString"])
      expect(skeletonFor(chemin), chemin).toBeNull();
  });
});
