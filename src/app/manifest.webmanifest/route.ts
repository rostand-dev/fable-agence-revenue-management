import { WEB_MANIFEST } from "@/lib/pwa/manifest";

export const dynamic = "force-static";

/** Manifeste de l'application installable (voir src/lib/pwa/manifest.ts). Aucune donnée : un fichier fixe. */
export function GET() {
  return new Response(JSON.stringify(WEB_MANIFEST), { headers: { "Content-Type": "application/manifest+json; charset=utf-8", "Cache-Control": "public, max-age=0, must-revalidate" } });
}
