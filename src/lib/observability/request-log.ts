/**
 * Journal d'accès des routes API (US-120) : `export const GET = withRequestLog(async function GET(req) { … })`.
 * Une ligne JSON par requête (méthode, chemin sans paramètres, statut, durée) avec l'identifiant de requête posé par le proxy (src/proxy.ts) ; tout ce que la route journalise
 * pendant la requête (console.error d'un service, par exemple) porte le même `requestId`. Une réponse 5xx est comptée pour l'alerte « erreurs serveur en rafale » ;
 * une exception n'est comptée qu'une fois, par onRequestError (instrumentation.ts), puis relancée telle quelle : le comportement de la route ne change pas.
 */
import { record5xx } from "./http-errors";
import { log, withLogContext } from "./logger";
import { REQUEST_ID_HEADER, resolveRequestId } from "./request-id";

const pathOf = (req: Request): string => { try { return new URL(req.url).pathname; } catch { return "?"; } };

function withId(res: Response, requestId: string): Response {
  try { if (!res.headers.has(REQUEST_ID_HEADER)) res.headers.set(REQUEST_ID_HEADER, requestId); return res; }
  catch { return res; /* en-têtes figés (réponse d'un fetch transmise telle quelle) : le proxy a déjà posé l'identifiant */ }
}

export function withRequestLog<A extends unknown[]>(handler: (...args: A) => Promise<Response> | Response): (...args: A) => Promise<Response> {
  return async (...args: A) => {
    const req = args[0] instanceof Request ? args[0] : null;
    const requestId = resolveRequestId(req?.headers.get(REQUEST_ID_HEADER));
    const started = performance.now(), method = req?.method ?? "GET", path = req ? pathOf(req) : "?";
    return withLogContext({ requestId }, async () => {
      try {
        const res = await handler(...args);
        const level = res.status >= 500 ? "error" : "info";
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
