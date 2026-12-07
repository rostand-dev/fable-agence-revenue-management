/**
 * Passerelle LLM multi-fournisseur à sorties JSON (US-070, blueprint ADR-004).
 *
 * Une seule porte d'entrée pour tout ce que les agents demandent à un modèle de langage :
 *  - un FOURNISSEUR est un adaptateur minimal (`LlmProvider`) : Anthropic, OpenAI, Mistral, Agnes AI ou scripté (tests, golden cases) ;
 *  - une CIBLE (`GatewayTarget`) = un fournisseur + la clé DU PROPRIÉTAIRE chez ce fournisseur + un modèle ; la liste de cibles est ordonnée : en cas d'échec, la suivante prend le relais.
 *    Le serveur ne détient aucune clé de modèle : une donnée n'est jamais envoyée à un fournisseur pour lequel le propriétaire n'a pas saisi sa propre clé ;
 *  - la SORTIE est toujours un objet JSON validé par un schéma Zod. Une sortie invalide déclenche une seule demande de correction, puis un changement de cible ;
 *  - tout texte envoyé est masqué avant l'appel (US-034), quel que soit le fournisseur ;
 *  - la passerelle n'échoue jamais en exception : elle renvoie `{ ok: false, kind }` et l'appelant retombe sur son repli déterministe.
 *
 * Règle d'architecture (ADR-005) : un modèle rédige, classe ou commente ; il ne calcule aucun montant et n'écrit nulle part.
 * Ce module ne connaît ni la base ni les adaptateurs d'écriture : il ne peut donc rien exécuter.
 */
import { z } from "zod";
import { maskPii } from "../privacy/pii";
import { toOneMinApiModel, type ProviderKey } from "../llm-registry/catalog";
import { callLlm, LlmError } from "./llm";
import { AGNES_LABEL, agnesHttpError, errorCodeOf, parseRetryAfter, readErrorBody } from "./agnes";
import { agnesBase, oneMinAiBase } from "../llm-registry/config";

export type ProviderId = ProviderKey | "scripted";
/** `json: false` = réponse en texte libre (conversation) : aucun mode JSON n'est demandé au fournisseur. Défaut : mode JSON (tâches structurées). */
export type ProviderRequest = { model: string; system: string; user: string; maxTokens: number; timeoutMs: number; json?: boolean };
export type ProviderReply = { text: string; inputTokens: number | null; outputTokens: number | null; truncated: boolean };
export interface LlmProvider {
  id: ProviderId;
  complete(apiKey: string, req: ProviderRequest): Promise<ProviderReply>;
  /** Réponse en flux (texte libre, utilisée par le chat) : `onText` reçoit chaque morceau dès qu'il arrive. Absent = le fournisseur répond d'un bloc. */
  stream?(apiKey: string, req: ProviderRequest, onText: (chunk: string) => void): Promise<ProviderReply>;
}

/** Un fournisseur, la clé du propriétaire et le modèle demandé. */
export type GatewayTarget = { provider: LlmProvider; apiKey: string; model: string; source: "utilisateur" };

// ───────────────────────── Fournisseurs ─────────────────────────

/** Anthropic : réutilise le transport existant (`callLlm`), donc les mêmes messages d'erreur clairs et le même masquage. */
export const anthropicProvider: LlmProvider = {
  id: "anthropic",
  async complete(apiKey, req) {
    const r = await callLlm({ apiKey, model: req.model, source: "utilisateur" }, { system: req.system, messages: [{ role: "user", content: req.user }], maxTokens: req.maxTokens, timeoutMs: req.timeoutMs });
    return { text: r.text, inputTokens: r.inputTokens, outputTokens: r.outputTokens, truncated: r.truncated };
  },
};

/** Texte d'un `content` « chat completions » : chaîne, ou morceaux typés (Mistral, Agnes). */
const contentText = (content: unknown): string => (typeof content === "string" ? content : Array.isArray(content) ? content.map((c: any) => (typeof c?.text === "string" ? c.text : "")).join("") : "");

