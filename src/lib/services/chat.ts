import { and, desc, eq, isNull } from "drizzle-orm";
import { db, newId, schema } from "@/db";
import { AGENT_BY_ID, agentName, type AgentId } from "../agents/registry";
import { callLlm, HOUSE_RULES, PROMPT_VERSION, type LlmConfig, type LlmResult } from "../agents/llm";
import { trimToLastSentence } from "../agents/text";
import { resolveRouting } from "../agents/llm-config";
import type { GatewayTarget } from "../agents/gateway";
import { maskPii } from "../privacy/pii";
import { costOfTried, getPriceBook } from "../llm-registry/pricebook";
import { fmtPeriod } from "../dates";
import { signedEuro } from "../format";
import type { Candidate } from "../engine/types";
import { buildAgentSections, packText, type PackSection } from "../agents/context-pack";
import { roleDomains } from "../agents/scope";
import type { Role } from "../rbac";

const { chatMessages, opportunities, agentRuns, tenants, properties } = schema;

const RESERVED_TO_TEAM = "Les contrôles internes de l'auditeur et les écarts simulés sont réservés à l'équipe qui gère vos logements. Je peux vous expliquer la recommandation et les preuves du dossier.";
export function deterministicAnswer(agentId: AgentId, q: string, o: typeof opportunities.$inferSelect | null, sections: PackSection[] = [], role: Role = "OWNER"): string {
  const a = AGENT_BY_ID[agentId], t = q.toLowerCase();
  if (o) {
    const cands = o.candidates as Candidate[], sel = cands[o.selected];
    // contrôles internes (avis de l'auditeur) : réservés aux rôles qui voient le domaine « controle » (audit SEC-006)
    if (!roleDomains(role).includes("controle") && /inaction|rien|attendre|risque|plancher|audit|veto/.test(t)) return RESERVED_TO_TEAM;
    if (/inaction|rien|attendre/.test(t)) {
      const na = cands.find((c) => c.type === "NO_ACTION");
      if (!na) return "L'inaction n'a pas été instruite sur ce dossier.";
      const fail = na.audit.rules.find((r) => r.outcome !== "PASS");
      return `Si rien n'est décidé, la situation actuelle est maintenue. ${na.detail} ${fail ? "Avis de l'auditeur : " + fail.detail : "L'auditeur ne relève aucun garde-fou violé par l'inaction."}`;
    }
    if (/preuve|source|donn[ée]e/.test(t)) return "Pièces du dossier : " + (o.diagnosis.evidence as any[]).map((e) => `${e.label} — ${e.value} (${e.source})`).join(" ; ") + ".";
    if (/risque|plancher|audit|veto/.test(t)) return `Verdict de l'auditeur sur l'option retenue : ${sel.audit.verdict === "APPROVE" ? "conforme" : sel.audit.verdict === "REJECT" ? "rejetée" : "validation commentée requise"}. ` + sel.audit.rules.map((r) => `${r.label} : ${r.detail}`).join(" ");
    if (/pourquoi|expliqu|cause|raison/.test(t)) return `${o.narrative?.summary ?? ""} ${o.narrative?.recommendation ?? ""} Diagnostic : ${o.diagnosis.primaryLabel}. ${o.diagnosis.confidenceNote}`;
    return `Je peux répondre ici sur quatre points du dossier ${o.code} : pourquoi cette recommandation, ce qui se passe en cas d'inaction, les preuves, et l'avis de l'auditeur. Les réponses libres demandent une clé API (voir Paramètres › IA & modèles › Clés fournisseurs) ; sans elle, je m'en tiens aux faits du dossier.`;
  }
  const portfolio = sections.find((x) => x.domain === "portefeuille");
  if (portfolio && /logement|\bbiens?\b|appartement|propri[ée]t[ée]|portefeuille/.test(t) && !/fais|rôle|mission/.test(t)) return "Voici ce que je vois dans votre espace. " + portfolio.lines.join(" ");
  if (/fais|rôle|mission|sers/.test(t)) return `${a.mission} Mes droits : ${a.rights}`;
  if (/limite|jamais|interdit/.test(t)) return "Mes limites : " + a.limits.join(" ; ") + ".";
  if (/quand|cadence|fréquence/.test(t)) return `Cadence : ${a.cadence}.`;
  return `Je réponds ici seulement sur mon rôle, mes limites et ma cadence (les réponses libres demandent un modèle de langage : voir Paramètres › IA & modèles). Mission : ${a.mission}`;
}

/** Longueur maximale d'une réponse de chat : assez large pour finir ses phrases, la consigne garde les réponses courtes. */
export const CHAT_MAX_TOKENS = 1000;

export type ChatContext = {
  tenantId: string; agentId: AgentId; opportunityId: string | null; question: string;
  /** Anthropic : réponse en flux */ llm: LlmConfig | null;
  /** Autre fournisseur : réponse d'un seul bloc */ other: GatewayTarget | null; system: string; messages: { role: "user" | "assistant"; content: string }[]; fallback: string;
};
export type ChatAnswer = { id: string; content: string; mode: "LLM" | "DETERMINISTIC"; createdAt: Date };

