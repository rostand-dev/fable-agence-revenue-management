import { addDays, type ISODate } from "../dates";
import { mapListing, type PlListing } from "./pricelabs-map";
import type { PriceLabsPort, PriceLabsPortFactory } from "./pricelabs-port";
import { pricelabsThrottle, ThrottleError } from "./pricelabs-throttle";

/** Client de l'API client PriceLabs (https://api.pricelabs.co/v1), en lecture seule. */
export class PriceLabsError extends Error {
  constructor(message: string, public status: number | null = null) { super(message); }
}
const DEFAULT_BASE = "https://api.pricelabs.co/v1";
/**
 * Adresse de l'API. PRICELABS_API_BASE ne peut désigner que la machine locale (faux serveur de test) : la clé API de chaque propriétaire
 * est envoyée à cette adresse, une valeur posée par erreur sur un serveur ne doit pas pouvoir l'exfiltrer. Toute autre valeur est ignorée.
 */
export function apiBase(env: string | undefined = process.env.PRICELABS_API_BASE): string {
  const v = (env ?? "").trim().replace(/\/$/, "");
  if (!v) return DEFAULT_BASE;
  try { const u = new URL(v); if (u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]")) return v; } catch { /* adresse illisible : ignorée */ }
  if (v !== DEFAULT_BASE) console.warn("[pricelabs] PRICELABS_API_BASE ignorée : seule une adresse locale (http://127.0.0.1…) est acceptée.");
  return DEFAULT_BASE;
}
const base = () => apiBase();

/** Erreur lisible pour un statut HTTP d'échec ; partagée avec le faux adaptateur pour que les deux disent la même chose. */
export function errorForStatus(status: number): PriceLabsError {
  if (status === 401) return new PriceLabsError("Clé API refusée par PriceLabs. Vérifiez qu'elle est copiée en entier et que l'API est activée.", 401);
  if (status === 403) return new PriceLabsError("Accès refusé par PriceLabs : l'API n'est pas activée sur ce compte, ou la clé est celle d'un sous-utilisateur.", 403);
  if (status === 429) return new PriceLabsError("Trop de requêtes vers PriceLabs. Réessayez dans quelques minutes.", 429);
  return new PriceLabsError(`PriceLabs a répondu par une erreur (HTTP ${status}).`, status);
}

/** Annonces d'une réponse `/listings` (celles sans identifiant ou sans PMS sont inutilisables et écartées). */
export const unwrapListings = (j: any): PlListing[] => (Array.isArray(j?.listings) ? j.listings : []).filter((l: any) => l?.id && l?.pms).map(mapListing);

/** Élément d'une réponse `/listing_prices` pour l'annonce demandée ; lève une erreur lisible si PriceLabs n'a pas de grille à donner. */
export function unwrapPriceItem(j: any, id: string): any {
  const item = Array.isArray(j) ? j.find((x) => String(x?.id) === id) ?? j[0] : null;
  if (!item) throw new PriceLabsError("PriceLabs n'a renvoyé aucune grille pour ce logement.");
  if (item.error || item.error_status) throw new PriceLabsError(item.error_status === "LISTING_TOGGLE_OFF" ? "La synchronisation de ce logement est désactivée dans PriceLabs : aucun prix n'est disponible par l'API." : `PriceLabs ne fournit pas de prix pour ce logement (${item.error_status ?? item.error}).`);
  return item;
}

/** Observation brute d'un appel, pour l'enregistreur de réponses (jamais utilisée en production). */
export type HttpTap = (endpoint: "listings" | "prices" | "neighborhood" | "reservations", request: Record<string, unknown>, raw: unknown) => void;

/** Statuts d'échec passagers : on réessaie. Les autres (401, 403, 404, 500…) ne se corrigent pas en réessayant tout de suite. */
export const TRANSIENT_STATUSES = [429, 502, 503, 504];
/** Délai avant la reprise n°`attempt` (0, 1…) : 0,4 s puis 1,2 s ; l'en-tête Retry-After, s'il est plus long, prime, dans la limite de 5 s. */
export const retryDelayMs = (attempt: number, retryAfter: string | null): number => {
  const asked = retryAfter && /^\d+$/.test(retryAfter.trim()) ? Number(retryAfter) * 1000 : 0;
  return Math.min(5000, Math.max(400 * 3 ** attempt, asked));
};
/** Attente maximale d'un appel d'écriture (ou de la relecture qui la suit) dans la file du plafond d'appels : 20 s, au pire. */
export const WRITE_MAX_WAIT_MS = 20_000;
export type HttpOptions = { tap?: HttpTap; /** « write » : les lectures passent avant celles de fond dans la file du plafond d'appels (relectures d'une écriture, écriture témoin). Défaut « read ». */ priority?: "write" | "read"; /** Reprises après un échec passager (défaut 2). */ retries?: number; /** Attente entre deux essais (remplaçable en test). */ sleep?: (ms: number) => Promise<void> };

/**
 * Un appel à l'API client PriceLabs, avec reprises sur échec passager (429, 502, 503, 504, coupure réseau). Un délai dépassé n'est pas repris :
 * trois attentes de 45 s feraient attendre une minute de trop. Partagé par la lecture (`HttpPriceLabs`) et l'écriture (`HttpPriceLabsWriter`, US-090) :
 * les écritures de l'épic 9 posent des valeurs absolues, les rejouer après un échec passager est donc sans danger.
 * Une réponse 204 ou vide renvoie `null`.
 */
export async function plRequest(apiKey: string, path: string, init: { method?: string; body?: unknown; timeoutMs?: number; /** Reçoit le statut HTTP de la réponse réussie (pour le reçu d'écriture). */ onStatus?: (status: number) => void; /** « write » : passe avant les lectures de fond dans la file du plafond d'appels. */ priority?: "write" | "read"; /** Attente maximale dans la file du plafond d'appels (défaut 60 s). */ maxWaitMs?: number; /** Annule l'attente dans la file et l'appel. */ signal?: AbortSignal } = {}, retries = 2, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<any> {
  for (let attempt = 0; ; attempt++) {
    // quota de PriceLabs (60 appels par minute et par clé) : chaque tentative, reprises comprises, attend son tour avant de partir (US-124)
    // l'attente est bornée (maxWaitMs) et vient en plus du délai de réponse : une file saturée échoue clairement au lieu de s'allonger sans fin
    try { await pricelabsThrottle.acquire(apiKey, { priority: init.priority, maxWaitMs: init.maxWaitMs, signal: init.signal }); }
    catch (e) { if (e instanceof ThrottleError) throw new PriceLabsError(e.code === "ABORTED" ? "Appel PriceLabs annulé." : "File d'attente PriceLabs saturée : trop d'appels en attente pour cette clé. Réessayez dans une minute."); throw e; }
    const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), init.timeoutMs ?? 45000);
    const onAbort = () => ctrl.abort();
    init.signal?.addEventListener("abort", onAbort, { once: true });
    let res: Response;
    try {
      res = await fetch(base() + path, { method: init.method ?? "GET", signal: ctrl.signal, cache: "no-store", headers: { "X-API-Key": apiKey, accept: "application/json", ...(init.body ? { "content-type": "application/json" } : {}) }, body: init.body ? JSON.stringify(init.body) : undefined });
    } catch (e: any) {
      if (e?.name === "AbortError") throw new PriceLabsError(init.signal?.aborted ? "Appel PriceLabs annulé." : "PriceLabs n'a pas répondu à temps.");
      if (attempt < retries) { await sleep(retryDelayMs(attempt, null)); continue; }
      throw new PriceLabsError("PriceLabs est injoignable depuis le serveur.");
    } finally { clearTimeout(timer); init.signal?.removeEventListener("abort", onAbort); }
    if (!res.ok) {
      // 429 : PriceLabs demande de ralentir ; toute la voie de cette clé attend, pas seulement cet appel (délai Retry-After, plafonné à 30 s ; sans en-tête, seules les reprises espacées ci-dessous s'appliquent)
      if (res.status === 429) { const ra = res.headers.get("retry-after"); if (ra && /^\d+$/.test(ra.trim())) pricelabsThrottle.penalize(apiKey, Number(ra) * 1000); }
      if (TRANSIENT_STATUSES.includes(res.status) && attempt < retries) { await res.body?.cancel().catch(() => {}); await sleep(retryDelayMs(attempt, res.headers.get("retry-after"))); continue; }
      throw errorForStatus(res.status);
    }
    init.onStatus?.(res.status);
    if (res.status === 204) return null;
    let text: string;
    try { text = await res.text(); } catch { throw new PriceLabsError("Réponse PriceLabs illisible."); }
    if (!text.trim()) return null;
    try { return JSON.parse(text); } catch { throw new PriceLabsError("Réponse PriceLabs illisible."); }
  }
}