/**
 * Réponse en flux d'une API « chat completions » compatible OpenAI (OpenAI, Mistral, Agnes AI) : lit les événements SSE `data: {...}` jusqu'à `[DONE]`.
 * Le délai est un délai d'inactivité (renouvelé à chaque morceau reçu), pas une durée totale. Les erreurs HTTP sont traduites par `httpError` du fournisseur.
 */
async function streamChatCompletions(o: { label: string; url: string; apiKey: string; req: ProviderRequest; extraBody?: Record<string, unknown>; httpError: (res: Response) => Promise<LlmError> }, onText: (chunk: string) => void): Promise<ProviderReply> {
  const { label, req } = o, ctrl = new AbortController();
  let timer = setTimeout(() => ctrl.abort(), req.timeoutMs);
  let res: Response;
  try {
    res = await fetch(o.url, {
      method: "POST", signal: ctrl.signal, cache: "no-store", redirect: "error",
      headers: { authorization: "Bearer " + o.apiKey, "content-type": "application/json", accept: "text/event-stream" },
      body: JSON.stringify({ model: req.model, stream: true, ...o.extraBody, messages: [{ role: "system", content: req.system }, { role: "user", content: req.user }] }),
    });
  } catch (e: any) {
    clearTimeout(timer);
    throw new LlmError(e?.name === "AbortError" ? `${label} n'a pas répondu à temps.` : `${label} est injoignable depuis le serveur.`);
  }
  if (!res.ok) { const err = await o.httpError(res); clearTimeout(timer); throw err; }
  if (!res.body) { clearTimeout(timer); throw new LlmError(`Réponse ${label} illisible ou trop lente.`); }
  // un fournisseur relayé peut ignorer « stream » et répondre d'un bloc (JSON) : un seul morceau
  if (/application\/json/i.test(res.headers.get("content-type") ?? "")) {
    try {
      const data: any = await res.json(), choice = data?.choices?.[0], text = contentText(choice?.message?.content).trim();
      if (text) onText(text);
      return { text, inputTokens: data?.usage?.prompt_tokens ?? Math.ceil((req.system.length + req.user.length) / 4), outputTokens: data?.usage?.completion_tokens ?? Math.ceil(text.length / 4), truncated: choice?.finish_reason === "length" };
    } catch { throw new LlmError(`Réponse ${label} illisible ou trop lente.`); } finally { clearTimeout(timer); }
  }
  let text = "", inputTokens: number | null = null, outputTokens: number | null = null, finish: string | null = null, buf = "", done = false;
  const handle = (block: string) => {
    for (const line of block.split("\n")) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (!data) continue;
      if (data === "[DONE]") { done = true; return; }
      let ev: any;
      try { ev = JSON.parse(data); } catch { continue; }
      if (ev?.error) throw new LlmError(`${label} a interrompu la réponse.`); // message du fournisseur jamais relayé : il peut citer un fragment de la clé
      const choice = ev?.choices?.[0], piece = contentText(choice?.delta?.content);
      if (piece) { text += piece; onText(piece); }
      if (choice?.finish_reason) finish = choice.finish_reason;
      if (ev?.usage) { inputTokens = ev.usage.prompt_tokens ?? inputTokens; outputTokens = ev.usage.completion_tokens ?? outputTokens; }
    }
  };
  const reader = res.body.getReader(), dec = new TextDecoder();
  try {
    while (!done) {
      const { done: end, value } = await reader.read();
      if (end) break;
      clearTimeout(timer); timer = setTimeout(() => ctrl.abort(), req.timeoutMs);
      buf += dec.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      let i: number;
      while ((i = buf.indexOf("\n\n")) >= 0 && !done) { handle(buf.slice(0, i)); buf = buf.slice(i + 2); }
    }
    buf += dec.decode(); // vide le décodeur : un dernier caractère multi-octets n'est pas perdu
    if (!done && buf.trim()) handle(buf);
  } catch (e: any) {
    if (e instanceof LlmError) { (e as any).partial = text; throw e; }
    // coupure en cours de route : le texte déjà reçu est joint à l'erreur (`partial`) pour que l'appelant le garde
    const err = new LlmError(e?.name === "AbortError" ? `${label} a cessé de répondre.` : `La connexion à ${label} a été interrompue.`);
    (err as any).partial = text;
    throw err;
  } finally {
    clearTimeout(timer);
    // sortie anticipée ([DONE], erreur) : la connexion est coupée, le fournisseur ne génère plus (ni ne facture) la suite
    ctrl.abort(); reader.cancel().catch(() => {});
  }
  // certains fournisseurs n'envoient pas l'usage dans le flux : estimation (≈ 4 caractères par jeton), jamais un coût nul
  if (outputTokens === null) outputTokens = Math.ceil(text.length / 4);
  if (inputTokens === null) inputTokens = Math.ceil((req.system.length + req.user.length) / 4);
  return { text: text.trim(), inputTokens, outputTokens, truncated: finish === "length" || finish === "model_length" };
}

