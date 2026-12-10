/**
 * Faux PriceLabs COMPTÉ pour le banc de charge (US-124) : démarre le faux serveur du dépôt (src/lib/integrations/pricelabs-fake-server.ts) sur un port amont,
 * et le précède d'un relais qui horodate chaque appel (clé API, chemin, statut, durée). L'application lit le relais exactement comme elle lirait PriceLabs.
 * Sondes : GET /__meter (tous les appels horodatés + débit par minute et par clé) ; DELETE /__meter (remise à zéro) ; GET /__health.
 * Option CHARGE_PL_QUOTA=60 : le relais renvoie 429 au-delà de N appels par minute et par clé (fenêtre glissante), comme PriceLabs ; absent = aucun refus, comptage seul.
 * Aucune clé réelle, aucune requête vers Internet.
 */
import http from "node:http";
import { startFakePriceLabsServer } from "../../src/lib/integrations/pricelabs-fake-server";
import { PORTS } from "./config";

type Call = { t: number; key: string; method: string; path: string; status: number; ms: number };
const calls: Call[] = [];
const quota = Number(process.env.CHARGE_PL_QUOTA) || 0;
const recent = new Map<string, number[]>();

async function main() {
  const up = await startFakePriceLabsServer({ port: PORTS.pricelabsAmont });
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://meter.local");
    if (url.pathname === "/__health") { res.writeHead(200, { "content-type": "application/json" }); return void res.end('{"ok":true}'); }
    if (url.pathname === "/__meter") {
      if (req.method === "DELETE") { calls.length = 0; recent.clear(); res.writeHead(200); return void res.end("{}"); }
      res.writeHead(200, { "content-type": "application/json" }); return void res.end(JSON.stringify({ quota, calls }));
    }
    const key = String(req.headers["x-api-key"] ?? ""), t0 = Date.now();
    const finish = (status: number) => calls.push({ t: t0, key, method: req.method ?? "GET", path: url.pathname, status, ms: Date.now() - t0 });
    if (quota) {
      const w = (recent.get(key) ?? []).filter((x) => t0 - x < 60_000);
      if (w.length >= quota) { recent.set(key, w); finish(429); res.writeHead(429, { "content-type": "application/json", "retry-after": "5" }); return void res.end('{"error":"quota"}'); }
      w.push(t0); recent.set(key, w);
    }
    const out = http.request({ host: "127.0.0.1", port: PORTS.pricelabsAmont, path: req.url, method: req.method, headers: req.headers }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers); r.pipe(res); r.on("end", () => finish(r.statusCode ?? 502));
    });
    out.on("error", () => { finish(502); res.writeHead(502); res.end(); });
    req.pipe(out);
  });
  await new Promise<void>((ok) => server.listen(PORTS.pricelabs, "127.0.0.1", ok));
  console.log(`Faux PriceLabs compté sur http://127.0.0.1:${PORTS.pricelabs}/v1 (amont ${up.url}, quota ${quota || "aucun"})`);
}
main().catch((e) => { console.error(e); process.exit(1); });