export class HttpPriceLabs implements PriceLabsPort {
  readonly adapter = "HTTP" as const;
  private tap?: HttpTap; private retries: number; private sleep: (ms: number) => Promise<void>; private priority: "write" | "read";
  constructor(private apiKey: string, opts: HttpOptions = {}) {
    this.tap = opts.tap; this.priority = opts.priority ?? "read"; this.retries = opts.retries ?? 2; this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /** Un appel, avec reprises sur échec passager (voir `plRequest`). */
  private call(path: string, init: { method?: string; body?: unknown; timeoutMs?: number } = {}): Promise<any> {
    return plRequest(this.apiKey, path, this.priority === "write" ? { ...init, priority: "write", maxWaitMs: WRITE_MAX_WAIT_MS } : init, this.retries, this.sleep);
  }

  async listListings(): Promise<PlListing[]> {
    const j = await this.call("/listings");
    this.tap?.("listings", {}, j);
    return unwrapListings(j);
  }
  async getPrices(id: string, pms: string, from: ISODate, to: ISODate): Promise<any> {
    const j = await this.call("/listing_prices", { method: "POST", body: { listings: [{ id, pms, dateFrom: from, dateTo: to }] } });
    this.tap?.("prices", { id, pms, from, to }, j);
    return unwrapPriceItem(j, id);
  }
  async getNeighborhood(id: string, pms: string): Promise<any> {
    const j = await this.call(`/neighborhood_data?listing_id=${encodeURIComponent(id)}&pms=${encodeURIComponent(pms)}`, { timeoutMs: 60000 });
    this.tap?.("neighborhood", { id, pms }, j);
    return j?.data ?? null;
  }
  /** Réservations par date d'arrivée, toutes pages (borne de sécurité : 30 pages de 100). */
  async getReservations(id: string, pms: string, from: ISODate, to: ISODate): Promise<any[]> {
    const rows: any[] = [];
    for (let page = 0; page < 30; page++) {
      const j = await this.call(`/reservation_data?pms=${encodeURIComponent(pms)}&listing_id=${encodeURIComponent(id)}&start_date=${from}&end_date=${to}&limit=100&offset=${page * 100}`);
      rows.push(...(Array.isArray(j?.data) ? j.data : []));
      if (!j?.next_page) break;
    }
    this.tap?.("reservations", { id, pms, from, to }, rows);
    return rows;
  }
}

/**
 * Adaptateur utilisé par l'application. `usePriceLabsAdapter` ne sert qu'aux tests (Vitest) : il est refusé en production,
 * où l'adaptateur est toujours l'API HTTP (l'adresse de l'API se règle par PRICELABS_API_BASE, voir `.env.example`).
 */
let override: PriceLabsPortFactory | null = null;
export const priceLabsFor: PriceLabsPortFactory = (apiKey, opts) => (override ? override(apiKey, opts) : new HttpPriceLabs(apiKey, { priority: opts?.priority }));
export function usePriceLabsAdapter(factory: PriceLabsPortFactory | null): void {
  if (process.env.NODE_ENV === "production") throw new Error("usePriceLabsAdapter : réservé aux tests.");
  override = factory;
}

export const horizon = (today: ISODate) => ({ from: today, to: addDays(today, 90), histFrom: addDays(today, -365), histTo: addDays(today, 366) });