const openaiBase = () => (process.env.OPENAI_API_BASE || "https://api.openai.com").replace(/\/$/, "");

const openaiHttpError = async (res: Response): Promise<LlmError> => {
  const quota = res.status === 429 && /insufficient_quota|exceeded your current quota|billing/i.test(await readErrorBody(res));
  return new LlmError(quota ? "Solde ou quota épuisé chez OpenAI : vérifiez votre offre sur leur plateforme." : res.status === 401 ? "Clé API refusée par OpenAI." : res.status === 429 ? "Trop de requêtes vers OpenAI." : `OpenAI a répondu par une erreur (HTTP ${res.status}).`, quota ? 402 : res.status);
};
/** OpenAI (API « chat completions »), avec la clé du propriétaire : mode JSON par défaut (`generateJson`), texte libre et flux pour le chat. Les données personnelles sont masquées avant l'appel par l'appelant. */
export const openaiProvider: LlmProvider = {
  id: "openai",
  stream: (apiKey, req, onText) => streamChatCompletions({ label: "OpenAI", url: openaiBase() + "/v1/chat/completions", apiKey, req, extraBody: { max_completion_tokens: req.maxTokens, stream_options: { include_usage: true } }, httpError: openaiHttpError }, onText),
  async complete(apiKey, req) {
    const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), req.timeoutMs);
    let res: Response;
    try {
      res = await fetch(openaiBase() + "/v1/chat/completions", {
        method: "POST", signal: ctrl.signal, cache: "no-store", redirect: "error",
        headers: { authorization: "Bearer " + apiKey, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ model: req.model, max_completion_tokens: req.maxTokens, ...(req.json === false ? {} : { response_format: { type: "json_object" } }), messages: [{ role: "system", content: req.system }, { role: "user", content: req.user }] }),
      });
    } catch (e: any) {
      clearTimeout(timer);
      throw new LlmError(e?.name === "AbortError" ? "OpenAI n'a pas répondu à temps." : "OpenAI est injoignable depuis le serveur.");
    }
    if (!res.ok) { const err = await openaiHttpError(res); clearTimeout(timer); throw err; }
    let data: any;
    try { data = await res.json(); } catch { throw new LlmError("Réponse OpenAI illisible ou trop lente."); } finally { clearTimeout(timer); }
    const choice = data?.choices?.[0];
    return {
      text: typeof choice?.message?.content === "string" ? choice.message.content.trim() : "",
      inputTokens: data?.usage?.prompt_tokens ?? null, outputTokens: data?.usage?.completion_tokens ?? null, truncated: choice?.finish_reason === "length",
    };
  },
};

const mistralBase = () => (process.env.MISTRAL_API_BASE || "https://api.mistral.ai").replace(/\/$/, "");

