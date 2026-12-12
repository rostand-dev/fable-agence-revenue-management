/**
 * Réponses du faux serveur de modèle pour les tests de bout en bout (E2E) : valides, déterministes et sans aucun chiffre inventé.
 * Chaque tâche est reconnue par une phrase de son prompt système. Une tâche inconnue reçoit une réponse inexploitable (l'application doit alors se replier).
 */
import type { FakeLlmReply, FakeLlmRequest } from "./fake-llm-server";

/** Faits de l'espace reçus par un agent en conversation (« Faits de l'espace » dans son prompt) : le faux modèle les restitue, pour vérifier de bout en bout ce qu'il a reçu. */
function contextEcho(req: FakeLlmRequest): string | null {
  if (!req.system.includes("Faits de l'espace")) return null;
  // seule la DERNIÈRE question compte (l'historique d'un fournisseur sans messages est aplati dans `user`) : les autres tests partagent la conversation du compte de démo
  const q = req.user.trim().toLowerCase();
  if (q.endsWith("liste les sections de ton périmètre de données")) return "Sections reçues : " + Array.from(req.system.matchAll(/^## (.+)$/gm)).map((m) => m[1]).join(" | ") + ".";
  if (q.endsWith("quels sont les noms de logement connus ?")) {
    const block = req.system.split("## logements du portefeuille\n")[1]?.split("\n\n")[0] ?? "";
    const names = Array.from(block.matchAll(/^- (.+?) \(/gm)).map((m) => m[1]);
    return names.length ? "Logements connus : " + names.join(", ") + "." : "Aucun logement dans mon périmètre.";
  }
  return null;
}

export function e2eFakeReply(req: FakeLlmRequest): FakeLlmReply {
  const echo = contextEcho(req);
  if (echo) return echo;
  if (req.body?.stream) return "Réponse de test de l'agent, fondée sur les faits du dossier.";
  // chat d'un agent servi en un seul bloc (fournisseurs autres qu'Anthropic)
  if (req.system.includes("Tu réponds au propriétaire en 2 à 5 phrases")) return "Réponse de test de l'agent, fondée sur les faits du dossier.";
  if (req.system.includes("analyste marché")) {
    const ids = Array.from(req.user.matchAll(/^(E\d{1,2}) \[/gm)).map((m) => m[1]);
    if (ids.length === 0) return "{}";
    return JSON.stringify({
      findings: [{ statement: "Les pièces citées décrivent la situation observée sur la période étudiée.", evidence: ids.slice(0, 2), confidence: "MOYENNE" }],
      unknowns: [], hypotheses: [],
    });
  }
  if (req.system.includes("stratège tarifaire") || req.system.includes("responsable distribution et promotions")) {
    const ids = Array.from(req.user.matchAll(/^(O\d{1,2}) /gm)).map((m) => m[1]);
    if (ids.length === 0) return "{}";
    const verdictOf = (id: string) => /verdict de l'auditeur : (\w+)/.exec(req.user.split("\n").find((l) => l.startsWith(id + " ")) ?? "")?.[1];
    return JSON.stringify({ opinions: ids.map((id) => ({
      option: id, stance: verdictOf(id) === "APPROVE" ? "FAVORABLE" : verdictOf(id) === "REJECT" ? "DEFAVORABLE" : "RESERVES",
      rationale: "Cette option a été simulée puis auditée par le moteur, son avis suit le verdict de l'auditeur.", watchpoints: ["Mesurer l'effet sur la fenêtre d'observation prévue."],
    })) });
  }
  // Théo : bilan mensuel (reprend les mentions demandées et nomme la première tendance des faits, sans aucun chiffre)
  if (req.system.includes("brouillon du bilan mensuel")) {
    const mentions = Array.from(req.user.matchAll(/^MENTION À CONSERVER : (.+)$/gm)).map((m) => m[1]);
    const unknown = /^Texte d'inconnue à reprendre : (.+)$/m.exec(req.user)?.[1] ?? "";
    const trend = /tendance[^:\n]*: (croissante|décroissante|stable)/i.exec(req.user)?.[1]?.toLowerCase();
    return JSON.stringify({ paragraphs: [
      `Ce bilan décrit le mois à partir des chiffres certifiés du rapport${trend ? `, avec une tendance ${trend} pour le revenu` : ""}.`,
      "Les canaux, le marché et les décisions du mois sont repris tels qu'ils figurent dans les faits.",
      `${unknown} ${mentions.join(" ")}`.trim() + " Les actions mesurées sont décrites sans leur attribuer d'effet.",
    ] });
  }
  // Théo : lecture d'une mesure (nomme le résultat du moteur, rappelle l'absence de période témoin)
  if (req.system.includes("lecture d'une mesure d'action")) {
    const outcome = /Résultat classé par le moteur : (.+)$/m.exec(req.user)?.[1]?.toLowerCase() ?? "non concluant";
    return JSON.stringify({ reading: `Le résultat classé est « ${outcome} » : il décrit ce qui s'est passé après l'action, sans période témoin, et ne prouve pas que l'action en soit la cause.` });
  }
  if (req.system.includes("auditeur indépendant")) return JSON.stringify({ concern: false, reason: "", evidence: [] });
  if (req.system.includes("directrice du revenue management")) {
    return JSON.stringify({ summary: "Le rythme de réservation observé sur la période étudiée justifie un examen de ce dossier.", recommendation: "Retenir l'option du moteur, déjà simulée et auditée.", caveats: ["Le montant affiché est une simulation."] });
  }
  return "{}";
}
