/**
 * Agnes AI (Sapiens AI, Singapour) : API compatible OpenAI (`POST /v1/chat/completions`, en-tête `Authorization: Bearer`).
 *
 * Deux inconnues de leur documentation (vérifiée le 03/12/2026) sont traitées ici sans rien supposer :
 *  - la liste des modèles (`GET /v1/models`) n'est pas documentée : si elle répond avec des modèles Agnes, elle fait foi ; sinon (404, 405, autre forme),
 *    chaque modèle du catalogue est sondé par un appel minimal au contenu synthétique (`AGNES_PROBE`, aucune donnée de logement) ;
 *  - le mode JSON (`response_format`) n'est pas documenté : la passerelle le demande, et s'en passe si Agnes le refuse (voir gateway.ts).
 * Règle du registre : une liste est COMPLÈTE ou en erreur. Un modèle n'est déclaré absent que sur un signal explicite (404, code « model_not_found », 403 de droits) ;
 * aucune réponse positive = erreur (adresse mal réglée, proxy), jamais « tous les modèles ont disparu ».
 * Aucune redirection n'est suivie : une clé API ne part jamais vers une autre adresse. Les messages d'erreur ne citent jamais la clé.
 */
import { CATALOG } from "../llm-registry/catalog";
import { agnesBase } from "../llm-registry/config";
import { LlmError } from "./llm";

export const AGNES_LABEL = "Agnes AI";
/** Contenu exact d'une sonde : partagé avec le faux serveur des tests, pour qu'un changement ici ne casse rien en silence. */
export const AGNES_PROBE = { content: "ping", maxTokens: 16 } as const;
/** Délai global d'une vérification (liste puis sondes en parallèle) : une action serveur ne doit pas attendre une minute. */
export const AGNES_LIST_TIMEOUT_MS = 20_000;

type Deps = { fetchImpl?: typeof fetch; env?: Record<string, string | undefined>; timeoutMs?: number };
export type AgnesModel = { id: string; createdAt: string | null };
/**
 * `liste` : liste officielle de l'API (fait foi : un modèle du catalogue qui n'y est pas est absent) ;
 * `sondage` : modèles du catalogue qui ont répondu, et `absent` = ceux que l'API a explicitement déclarés introuvables (404, « model_not_found »).
 * Un 403 sur un seul modèle n'est PAS une absence pour tout le monde (blocage réseau possible) : il n'apparaît dans aucune des deux listes.
 */
export type AgnesListing = { models: AgnesModel[]; source: "liste" | "sondage"; absent: string[] };

/**
 * Modèle de TEXTE Agnes (seuls utilisables par les agents). Relevé le 03/12/2026 avec une vraie clé : la liste mélange texte, images
 * (`agnes-image-…`), vidéo (`agnes-video-…`) et le modèle de décision `agnes-sys1-…` (type d'appel « systemone ») ; tous sauf ce dernier
 * se déclarent « openai », d'où le tri par le nom. Un modèle d'images appelé en chat répond 400 (« image model »).
 */
export function isAgnesTextModel(m: { id: string; supported_endpoint_types?: unknown }): boolean {
  // forme des modèles de texte observés (version juste après le préfixe), puis mots interdits par prudence
  if (!/^agnes-\d/i.test(m.id) || /(image|img|video|audio|tts|speech|asr|music|embed|rerank|ocr|moderation|t2v|sys\d)/i.test(m.id)) return false;
  return !Array.isArray(m.supported_endpoint_types) || m.supported_endpoint_types.includes("openai");
}

function refusedKey(status: 401 | 403): LlmError {
  return status === 401
    ? new LlmError(`Clé API refusée par ${AGNES_LABEL}. Vérifiez qu'elle est copiée en entier et qu'elle est active.`, 401)
    : new LlmError(`Accès refusé par ${AGNES_LABEL} : cette clé n'a accès à aucun modèle.`, 403);
}
/**
 * Délai demandé par l'en-tête Retry-After (secondes, ou date HTTP), en millisecondes ; `null` s'il est absent ou illisible.
 * Borné à 5 minutes : un délai démesuré (ou hostile, l'adresse de l'API est réglable) n'immobilise jamais un test.
 */