/** Mistral (API « chat completions » compatible, mode JSON), avec la clé du propriétaire. Même masquage que les autres : tout passe par `generateJson`. */
const mistralHttpError = async (res: Response): Promise<LlmError> => {
  const quota = res.status === 429 && /insufficient_quota|exceeded your current quota|billing/i.test(await readErrorBody(res));
  return new LlmError(quota ? "Solde ou quota épuisé chez Mistral : vérifiez votre offre sur leur plateforme." : res.status === 401 ? "Clé API refusée par Mistral." : res.status === 429 ? "Trop de requêtes vers Mistral." : `Mistral a répondu par une erreur (HTTP ${res.status}).`, quota ? 402 : res.status);
};
export const mistralProvider: LlmProvider = {
  id: "mistral",
  stream: (apiKey, req, onText) => streamChatCompletions({ label: "Mistral", url: mistralBase() + "/v1/chat/completions", apiKey, req, extraBody: { max_tokens: req.maxTokens }, httpError: mistralHttpError }, onText),
  async complete(apiKey, req) {
    const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), req.timeoutMs);
    let res: Response;
    try {
      res = await fetch(mistralBase() + "/v1/chat/completions", {
        method: "POST", signal: ctrl.signal, cache: "no-store", redirect: "error",
        headers: { authorization: "Bearer " + apiKey, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ model: req.model, max_tokens: req.maxTokens, ...(req.json === false ? {} : { response_format: { type: "json_object" } }), messages: [{ role: "system", content: req.system }, { role: "user", content: req.user }] }),
      });
    } catch (e: any) {
      clearTimeout(timer);
      throw new LlmError(e?.name === "AbortError" ? "Mistral n'a pas répondu à temps." : "Mistral est injoignable depuis le serveur.");
    }
    if (!res.ok) { const err = await mistralHttpError(res); clearTimeout(timer); throw err; }
    let data: any;
    try { data = await res.json(); } catch { throw new LlmError("Réponse Mistral illisible ou trop lente."); } finally { clearTimeout(timer); }
    const choice = data?.choices?.[0];
    const content = choice?.message?.content;
    // Mistral peut renvoyer le contenu en morceaux typés
    const text = typeof content === "string" ? content : Array.isArray(content) ? content.map((c: any) => (typeof c?.text === "string" ? c.text : "")).join("") : "";
    return {
      text: text.trim(),
      inputTokens: data?.usage?.prompt_tokens ?? null, outputTokens: data?.usage?.completion_tokens ?? null, truncated: choice?.finish_reason === "length",
    };
  },
};

/**
 * Modèles Agnes qui ont refusé le mode JSON (`response_format`) : la passerelle ne le leur redemande plus jusqu'au redémarrage.
 * Sans mode JSON, la consigne JSON du prompt et la validation par schéma de `generateJson` suffisent (une sortie invalide fait monter de niveau).
 */
const agnesNoJsonMode = new Set<string>();
export const resetAgnesJsonMode = () => agnesNoJsonMode.clear();