/**
 * Ligne d'une option dans le contexte du modèle. Le rôle lecture seule du propriétaire (OWNER_VIEWER) ne voit ni les contrôles internes (verdict et règles de l'auditeur) ni les écarts
 * de contribution simulés : ces faits relèvent des domaines « controle » et « tarif », que `roleDomains` lui retire. Sans ce filtre, le dossier ouvert contournait le cloisonnement (audit SEC-006).
 */
export function optionLine(c: Candidate, selected: boolean, role: Role): string {
  const head = `- ${selected ? "[retenue] " : ""}${c.label}`;
  const domains = roleDomains(role);
  if (!domains.includes("controle") || !domains.includes("tarif")) return head;
  return `${head} — écart de contribution simulé ${signedEuro(c.expectedDeltaCents)} — audit ${c.audit.verdict}${c.audit.rules.filter((r) => r.outcome !== "PASS").map((r) => " · " + r.detail).join("")}`;
}

/** Prépare un échange : enregistre la question, rassemble le contexte et la réponse de repli. Rien n'est envoyé au fournisseur. */
export async function prepareChat(tenantId: string, agentIdRaw: string, opportunityId: string | null, question: string, role: Role = "OWNER_VIEWER"): Promise<ChatContext> {
  const agentId = (AGENT_BY_ID[agentIdRaw as AgentId] ? agentIdRaw : "direction") as AgentId;
  const a = AGENT_BY_ID[agentId];
  const [t] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
  const o = opportunityId ? (await db.select().from(opportunities).where(and(eq(opportunities.id, opportunityId), eq(opportunities.tenantId, tenantId))))[0] ?? null : null;
  const history = (await db.select().from(chatMessages).where(and(eq(chatMessages.tenantId, tenantId), eq(chatMessages.agentId, agentId), opportunityId ? eq(chatMessages.opportunityId, opportunityId) : isNull(chatMessages.opportunityId))).orderBy(desc(chatMessages.createdAt)).limit(8)).reverse();
  await db.insert(chatMessages).values({ id: newId("msg"), tenantId, agentId, opportunityId: o ? opportunityId : null, role: "user", content: question });
  // faits de l'espace limités au périmètre de l'agent et aux droits de l'utilisateur (Lina voit tout, un spécialiste son domaine)
  const sections = await buildAgentSections(tenantId, agentId, role, o ? ["portefeuille"] : undefined);
  const fallback = deterministicAnswer(agentId, question, o, sections, role);
  // routeur : modèle économique qualifié d'une clé du propriétaire, ou son choix manuel (Anthropic en flux, les autres fournisseurs d'un seul bloc) ; plafond mensuel atteint = mode règles
  const routing = await resolveRouting(tenantId, agentId, { task: "chat" });
  const first = routing.targets[0];
  const llm: LlmConfig | null = first && first.provider.id === "anthropic" ? { apiKey: first.apiKey, model: first.model, source: "utilisateur" } : null;
  const other: GatewayTarget | null = first && first.provider.id !== "anthropic" && first.provider.id !== "scripted" ? first : null;
  let system = "";
  if (llm || other) {
    let context = `Ton poste : ${a.title}. Mission : ${a.mission}\nResponsabilités : ${a.responsibilities.join(" ; ")}\nDroits : ${a.rights}\nLimites : ${a.limits.join(" ; ")}`;
    const pack = packText(sections);
    if (o) {
      const [p] = await db.select().from(properties).where(eq(properties.id, o.propertyId));
      context += `\n\nDossier ${o.code} — ${p?.name} — ${o.title}\nPériode : ${fmtPeriod(o.stayFrom, o.stayTo)}\nSignal : ${o.signals.signalText}\nDiagnostic : ${o.diagnosis.primaryLabel} (confiance ${o.diagnosis.confidence})\nPreuves : ${(o.diagnosis.evidence as any[]).map((e) => `${e.label} : ${e.value}`).join(" | ")}\nOptions :\n` +
        (o.candidates as Candidate[]).map((c, i) => optionLine(c, i === o.selected, role)).join("\n");
    } else {
      const runs = await db.select().from(agentRuns).where(and(eq(agentRuns.tenantId, tenantId), eq(agentRuns.agentId, agentId))).orderBy(desc(agentRuns.createdAt)).limit(6);
      context += "\n\nTon activité récente :\n" + runs.map((r) => "- " + r.summary).join("\n");
    }
    if (pack) context += "\n\nFaits de l'espace (ta seule source de données, limitée à ton périmètre ; tout ce qui n'y figure pas est hors de ton périmètre ou inconnu) :\n" + pack;
    system = `Tu es ${agentName(agentId, t?.settings?.agentNames)}, ${a.title.toLowerCase()} dans une agence de revenue management pour locations de courte durée. Tu réponds au propriétaire en 2 à 5 phrases, 120 mots au maximum, et tu termines toujours tes phrases.\n${HOUSE_RULES}\nSi la question sort de ton poste, dis quel collègue de l'agence est compétent. Si une donnée manque pour répondre, dis-le.\n\n${context}`;
  }
  return { tenantId, agentId, opportunityId: o ? opportunityId : null, question, llm, other, system, fallback,
    messages: [...history.map((m) => ({ role: m.role === "user" ? "user" as const : "assistant" as const, content: m.content })), { role: "user" as const, content: question }] };
}