export function parseRetryAfter(value: string | null | undefined, now: number = Date.now()): number | null {
  const v = (value ?? "").trim();
  if (!v) return null;
  const ms = /^\d+(\.\d+)?$/.test(v) ? Number(v) * 1000 : /^[A-Za-z]{3}, \d{1,2} [A-Za-z]{3} \d{4} /.test(v) ? Date.parse(v) - now : NaN;
  // 0 (ou date passée) = aucune consigne exploitable : le repli du banc s'applique
  return Number.isFinite(ms) && ms > 0 ? Math.min(Math.round(ms), 300_000) : null;
}

/** Message clair pour une réponse HTTP en erreur (hors clé refusée). */
export function agnesHttpError(status: number, code: string | null = null, retryAfterMs: number | null = null): LlmError {
  // relevé le 03/12/2026 : un solde épuisé répond 403 avec le code « insufficient_user_quota »
  if (status === 402 || code === "insufficient_user_quota") return new LlmError(`Solde ou quota épuisé chez ${AGNES_LABEL} : vérifiez votre offre sur leur plateforme.`, 402);
  if (status === 429) return new LlmError(`Trop de requêtes vers ${AGNES_LABEL} (limite de votre offre). Réessayez dans quelques minutes.`, 429, retryAfterMs);
  return new LlmError(`${AGNES_LABEL} a répondu par une erreur (HTTP ${status}).`, status);
}

/** Corps d'une réponse en erreur, lu sur 4 Kio au plus (l'adresse de l'API est réglable : jamais de lecture illimitée), puis flux annulé. */
export async function readErrorBody(r: Response, max = 4096): Promise<string> {
  const reader = r.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < max) { const { done, value } = await reader.read(); if (done || !value) break; chunks.push(value); size += value.byteLength; }
  } catch { /* flux coupé : on garde ce qui a été lu */ } finally { await reader.cancel().catch(() => undefined); }
  const all = new Uint8Array(Math.min(size, max));
  let off = 0;
  for (const c of chunks) { const part = c.subarray(0, all.length - off); all.set(part, off); off += part.length; if (off >= all.length) break; }
  return new TextDecoder().decode(all);
}
/** Code d'erreur Agnes : à la racine (`{ code }`, relevé réel) ou au format OpenAI (`{ error: { code } }`). Lu dans le JSON, jamais deviné dans le texte. */
export function errorCodeOf(body: string): string | null {
  try { const d: any = JSON.parse(body); const c = d?.code ?? d?.error?.code; return typeof c === "string" ? c : null; } catch { return null; }
}
const errorCode = async (r: Response) => errorCodeOf(await readErrorBody(r));
const drain = (r: Response) => r.body?.cancel().catch(() => undefined);

/**
 * Modèles qu'une clé Agnes peut appeler. Liste COMPLÈTE ou erreur : jamais de liste partielle (une panne ne doit pas faire croire qu'un modèle a disparu).
 * Liste officielle : seuls les modèles de texte Agnes sont gardés (ni images, ni vidéo, ni modèle de décision, ni modèles tiers). Sondage : modèles du catalogue qui répondent.
 */