/** Agnes AI (API « chat completions » compatible OpenAI), avec la clé du propriétaire. Même masquage que les autres : tout passe par `generateJson`. */
const agnesStreamError = async (res: Response): Promise<LlmError> => {
  const code = errorCodeOf(await readErrorBody(res));
  return res.status === 401 ? new LlmError(`Clé API refusée par ${AGNES_LABEL}.`, 401)
    : res.status === 403 && code !== "insufficient_user_quota" ? new LlmError(`Accès refusé par ${AGNES_LABEL} pour ce modèle (offre ou droits de la clé).`, 403)
    : agnesHttpError(res.status, code, parseRetryAfter(res.headers.get("retry-after")));
};
export const agnesProvider: LlmProvider = {
  id: "agnes",
  stream: (apiKey, req, onText) => streamChatCompletions({ label: AGNES_LABEL, url: agnesBase() + "/v1/chat/completions", apiKey, req, extraBody: { max_tokens: req.maxTokens }, httpError: agnesStreamError }, onText),
  async complete(apiKey, req) {
    // un seul délai pour tout l'appel, nouvel essai sans mode JSON et lecture de la réponse compris
    const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), req.timeoutMs);
    const send = async (jsonMode: boolean): Promise<Response> => {
      try {
        return await fetch(agnesBase() + "/v1/chat/completions", {
          method: "POST", signal: ctrl.signal, cache: "no-store", redirect: "error",
          headers: { authorization: "Bearer " + apiKey, "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ model: req.model, max_tokens: req.maxTokens, ...(jsonMode ? { response_format: { type: "json_object" } } : {}), messages: [{ role: "system", content: req.system }, { role: "user", content: req.user }] }),
        });
      } catch (e: any) {
        clearTimeout(timer);
        throw new LlmError(e?.name === "AbortError" ? `${AGNES_LABEL} n'a pas répondu à temps.` : `${AGNES_LABEL} est injoignable depuis le serveur.`);
      }
    };
    const jsonMode = req.json !== false && !agnesNoJsonMode.has(req.model);
    let res = await send(jsonMode);
    // mode JSON non documenté chez Agnes : une requête refusée (400 / 422) est renvoyée une fois sans lui
    if (jsonMode && (res.status === 400 || res.status === 422)) {
      const why = await readErrorBody(res);
      // modèle non textuel (images, vidéo) appelé en chat : un nouvel essai ne servirait à rien
      if (/image model|video model|not a chat model/i.test(why)) { clearTimeout(timer); throw new LlmError(`Ce modèle ${AGNES_LABEL} n'est pas un modèle de texte : choisissez-en un autre pour cet agent.`, res.status); }
      res = await send(false);
      // mémorisé seulement si le refus visait bien le mode JSON (un prompt trop long, par exemple, ne doit pas le couper pour tout le monde)
      if (res.ok && /response_format|json_object|json mode/i.test(why)) agnesNoJsonMode.add(req.model);
    }
    if (!res.ok) {
      // code d'erreur Agnes (lu sur 4 Kio au plus) : distingue un solde épuisé (403 « insufficient_user_quota ») d'un vrai refus d'accès
      const code = errorCodeOf(await readErrorBody(res));
      clearTimeout(timer);
      throw res.status === 401 ? new LlmError(`Clé API refusée par ${AGNES_LABEL}.`, 401)
        : res.status === 403 && code !== "insufficient_user_quota" ? new LlmError(`Accès refusé par ${AGNES_LABEL} pour ce modèle (offre ou droits de la clé).`, 403)
        : agnesHttpError(res.status, code, parseRetryAfter(res.headers.get("retry-after")));
    }
    let data: any;
    try { data = await res.json(); } catch { throw new LlmError(`Réponse ${AGNES_LABEL} illisible ou trop lente.`); } finally { clearTimeout(timer); }
    const choice = data?.choices?.[0], content = choice?.message?.content;
    const text = typeof content === "string" ? content : Array.isArray(content) ? content.map((c: any) => (typeof c?.text === "string" ? c.text : "")).join("") : "";
    return { text: text.trim(), inputTokens: data?.usage?.prompt_tokens ?? null, outputTokens: data?.usage?.completion_tokens ?? null, truncated: choice?.finish_reason === "length" };
  },
};

/**
 * 1min.AI (agrégateur, API « chat completions » compatible OpenAI), avec la clé du propriétaire. Mode JSON par défaut (`generateJson`) ; texte libre et flux pour le chat (`json: false`, `stream`).
 * - l'identifiant de modèle est préfixé chez nous (« 1min: ») : le préfixe est retiré avant l'appel ;
 * - mode JSON demandé ; refus (400/422) citant le format de réponse = un seul nouvel essai sans lui (certains modèles relayés ne le gèrent pas) ;
 * - jamais de nouvel essai sur le même modèle après un délai dépassé ou une panne : chaque POST renvoyé est une nouvelle génération facturée en crédits ;
 * - 429 « insufficient_quota » (crédits épuisés) distingué du 429 de débit (60 requêtes par minute et par utilisateur).
 */
