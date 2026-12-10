/**
 * Journal d'accès des routes API (US-120) : `export const GET = withRequestLog(async function GET(req) { … })`.
 * Une ligne JSON par requête (méthode, chemin sans paramètres, statut, durée) avec l'identifiant de requête posé par le proxy (src/proxy.ts, toujours généré par le serveur) et,
 * s'il existe, l'identifiant envoyé par le client (`clientRequestId`) ; tout ce que la route journalise pendant la requête (console.error d'un service, par exemple) porte le même `requestId`.
 * Une réponse 5xx est comptée pour l'alerte « erreurs serveur en rafale » ; une exception n'est comptée qu'une fois, par onRequestError (instrumentation.ts), puis relancée telle quelle :
 * le comportement de la route ne change pas.
 *
 * Option `{ quiet: true }` : routes d'interrogation très fréquentes (/api/jobs, /api/session/touch…). Leurs réponses 2xx sont journalisées au niveau debug (invisibles avec LOG_LEVEL=info) ;
 * les autres statuts (4xx, 5xx) et les exceptions restent journalisés comme pour toute route.
 */
import { record5xx } from "./http-errors";
import { log, withLogContext } from "./logger";
import { CLIENT_REQUEST_ID_HEADER, clientRequestIdOf, REQUEST_ID_HEADER, serverRequestId } from "./request-id";

const pathOf = (req: Request): string => { try { return new URL(req.url).pathname; } catch { return "?"; } };

function withId(res: Response, requestId: string): Response {
  try { if (!res.headers.has(REQUEST_ID_HEADER)) res.headers.set(REQUEST_ID_HEADER, requestId); return res; }
  catch { return res; /* en-têtes figés (réponse d'un fetch transmise telle quelle) : le proxy a déjà posé l'identifiant */ }
}

export type RequestLogOptions = { /** 2xx journalisés en debug (route interrogée très souvent). */ quiet?: boolean };

export function withRequestLog<A extends unknown[]>(handler: (...args: A) => Promise<Response> | Response, opts: RequestLogOptions = {}): (...args: A) => Promise<Response> {
  return async (...args: A) => {
    const req = args[0] instanceof Request ? args[0] : null;
    // seul un identifiant de forme serveur (posé par le proxy) est repris ; sinon un nouveau : une valeur libre n'est jamais un requestId
    const requestId = serverRequestId(req?.headers.get(REQUEST_ID_HEADER));
    const clientRequestId = clientRequestIdOf(req?.headers.get(CLIENT_REQUEST_ID_HEADER));
    const started = performance.now(), method = req?.method ?? "GET", path = req ? pathOf(req) : "?";
    return withLogContext({ requestId, ...(clientRequestId ? { clientRequestId } : {}) }, async () => {
      try {
        const res = await handler(...args);
        const level = res.status >= 500 ? "error" : opts.quiet && res.status >= 200 && res.status < 300 ? "debug" : "info";
        log[level]("requête", { method, path, status: res.status, durationMs: performance.now() - started });
        if (res.status >= 500) record5xx();
        return withId(res, requestId);
      } catch (e) {
        log.error("requête en échec", { method, path, durationMs: performance.now() - started, err: e });
        throw e;
      }
    });
  };
}
