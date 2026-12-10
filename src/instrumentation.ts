export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { start } = await import("./instrumentation-node");
    await start();
  }
}

/**
 * Toute erreur serveur de Next.js (page, action serveur, route, proxy) : une ligne JSON `level:"error"` avec l'identifiant de requête (en-tête x-request-id posé par le proxy),
 * et le compte pour l'alerte « erreurs 5xx en rafale » (US-120). Next renvoie lui-même la réponse 500 ; ceci ne fait qu'observer.
 */
export async function onRequestError(err: unknown, request: { path: string; method: string; headers: Record<string, string | string[] | undefined> }, context: { routerKind: string; routePath: string; routeType: string }) {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { reportRequestError } = await import("./instrumentation-node");
  reportRequestError(err, request, context);
}