const oneMinHttpError = async (res: Response): Promise<LlmError> => {
  const err: any = await res.json().catch(() => null);
  const code = String(err?.error?.code ?? err?.error?.type ?? "");
  return new LlmError(
    res.status === 401 ? "Clé API refusée par 1min.AI."
    : res.status === 403 ? "Accès refusé par 1min.AI."
    : res.status === 429 && /insufficient_quota/i.test(code) ? "Crédits 1min.AI épuisés : rechargez votre compte sur app.1min.ai."
    : res.status === 429 ? "Trop de requêtes vers 1min.AI (60 par minute)."
    : `1min.AI a répondu par une erreur (HTTP ${res.status}).`, res.status);
};
export const oneMinAiProvider: LlmProvider = {
  id: "oneminai",
  stream: (apiKey, req, onText) => streamChatCompletions({ label: "1min.AI", url: oneMinAiBase() + "/v1/chat/completions", apiKey, req: { ...req, model: toOneMinApiModel(req.model) }, extraBody: { max_completion_tokens: Math.min(req.maxTokens, 32768) }, httpError: oneMinHttpError }, onText),
  async complete(apiKey, req) {
    const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), req.timeoutMs);
    const model = toOneMinApiModel(req.model);
    const post = (json: boolean) => fetch(oneMinAiBase() + "/v1/chat/completions", {
      method: "POST", signal: ctrl.signal, cache: "no-store", redirect: "error",
      headers: { authorization: "Bearer " + apiKey, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ model, max_completion_tokens: Math.min(req.maxTokens, 32768), ...(json ? { response_format: { type: "json_object" } } : {}), messages: [{ role: "system", content: req.system }, { role: "user", content: req.user }] }),
    });
    try {
      let res: Response;
      try {
        res = await post(req.json !== false);
        if (res.status === 400 || res.status === 422) {
          const why = JSON.stringify(await res.clone().json().catch(() => null) ?? "");
          if (req.json !== false && /response_format|json_object|json_schema/i.test(why)) res = await post(false);
        }
      } catch (e: any) {
        throw new LlmError(e?.name === "AbortError" ? "1min.AI n'a pas répondu à temps." : "1min.AI est injoignable depuis le serveur.");
      }
      if (!res.ok) throw await oneMinHttpError(res);
      let data: any;
      try { data = await res.json(); } catch { throw new LlmError("Réponse 1min.AI illisible ou trop lente."); }
      const choice = data?.choices?.[0];
      return { text: contentText(choice?.message?.content).trim(), inputTokens: data?.usage?.prompt_tokens ?? null, outputTokens: data?.usage?.completion_tokens ?? null, truncated: choice?.finish_reason === "length" };
    } finally { clearTimeout(timer); }
  },
};

/** Adaptateur d'un fournisseur du catalogue. */
export const providerByKey = (k: ProviderKey): LlmProvider => (k === "anthropic" ? anthropicProvider : k === "openai" ? openaiProvider : k === "mistral" ? mistralProvider : k === "oneminai" ? oneMinAiProvider : agnesProvider);

/**
 * Fournisseur scripté (tests, golden cases, démonstrations hors ligne) : aucune requête réseau, la réponse vient d'une fonction.
 * Une réponse qui est une `Error` simule une panne du fournisseur.
 */
export function scriptedProvider(respond: (req: ProviderRequest, callIndex: number) => string | Error | Promise<string | Error>): LlmProvider & { calls: ProviderRequest[] } {
  const calls: ProviderRequest[] = [];
  return {
    id: "scripted", calls,
    async complete(_apiKey, req) {
      calls.push(req);
      const out = await respond(req, calls.length - 1);
      if (out instanceof Error) throw out instanceof LlmError ? out : new LlmError("Panne simulée du fournisseur scripté.");
      return { text: out, inputTokens: Math.ceil((req.system.length + req.user.length) / 4), outputTokens: Math.ceil(out.length / 4), truncated: false };
    },
  };
}

// ───────────────────────── Sortie JSON ─────────────────────────