export async function listAgnesModels(apiKey: string, deps: Deps = {}): Promise<AgnesListing> {
  const f = deps.fetchImpl ?? fetch, base = agnesBase(deps.env ?? process.env);
  const auth = { authorization: "Bearer " + apiKey, accept: "application/json" };
  const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), deps.timeoutMs ?? AGNES_LIST_TIMEOUT_MS);
  const call = async (url: string, init: RequestInit): Promise<Response> => {
    try { return await f(url, { ...init, signal: ctrl.signal, cache: "no-store", redirect: "error" }); }
    catch (e: any) { throw new LlmError(e?.name === "AbortError" ? `${AGNES_LABEL} n'a pas répondu à temps.` : `${AGNES_LABEL} est injoignable depuis le serveur.`); }
  };
  try {
    const res = await call(base + "/v1/models", { headers: auth });
    if (res.ok) {
      let data: any = null;
      try { data = await res.json(); } catch { /* pas du JSON (page HTML, proxy) : la liste n'existe pas vraiment */ }
      const rows = Array.isArray(data) ? data : data?.data;
      const models: AgnesModel[] = Array.isArray(rows)
        ? rows.flatMap((m: any) => (m && typeof m.id === "string" && isAgnesTextModel(m) ? [{ id: m.id, createdAt: typeof m.created === "number" ? new Date(m.created * 1000).toISOString() : null }] : []))
        : [];
      // une liste sans aucun modèle Agnes n'est pas crédible (réponse vide, hub tiers) : on sonde plutôt que de tout déclarer absent
      if (models.length) return { models, source: "liste", absent: [] };
    } else {
      if (res.status === 403) { const c = await errorCode(res); throw c === "insufficient_user_quota" ? agnesHttpError(403, c) : refusedKey(403); }
      await drain(res);
      if (res.status === 401) throw refusedKey(401);
      if (res.status !== 404 && res.status !== 405) throw agnesHttpError(res.status);
    }

    // pas de liste exploitable : sondage, en parallèle, de chaque modèle du catalogue
    const ids = CATALOG.filter((m) => m.provider === "agnes").map((m) => m.modelId);
    const verdicts = await Promise.all(ids.map(async (id): Promise<"ok" | "absent" | "refuse" | "quota" | LlmError> => {
      const r = await call(base + "/v1/chat/completions", {
        method: "POST", headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ model: id, max_tokens: AGNES_PROBE.maxTokens, messages: [{ role: "user", content: AGNES_PROBE.content }] }),
      });
      if (r.ok) {
        // une passerelle « compatible » peut répondre 200 avec une erreur dans le corps : seul un vrai choix compte
        let d: any = null;
        try { d = await r.json(); } catch { /* illisible */ }
        return Array.isArray(d?.choices) ? "ok" : agnesHttpError(r.status);
      }
      if (r.status === 401) { await drain(r); return refusedKey(401); }
      // 403 : modèle payant sans solde (« insufficient_user_quota ») ou droits de la clé ; écarté pour cette clé seulement, jamais absent pour tous
      if (r.status === 403) return (await errorCode(r)) === "insufficient_user_quota" ? "quota" : "refuse";
      if (r.status === 404) { await drain(r); return "absent"; }
      if ((r.status === 400 || r.status === 422) && (await errorCode(r)) === "model_not_found") return "absent";
      await drain(r);
      return agnesHttpError(r.status);
    }));
    // une clé refusée l'emporte, puis toute autre erreur : jamais de liste partielle
    const errs = verdicts.filter((v): v is LlmError => v instanceof LlmError);
    if (errs.length) throw errs.find((e) => e.status === 401) ?? errs[0];
    const models = ids.filter((_, i) => verdicts[i] === "ok").map((id) => ({ id, createdAt: null }));
    if (!models.length) {
      if (verdicts.every((v) => v === "refuse" || v === "quota")) throw verdicts.includes("quota") ? agnesHttpError(403, "insufficient_user_quota") : refusedKey(403);
      // aucun modèle ne répond, sans refus explicite de la clé : adresse mal réglée ou chemin changé chez Agnes, pas une disparition
      throw new LlmError(`${AGNES_LABEL} ne reconnaît aucun de ses modèles connus : l'adresse de l'API a peut-être changé. Réessayez plus tard.`);
    }
    return { models, source: "sondage", absent: ids.filter((_, i) => verdicts[i] === "absent") };
  } finally { clearTimeout(timer); }
}