/** Message unique d'un échange pour un fournisseur sans historique de messages : échanges précédents puis nouvelle question. */
export const flattenChat = (messages: ChatContext["messages"]): string => {
  const last = messages[messages.length - 1], before = messages.slice(0, -1);
  return (before.length ? "Échanges précédents :\n" + before.map((m) => (m.role === "user" ? "Propriétaire : " : "Vous : ") + m.content).join("\n") + "\n\nNouvelle question du propriétaire : " : "") + last.content;
};

/** Réponse d'un fournisseur autre qu'Anthropic, en texte libre (jamais de mode JSON), texte masqué comme partout (US-034). En flux si `onText` est fourni et que le fournisseur le permet, sinon d'un bloc. */
export async function completeOther(c: ChatContext, onText?: (chunk: string) => void): Promise<LlmResult> {
  const t = c.other!, started = Date.now();
  const req = { model: t.model, system: maskPii(c.system), user: maskPii(flattenChat(c.messages)), maxTokens: CHAT_MAX_TOKENS, timeoutMs: 45000, json: false };
  const r = onText && t.provider.stream ? await t.provider.stream(t.apiKey, req, onText) : await t.provider.complete(t.apiKey, req);
  return { text: r.text, inputTokens: r.inputTokens, outputTokens: r.outputTokens, durationMs: Date.now() - started, model: t.model, stopReason: r.truncated ? "max_tokens" : null, truncated: r.truncated };
}

/** Enregistre la réponse (et la trace d'activité). `r` = résultat du modèle, `err` = échec du fournisseur, aucun des deux = mode règles. */
export async function finishChat(c: ChatContext, r: LlmResult | null, err?: unknown): Promise<ChatAnswer> {
  let answer = c.fallback, mode: "LLM" | "DETERMINISTIC" = "DETERMINISTIC";
  const used = c.llm ?? c.other;
  if (used && r) {
    // coût réel au prix validé du jour (null si prix inconnu) : il compte dans le plafond mensuel
    const cost = costOfTried([{ model: r.model, outcome: "OK", inputTokens: r.inputTokens ?? undefined, outputTokens: r.outputTokens ?? undefined }], await getPriceBook());
    if (r.text) { answer = r.truncated ? trimToLastSentence(r.text) : r.text; mode = "LLM"; }
    await db.insert(agentRuns).values({ id: newId("run"), tenantId: c.tenantId, agentId: c.agentId, opportunityId: c.opportunityId, operation: "chat", mode: "LLM", model: r.model, promptVersion: PROMPT_VERSION,
      summary: r.truncated ? "Réponse à une question du propriétaire, raccourcie à la dernière phrase complète (limite de longueur atteinte)." : "Réponse à une question du propriétaire.", inputTokens: r.inputTokens, outputTokens: r.outputTokens, durationMs: r.durationMs,
      provider: c.llm ? "anthropic" : c.other!.provider.id, costUsd: cost.costUsd === null ? null : String(cost.costUsd), priceSnapshotId: cost.snapshotId });
  } else if (used && err) {
    answer = "Le modèle de langage n'a pas répondu pour le moment : voici ce que je peux dire sans lui. " + c.fallback;
    await db.insert(agentRuns).values({ id: newId("run"), tenantId: c.tenantId, agentId: c.agentId, opportunityId: c.opportunityId, operation: "chat", mode: "DETERMINISTIC", model: used.model, provider: c.llm ? "anthropic" : c.other!.provider.id, summary: "Réponse en repli déterministe : fournisseur LLM indisponible.", error: String((err as any)?.message ?? err).slice(0, 200) });
  }
  const id = newId("msg"), createdAt = new Date();
  await db.insert(chatMessages).values({ id, tenantId: c.tenantId, agentId: c.agentId, opportunityId: c.opportunityId, role: "agent", content: answer, mode, createdAt });
  return { id, content: answer, mode, createdAt };
}

/** Question à un agent (sans JavaScript côté navigateur). La réponse est une interprétation rattachée au dossier, jamais une pièce de preuve. */
export async function askAgent(tenantId: string, agentIdRaw: string, opportunityId: string | null, question: string, role: Role = "OWNER_VIEWER"): Promise<void> {
  const c = await prepareChat(tenantId, agentIdRaw, opportunityId, question, role);
  let r: LlmResult | null = null, err: unknown;
  if (c.llm) { try { r = await callLlm(c.llm, { system: c.system, messages: c.messages, maxTokens: CHAT_MAX_TOKENS }); } catch (e) { err = e; } }
  else if (c.other) { try { r = await completeOther(c); } catch (e) { err = e; } }
  await finishChat(c, r, err);
}
