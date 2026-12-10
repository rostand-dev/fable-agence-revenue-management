export const dynamic = "force-dynamic";

/**
 * Le processus répond (US-120) : aucune base, aucun appel, aucune donnée. Pour une sonde « vivant » (redémarrer le conteneur s'il ne répond plus)
 * sans qu'une base lente ou en panne le fasse redémarrer pour rien ; /api/health dit, lui, si l'instance est prête et saine.
 */
export function GET() {
  return Response.json({ status: "alive" }, { headers: { "Cache-Control": "no-store" } });
}
