/**
 * Agnes AI (Sapiens AI, Singapour) : API compatible OpenAI (`POST /v1/chat/completions`, en-tête `Authorization: Bearer`).
 *
 * Deux inconnues de leur documentation (vérifiée le 03/12/2026) sont traitées ici sans rien supposer :
 *  - la liste des modèles (`GET /v1/models`) n'est pas documentée : si elle répond, elle fait foi ; si elle n'existe pas (404, 405),
 *    chaque modèle du catalogue est sondé par un appel minimal au contenu synthétique (« ping », 16 jetons au plus, aucune donnée de logement) ;
 *  - le mode JSON (`response_format`) n'est pas documenté : la passerelle le demande, et s'en passe si Agnes le refuse (voir gateway.ts).
 * Aucune redirection n'est suivie : une clé API ne part jamais vers une autre adresse. Les messages d'erreur ne citent jamais la clé.
 */
import { CATALOG } from "../llm-registry/catalog";
import { agnesBase } from "../llm-registry/config";
import { LlmError } from "./llm";

export const AGNES_LABEL = "Agnes AI";
type Deps = { fetchImpl?: typeof fetch; env?: Record<string, string | undefined>; timeoutMs?: number };
export type AgnesModel = { id: string; createdAt: string | null };

const catalogIds = () => CATALOG.filter((m) => m.provider === "agnes").map((m) => m.modelId);

async function call(f: typeof fetch, url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await f(url, { ...init, signal: ctrl.signal, cache: "no-store", redirect: "error" });
  } catch (e: any) {
    throw new LlmError(e?.name === "AbortError" ? `${AGNES_LABEL} n'a pas répondu à temps.` : `${AGNES_LABEL} est injoignable depuis le serveur.`);
  } finally { clearTimeout(timer); }
}

function refusedKey(status: number): LlmError {
  return status === 401
    ? new LlmError(`Clé API refusée par ${AGNES_LABEL}. Vérifiez qu'elle est copiée en entier et qu'elle est active.`, 401)
    : new LlmError(`Accès refusé par ${AGNES_LABEL} : cette clé n'a accès à aucun modèle.`, 403);
}
const tooMany = () => new LlmError(`Trop de requêtes vers ${AGNES_LABEL}. Réessayez dans quelques minutes.`, 429);

/** Le corps d'une erreur 400 / 422 désigne-t-il un modèle inconnu ou non autorisé (et non une requête mal formée) ? */
const mentionsModel = (body: string) => /model/i.test(body) && /(not[ _]?found|does not exist|invalid|unknown|not (?:available|supported|allowed)|no access|permission)/i.test(body);

/**
 * Modèles qu'une clé Agnes peut appeler. Liste COMPLÈTE ou erreur : jamais de liste partielle (une panne ne doit pas faire croire qu'un modèle a disparu).
 * Avec la liste officielle, tous les modèles listés sont rendus ; avec le sondage, seulement ceux du catalogue qui répondent.
 */
export async function listAgnesModels(apiKey: string, deps: Deps = {}): Promise<AgnesModel[]> {
  const f = deps.fetchImpl ?? fetch, base = agnesBase(deps.env ?? process.env), timeoutMs = deps.timeoutMs ?? 15_000;
  const auth = { authorization: "Bearer " + apiKey, accept: "application/json" };

  const res = await call(f, base + "/v1/models", { headers: auth }, timeoutMs);
  if (res.ok) {
    let data: any = null;
    try { data = await res.json(); } catch { /* pas du JSON (page d'accueil, proxy) : la liste n'existe pas vraiment */ }
    const rows = Array.isArray(data) ? data : data?.data;
    if (Array.isArray(rows)) {
      return rows.flatMap((m: any) => (m && typeof m.id === "string" ? [{ id: m.id, createdAt: typeof m.created === "number" ? new Date(m.created * 1000).toISOString() : null }] : []));
    }
    // réponse 200 d'une autre forme (page HTML, objet inattendu) : on sonde
  } else if (res.status === 401 || res.status === 403) throw refusedKey(res.status);
  else if (res.status === 429) throw tooMany();
  else if (res.status !== 404 && res.status !== 405) throw new LlmError(`${AGNES_LABEL} a répondu par une erreur (HTTP ${res.status}).`, res.status);

  // pas de liste des modèles : sondage de chaque modèle du catalogue
  const out: AgnesModel[] = [];
  let refused = 0;
  for (const id of catalogIds()) {
    const r = await call(f, base + "/v1/chat/completions", {
      method: "POST", headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ model: id, max_tokens: 16, messages: [{ role: "user", content: "ping" }] }),
    }, timeoutMs);
    if (r.ok) { out.push({ id, createdAt: null }); continue; }
    if (r.status === 401) throw refusedKey(401);
    if (r.status === 429) throw tooMany();
    if (r.status === 403) { refused++; continue; } // modèle réservé à certaines offres : absent pour cette clé
    if (r.status === 404) continue;
    if (r.status === 400 || r.status === 422) {
      const body = await r.text().catch(() => "");
      if (mentionsModel(body)) continue;
    }
    throw new LlmError(`${AGNES_LABEL} a répondu par une erreur (HTTP ${r.status}).`, r.status);
  }
  // tous les modèles refusés (403) : c'est la clé qui n'a aucun droit
  if (out.length === 0 && refused > 0 && refused === catalogIds().length) throw refusedKey(403);
  return out;
}