/** Premier objet JSON de la réponse : tolère un bloc ``` et du texte autour, lit les accolades en respectant les chaînes. `null` si aucun objet complet. */
export function parseJsonObject(text: string): unknown | null {
  // borné (entrée hostile) : 64 Ko analysés, 20 points de départ essayés. La première accolade qui donne un objet valide gagne ; le schéma de l'appelant borne ce que cela permet.
  const src = text.slice(0, 65536).replace(/^[ \t]*```(?:json)?[ \t]*$/gim, "");
  for (let start = src.indexOf("{"), tries = 0; start >= 0 && tries < 20; start = src.indexOf("{", start + 1), tries++) {
    let depth = 0, inStr = false, esc = false;
    for (let i = start; i < src.length; i++) {
      const ch = src[i];
      if (inStr) { if (esc) esc = false; else if (ch === "\\") esc = true; else if (ch === '"') inStr = false; continue; }
      if (ch === '"') inStr = true;
      else if (ch === "{") depth++;
      else if (ch === "}" && --depth === 0) {
        try { const v = JSON.parse(src.slice(start, i + 1)); if (v && typeof v === "object" && !Array.isArray(v)) return v; } catch { /* essayer l'accolade suivante */ }
        break;
      }
    }
  }
  return null;
}

/** Description du schéma donnée au modèle (JSON Schema compact). Un schéma que Zod ne sait pas décrire est simplement omis. */
export function schemaHint(schema: z.ZodType): string {
  try {
    const { $schema, ...rest } = z.toJSONSchema(schema) as Record<string, unknown>;
    void $schema;
    return JSON.stringify(rest);
  } catch { return ""; }
}

/** Raison lisible d'un échec de validation, sans jamais citer la valeur reçue (elle peut contenir du contenu non fiable). */
export function describeIssues(err: z.ZodError): string {
  // seuls le code de l'erreur et un chemin de forme sûre sont repris : un message ou une clé venus du modèle ne sont jamais renvoyés au modèle ni conservés
  const safePath = (p: PropertyKey[]) => p.map(String).filter((k) => /^[\w-]{1,40}$/.test(k)).join(".") || "(racine)";
  // les messages « custom » sont rédigés par nous (superRefine), jamais par le modèle : ils aident la correction
  return err.issues.slice(0, 5).map((i) => `${safePath(i.path)} : ${i.code === "custom" ? i.message : i.code}`).join(" ; ").slice(0, 400);
}

// ───────────────────────── Appel ─────────────────────────

export type JsonCall<T> = {
  /** Nom stable de la tâche (traces, journal) ; jamais envoyé tel quel hors du système. */
  task: string;
  system: string;
  user: string;
  schema: z.ZodType<T>;
  maxTokens?: number;
  timeoutMs?: number;
  /** Une demande de correction après une sortie invalide (défaut : oui). */
  repair?: boolean;
  /** Plafond d'appels au fournisseur pour cette tâche, corrections comprises (défaut 4). */
  maxAttempts?: number;
  /** Durée totale maximale de la tâche, en ms (défaut 45 000) : aucun nouvel appel n'est lancé au-delà. */
  deadlineMs?: number;
};

/** `inputTokens` / `outputTokens` : jetons facturés pour cette cible (corrections comprises), absents si le fournisseur ne les a pas déclarés : sert au coût réel par modèle. */
export type TriedTarget = { provider: ProviderId; model: string; outcome: "OK" | "PROVIDER_ERROR" | "INVALID_JSON" | "SCHEMA" | "TRUNCATED"; detail?: string; inputTokens?: number; outputTokens?: number };
export type GatewayMeta = {
  provider: ProviderId | null; model: string | null; source: GatewayTarget["source"] | null;
  /** Appels réellement faits au fournisseur (corrections comprises). */
  attempts: number; repaired: boolean; inputTokens: number; outputTokens: number; durationMs: number; tried: TriedTarget[];
};
export type GatewayFailure = "NO_PROVIDER" | "PROVIDER_ERROR" | "INVALID_OUTPUT" | "BUDGET";
export type GatewayResult<T> = { ok: true; data: T; meta: GatewayMeta } | { ok: false; kind: GatewayFailure; message: string; meta: GatewayMeta };

const emptyMeta = (): GatewayMeta => ({ provider: null, model: null, source: null, attempts: 0, repaired: false, inputTokens: 0, outputTokens: 0, durationMs: 0, tried: [] });

function errorText(e: unknown): string {
  // seuls les messages de LlmError (rédigés ici, sans clé ni corps de réponse) sont repris ; le reste reste générique
  return e instanceof LlmError ? e.message : "Erreur inattendue du fournisseur.";
}

/**
 * Demande une sortie JSON conforme à `call.schema`. Ordre : première cible, correction éventuelle, cible suivante, etc.
 * `data` est la sortie validée par le schéma : c'est le seul contenu du modèle qui sorte d'ici.
 */
export async function generateJson<T>(targets: GatewayTarget[], call: JsonCall<T>): Promise<GatewayResult<T>> {
  const meta = emptyMeta();
  if (targets.length === 0) return { ok: false, kind: "NO_PROVIDER", message: "Aucun fournisseur de modèle n'est configuré : repli déterministe.", meta };
  const started = Date.now();
  const hint = schemaHint(call.schema);
  const system = maskPii(call.system) + "\n\nRéponds uniquement par UN objet JSON valide, sans texte autour ni bloc de code." + (hint ? `\nSchéma JSON attendu : ${hint}` : "");
  const user = maskPii(call.user);
  const maxAttempts = call.maxAttempts ?? 4, deadline = started + (call.deadlineMs ?? 45000), maxTokens = call.maxTokens ?? 900, timeoutMs = call.timeoutMs ?? 25000;
  let sawInvalid = false, cut = false;

  const ask = async (t: GatewayTarget, prompt: string, row: TriedTarget): Promise<ProviderReply> => {
    if (Date.now() >= deadline) { cut = true; throw new LlmError("Délai total dépassé."); }
    meta.attempts++;
    const r = await t.provider.complete(t.apiKey, { model: t.model, system, user: prompt, maxTokens, timeoutMs });
    meta.inputTokens += r.inputTokens ?? 0; meta.outputTokens += r.outputTokens ?? 0;
    if (r.inputTokens != null) row.inputTokens = (row.inputTokens ?? 0) + r.inputTokens;
    if (r.outputTokens != null) row.outputTokens = (row.outputTokens ?? 0) + r.outputTokens;
    return r;
  };
  const check = (r: ProviderReply): { ok: true; data: T } | { ok: false; outcome: "INVALID_JSON" | "SCHEMA" | "TRUNCATED"; detail: string } => {
    const obj = parseJsonObject(r.text);
    if (obj === null) return { ok: false, outcome: r.truncated ? "TRUNCATED" : "INVALID_JSON", detail: r.truncated ? "Réponse coupée par la limite de longueur." : "Aucun objet JSON dans la réponse." };
    const v = call.schema.safeParse(obj);
    return v.success ? { ok: true, data: v.data } : { ok: false, outcome: "SCHEMA", detail: describeIssues(v.error) };
  };

  for (const t of targets) {
    if (meta.attempts >= maxAttempts) { cut = true; break; }
    const row: TriedTarget = { provider: t.provider.id, model: t.model, outcome: "OK" };
    try {
      let r = await ask(t, user, row);
      let v = check(r);
      if (!v.ok) sawInvalid = true;
      if (!v.ok && v.outcome !== "TRUNCATED" && (call.repair ?? true) && meta.attempts < maxAttempts) {
        // une seule correction : on donne la raison de l'échec, jamais la réponse invalide (elle pourrait reprendre du contenu non fiable)
        r = await ask(t, `${user}\n\nTa réponse précédente a été refusée (${v.detail}). Réponds à nouveau par un seul objet JSON conforme au schéma.`, row);
        v = check(r);
        if (v.ok) meta.repaired = true;
      }
      if (v.ok) {
        row.outcome = "OK"; meta.tried.push(row);
        meta.provider = t.provider.id; meta.model = t.model; meta.source = t.source; meta.durationMs = Date.now() - started;
        return { ok: true, data: v.data, meta };
      }
      row.outcome = v.outcome; row.detail = v.detail;
    } catch (e) {
      row.outcome = "PROVIDER_ERROR"; row.detail = errorText(e);
    }
    meta.tried.push(row);
  }
  meta.durationMs = Date.now() - started;
  const last = meta.tried[meta.tried.length - 1];
  return { ok: false, kind: cut && !sawInvalid ? "BUDGET" : sawInvalid ? "INVALID_OUTPUT" : "PROVIDER_ERROR", message: last?.detail ? `${last.detail} Repli déterministe.` : "Aucune réponse exploitable : repli déterministe.", meta };
}
