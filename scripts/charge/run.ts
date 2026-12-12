/**
 * Banc de charge (US-124) : lance l'application EN MODE PRODUCTION (`next start`, après `npm run build`) contre la base de charge, avec les faux serveurs PriceLabs (compté) et LLM,
 * joue des utilisateurs simultanés sur les parcours clés authentifiés, échantillonne CPU et mémoire (Node et PostgreSQL) et compare aux seuils.
 *
 *   npm run charge:run -- --profil cent-mono --vus 10,25,50 --duree 60        parcours utilisateurs
 *   npm run charge:run -- --profil cent --mode fond                            revue quotidienne planifiée de 100 logements (planificateur réel, faux PriceLabs et LLM)
 *   npm run charge:fumee                                                       fumée : profil pilote, 8 utilisateurs, 30 s ; code de sortie ≠ 0 si un seuil n'est pas tenu
 * Options : --vus 10,25,50 · --duree 60 (s par palier) · --pause 3000-8000 (ms de réflexion entre deux requêtes ; 0-0 = saturation) · --sans-seed (réutilise la base telle quelle) · --etiquette texte
 *           --quota 60 (le faux PriceLabs renvoie 429 au-delà de N appels/min/clé ; mode fond) · --charge-pendant-fond 10 (utilisateurs pendant le fond)
 * Aucune requête ne sort de la machine : application locale, base locale, faux serveurs locaux.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { CHARGE_PASSWORD, chargeEmail, chargeEnv, PORTS, PROFILS } from "./config";

const arg = (name: string, def?: string) => { const i = process.argv.indexOf("--" + name); return i >= 0 ? process.argv[i + 1] : def; };
const flag = (name: string) => process.argv.includes("--" + name);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ROOT = path.resolve(__dirname, "../..");
const BASE = `http://127.0.0.1:${PORTS.app}`;
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 charge-test";

// ───────────────────────── seuils (documentés et justifiés dans docs/test-de-charge.md) ─────────────────────────
export const SEUILS = { pageP95Ms: 1500, apiP95Ms: 500, healthP95Ms: 500, max5xx: 0, fondFenetreMin: 15,
  /** Mode fond : au plus 60 appels PriceLabs sur 60 s glissantes, par clé API (le quota de PriceLabs) ; aucune réponse 429 ; aucune lecture de logement en échec. */
  fondMaxParMinuteParCle: 60, fondMax429: 0, fondMaxLecturesEnEchec: 0 };

// ───────────────────────── processus et ressources ─────────────────────────
const children: ChildProcess[] = [];
const spawnLogged = (cmd: string, args: string[], env: Record<string, string>, log: string): ChildProcess => {
  mkdirSync(path.join(ROOT, "charge-results"), { recursive: true });
  const out = require("node:fs").openSync(path.join(ROOT, "charge-results", log), "w");
  const c = spawn(cmd, args, { cwd: ROOT, env: { ...process.env, ...env }, stdio: ["ignore", out, out] });
  children.push(c);
  return c;
};
const stopAll = () => { for (const c of children) { try { c.kill("SIGTERM"); } catch { /* déjà arrêté */ } } };
process.on("exit", stopAll);
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => { stopAll(); process.exit(130); });

const CLK = 100; // ticks/s (getconf CLK_TCK)
const cpuTicks = (pid: number): number => { try { const f = readFileSync(`/proc/${pid}/stat`, "utf8"); const a = f.slice(f.lastIndexOf(")") + 2).split(" "); return Number(a[11]) + Number(a[12]); } catch { return 0; } };
const rssKb = (pid: number): number => { try { return Number(readFileSync(`/proc/${pid}/statm`, "utf8").split(" ")[1]) * 4; } catch { return 0; } };
const kids = (pid: number): number[] => { try { return readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8").trim().split(/\s+/).filter(Boolean).map(Number).flatMap((c) => [c, ...kids(c)]); } catch { return []; } };
const pgPids = (): number[] => readdirSync("/proc").filter((d) => /^\d+$/.test(d)).map(Number).filter((p) => { try { return readFileSync(`/proc/${p}/comm`, "utf8").trim() === "postgres"; } catch { return false; } });
const sysCpu = () => { const a = readFileSync("/proc/stat", "utf8").split("\n")[0].split(/\s+/).slice(1).map(Number); const idle = a[3] + a[4], total = a.reduce((x, y) => x + y, 0); return { idle, total }; };

type Sample = { t: number; appCpuPct: number; appRssMb: number; pgCpuPct: number; pgRssMb: number; sysCpuPct: number; pgConns: number | null };
function startSampler(appPid: number, pool: pg.Pool, dbName: string) {
  const samples: Sample[] = [];
  let prev = { t: Date.now(), app: cpuTicks(appPid), pg: pgPids().reduce((s, p) => s + cpuTicks(p), 0), sys: sysCpu() }, stopped = false;
  const loop = (async () => {
    while (!stopped) {
      await sleep(1000);
      const t = Date.now(), dt = (t - prev.t) / 1000, pids = [appPid, ...kids(appPid)], pp = pgPids();
      const app = pids.reduce((s, p) => s + cpuTicks(p), 0), pgT = pp.reduce((s, p) => s + cpuTicks(p), 0), sys = sysCpu();
      let conns: number | null = null;
      try { conns = Number((await pool.query("select count(*)::int n from pg_stat_activity where datname=$1", [dbName])).rows[0].n); } catch { /* ignoré */ }
      samples.push({ t, appCpuPct: Math.max(0, ((app - prev.app) / CLK / dt) * 100), appRssMb: pids.reduce((s, p) => s + rssKb(p), 0) / 1024, pgCpuPct: Math.max(0, ((pgT - prev.pg) / CLK / dt) * 100), pgRssMb: pp.reduce((s, p) => s + rssKb(p), 0) / 1024, sysCpuPct: (1 - (sys.idle - prev.sys.idle) / (sys.total - prev.sys.total)) * 100, pgConns: conns });
      prev = { t, app, pg: pgT, sys };
    }
  })();
  return { stop: async () => { stopped = true; await loop; return samples; } };
}
const stat = (xs: number[]) => (xs.length ? { moy: +(xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(1), max: +Math.max(...xs).toFixed(1) } : { moy: 0, max: 0 });
const summarize = (s: Sample[]) => ({ appCpuPct: stat(s.map((x) => x.appCpuPct)), appRssMb: stat(s.map((x) => x.appRssMb)), pgCpuPct: stat(s.map((x) => x.pgCpuPct)), pgRssMb: stat(s.map((x) => x.pgRssMb)), sysCpuPct: stat(s.map((x) => x.sysCpuPct)), pgConns: stat(s.map((x) => x.pgConns ?? 0)) });

// ───────────────────────── client HTTP et connexion ─────────────────────────
type Obs = { route: string; ms: number; status: number; err?: string; t: number };
const decode = (h: string) => h.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");

/** Connexion réelle : lit le formulaire /connexion, renvoie ses champs cachés (identifiant d'action serveur) avec l'e-mail et le mot de passe, comme un navigateur sans JavaScript. */
async function login(email: string): Promise<{ cookie: string; ms: number }> {
  const t0 = performance.now();
  const page = await (await fetch(`${BASE}/connexion`, { headers: { "user-agent": UA } })).text();
  const form = new FormData();
  for (const m of page.matchAll(/<input[^>]*type="hidden"[^>]*>/g)) {
    const name = /name="([^"]*)"/.exec(m[0])?.[1], value = /value="([^"]*)"/.exec(m[0])?.[1] ?? "";
    if (name) form.append(decode(name), decode(value));
  }
  form.append("email", email); form.append("password", CHARGE_PASSWORD);
  const res = await fetch(`${BASE}/connexion`, { method: "POST", body: form, redirect: "manual", headers: { "user-agent": UA } });
  const raw = res.headers.getSetCookie().map((c) => c.split(";")[0]).find((c) => /^(__Host-)?ns_session=/.test(c));
  await res.arrayBuffer().catch(() => {});
  if (!raw) throw new Error(`connexion refusée (HTTP ${res.status})`);
  return { cookie: raw, ms: performance.now() - t0 };
}

type Route = { name: string; kind: "page" | "api" | "health"; weight: number; path: (c: Ctx) => string };
type Ctx = { propertyIds: string[]; codes: string[] };
const pick = <T,>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)];
const ROUTES: Route[] = [
  { name: "inbox (/)", kind: "page", weight: 3, path: () => "/" },
  { name: "portefeuille", kind: "page", weight: 3, path: () => "/portefeuille" },
  { name: "logements (liste)", kind: "page", weight: 1, path: () => "/logements" },
  { name: "fiche logement (aperçu)", kind: "page", weight: 2, path: (c) => `/logements/${pick(c.propertyIds)}` },
  { name: "fiche logement (90 jours)", kind: "page", weight: 2, path: (c) => `/logements/${pick(c.propertyIds)}?tab=calendrier` },
  { name: "fiche logement (économie)", kind: "page", weight: 1, path: (c) => `/logements/${pick(c.propertyIds)}?tab=economie` },
  { name: "dossier d'opportunité", kind: "page", weight: 2, path: (c) => `/dossier/${pick(c.codes)}` },
  { name: "API v1 liste logements", kind: "api", weight: 2, path: () => "/api/v1/properties" },
  { name: "API v1 qualité", kind: "api", weight: 1, path: (c) => `/api/v1/properties/${pick(c.propertyIds)}/quality` },
  { name: "/api/health", kind: "health", weight: 0, path: () => "/api/health" },
];
const totalWeight = ROUTES.reduce((s, r) => s + r.weight, 0);
const chooseRoute = (c: Ctx) => { let x = Math.random() * totalWeight; for (const r of ROUTES) if ((x -= r.weight) < 0) return r; return ROUTES[0]; };

async function request(r: Route, c: Ctx, cookie: string, out: Obs[]): Promise<void> {
  const t0 = performance.now(), p = r.path(c);
  try {
    const res = await fetch(BASE + p, { redirect: "manual", headers: { "user-agent": UA, ...(r.kind === "health" ? {} : { cookie }) } });
    const body = await res.arrayBuffer();
    const ms = performance.now() - t0;
    // 3xx : la session n'est plus reconnue (redirection vers la connexion) = erreur d'authentification, comptée à part
    out.push({ route: r.name, ms, status: res.status, err: res.status >= 300 ? (res.status >= 500 ? "5xx" : "non-200") : body.byteLength === 0 ? "vide" : undefined, t: Date.now() });
  } catch (e) { out.push({ route: r.name, ms: performance.now() - t0, status: 0, err: "réseau: " + (e instanceof Error ? e.message : String(e)).slice(0, 80), t: Date.now() }); }
}

const pct = (sorted: number[], q: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)] : 0);
function aggregate(obs: Obs[], seconds: number) {
  const byRoute = new Map<string, Obs[]>();
  for (const o of obs) byRoute.set(o.route, [...(byRoute.get(o.route) ?? []), o]);
  const line = (name: string, xs: Obs[]) => {
    const ms = xs.map((x) => x.ms).sort((a, b) => a - b);
    return { route: name, n: xs.length, rps: +(xs.length / seconds).toFixed(2), p50: Math.round(pct(ms, 0.5)), p95: Math.round(pct(ms, 0.95)), p99: Math.round(pct(ms, 0.99)), max: Math.round(ms[ms.length - 1] ?? 0), e5xx: xs.filter((x) => x.status >= 500).length, autres: xs.filter((x) => x.err && x.status < 500).length };
  };
  return { routes: [...byRoute.entries()].map(([k, v]) => line(k, v)).sort((a, b) => a.route.localeCompare(b.route)), total: line("TOUTES", obs) };
}
const verdictOf = (rows: ReturnType<typeof aggregate>["routes"]) => {
  const fails: string[] = [];
  for (const r of rows) {
    const kind = ROUTES.find((x) => x.name === r.route)?.kind ?? "page", lim = kind === "page" ? SEUILS.pageP95Ms : kind === "api" ? SEUILS.apiP95Ms : SEUILS.healthP95Ms;
    if (r.p95 >= lim) fails.push(`${r.route} : p95 ${r.p95} ms ≥ ${lim} ms`);
    if (r.e5xx > SEUILS.max5xx) fails.push(`${r.route} : ${r.e5xx} réponse(s) 5xx`);
    if (r.autres > 0) fails.push(`${r.route} : ${r.autres} réponse(s) non conformes (hors 5xx)`);
  }
  return fails;
};

// ───────────────────────── infrastructure ─────────────────────────
async function waitFor(url: string, ms: number) { const end = Date.now() + ms; for (;;) { try { const r = await fetch(url); if (r.status < 500) return; } catch { /* pas prêt */ } if (Date.now() > end) throw new Error("délai dépassé : " + url); await sleep(500); } }

async function startInfra(label: string, quota: number) {
  const env = chargeEnv();
  spawnLogged(process.execPath, ["--import", "tsx", "scripts/charge/pricelabs-meter.ts"], { ...env, CHARGE_PL_QUOTA: quota ? String(quota) : "" }, `${label}-pricelabs.log`);
  spawnLogged(process.execPath, ["--import", "tsx", "scripts/charge/fake-llm.ts"], env, `${label}-llm.log`);
  await waitFor(`http://127.0.0.1:${PORTS.pricelabs}/__health`, 60_000);
  await waitFor(`http://127.0.0.1:${PORTS.llm}/__health`, 60_000);
  const nextBin = path.join(ROOT, "node_modules/next/dist/bin/next");
  // CHARGE_APP_NODE_OPTIONS : diagnostic seulement (ex. « --cpu-prof --cpu-prof-dir=/tmp/prof » pour profiler le processus de l'application, jamais les faux serveurs)
  // --app-pid : application déjà lancée à la main (diagnostic : profil CPU qui doit se terminer proprement) ; le banc la mesure sans la démarrer
  if (arg("app-pid")) { await waitFor(`${BASE}/api/health`, 60_000); return { app: { pid: Number(arg("app-pid")) } as ChildProcess }; }
  const app = spawnLogged(process.execPath, [nextBin, "start", "-p", String(PORTS.app), "-H", "127.0.0.1"], { ...env, ...(process.env.CHARGE_APP_NODE_OPTIONS ? { NODE_OPTIONS: process.env.CHARGE_APP_NODE_OPTIONS } : {}) }, `${label}-app.log`);
  await waitFor(`${BASE}/api/health`, 120_000);
  return { app };
}

async function discover(pool: pg.Pool) {
  const tenants = (await pool.query("select u.tenant_id, u.email from users u order by u.email")).rows as { tenant_id: string; email: string }[];
  const ctx = new Map<string, Ctx & { email: string }>();
  for (const t of tenants) {
    const props = (await pool.query("select id from properties where tenant_id=$1 order by created_at", [t.tenant_id])).rows.map((r) => r.id as string);
    const codes = (await pool.query("select code from opportunities where tenant_id=$1 order by created_at desc limit 50", [t.tenant_id])).rows.map((r) => r.code as string);
    ctx.set(t.tenant_id, { propertyIds: props, codes: codes.length ? codes : ["S-0000-00"], email: t.email });
  }
  return [...ctx.values()];
}

// ───────────────────────── scénarios ─────────────────────────
/** Sonde de santé externe (comme le HEALTHCHECK Docker ou Traefik) : 2 requêtes par seconde pendant toute la mesure, sans session. */
function startHealthMonitor(sink: Obs[]) {
  let stop = false;
  const route = ROUTES.find((r) => r.kind === "health")!;
  const loop = (async () => { while (!stop) { await request(route, { propertyIds: [], codes: [] }, "", sink); await sleep(500); } })();
  return { stop: async () => { stop = true; await loop; } };
}

async function userSession(ctxs: Awaited<ReturnType<typeof discover>>, vus: number, seconds: number, pause: [number, number], sink: Obs[], logins: number[]) {
  const end = Date.now() + seconds * 1000;
  await Promise.all(Array.from({ length: vus }, async (_, i) => {
    const c = ctxs[i % ctxs.length];
    await sleep((i / vus) * Math.min(5000, seconds * 200)); // arrivée étalée
    let cookie: string;
    try { const l = await login(c.email); cookie = l.cookie; logins.push(l.ms); } catch (e) { sink.push({ route: "connexion", ms: 0, status: 0, err: "login: " + (e instanceof Error ? e.message : e), t: Date.now() }); return; }
    while (Date.now() < end) {
      await request(chooseRoute(c), c, cookie, sink);
      const wait = pause[0] + Math.random() * (pause[1] - pause[0]);
      if (wait > 0) await sleep(wait);
    }
  }));
}

async function loginScenario(ctxs: Awaited<ReturnType<typeof discover>>, concurrent: number, rounds: number) {
  const ms: number[] = [], health: Obs[] = []; let errors = 0;
  const mon = startHealthMonitor(health);
  for (let r = 0; r < rounds; r++) await Promise.all(Array.from({ length: concurrent }, async (_, i) => { try { ms.push((await login(ctxs[i % ctxs.length].email)).ms); } catch { errors++; } }));
  await mon.stop();
  ms.sort((a, b) => a - b);
  const h = health.map((x) => x.ms).sort((a, b) => a - b);
  // /api/health mesuré PENDANT les connexions : le hachage du mot de passe (scrypt synchrone) bloque la boucle d'événements de Node
  return { concurrent, rounds, n: ms.length, erreurs: errors, p50: Math.round(pct(ms, 0.5)), p95: Math.round(pct(ms, 0.95)), p99: Math.round(pct(ms, 0.99)), max: Math.round(ms[ms.length - 1] ?? 0), healthPendant: { n: h.length, p50: Math.round(pct(h, 0.5)), p95: Math.round(pct(h, 0.95)), max: Math.round(h[h.length - 1] ?? 0) } };
}

const md = (rows: ReturnType<typeof aggregate>) => ["| Parcours | n | req/s | p50 ms | p95 ms | p99 ms | max ms | 5xx | autres erreurs |", "|---|---:|---:|---:|---:|---:|---:|---:|---:|", ...[...rows.routes, rows.total].map((r) => `| ${r.route} | ${r.n} | ${r.rps} | ${r.p50} | ${r.p95} | ${r.p99} | ${r.max} | ${r.e5xx} | ${r.autres} |`)].join("\n");

async function main() {
  const fumee = flag("fumee");
  const profilName = arg("profil", fumee ? "pilote" : "cent-mono")!;
  const mode = arg("mode", "parcours")!;
  const vusList = (arg("vus", fumee ? "8" : "10,25,50")!).split(",").map(Number);
  const seconds = Number(arg("duree", fumee ? "20" : "60"));
  const [p0, p1] = (arg("pause", "3000-8000")!).split("-").map(Number);
  const label = `${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}-${profilName}-${mode}${arg("etiquette") ? "-" + arg("etiquette") : ""}`;
  if (!PROFILS[profilName]) throw new Error("Profil inconnu : " + profilName);
  Object.assign(process.env, chargeEnv());

  if (!flag("sans-seed")) {
    const r = spawnSync("npx", ["tsx", "scripts/charge/seed.ts", "--profil", profilName, ...(mode === "fond" ? ["--echeances", "dues"] : [])], { cwd: ROOT, stdio: "inherit", env: process.env });
    if (r.status !== 0) throw new Error("seed en échec");
  }
  if (!require("node:fs").existsSync(path.join(ROOT, ".next/BUILD_ID"))) throw new Error("Aucun build : lancez d'abord `npm run build`.");

  const dbUrl = new URL(chargeEnv().DATABASE_URL);
  const pool = new pg.Pool({ connectionString: chargeEnv().DATABASE_URL, max: 2 });
  const quota = Number(arg("quota", "0"));
  const infraT0 = Date.now();
  const { app } = await startInfra(label, mode === "fond" ? quota : 0);
  console.log(`[charge] application démarrée (pid ${app.pid}) en ${Math.round((Date.now() - infraT0) / 1000)} s ; ${mode}`);
  const out: Record<string, unknown> = { etiquette: label, date: new Date().toISOString(), profil: PROFILS[profilName], mode, node: process.version, machine: { cpus: require("node:os").cpus().length, memMo: Math.round(require("node:os").totalmem() / 1048576) } };
  const counts = (await pool.query("select (select count(*)::int from properties) props,(select count(*)::int from reservations) resas,(select count(*)::int from opportunities) opps,(select count(*)::int from audit_events) audit")).rows[0];
  out.donnees = counts;
  let exitCode = 0;
  try {
    const ctxs = await discover(pool);
    if (mode === "parcours") {
      // préchauffage : une requête par page (compilation des routes, caches de modules) hors mesure
      const warm = await login(ctxs[0].email); const w: Obs[] = [];
      for (const r of ROUTES) await request(r, ctxs[0], warm.cookie, w);
      const paliers: unknown[] = [];
      // connexion : avant les parcours, 5 puis 20 connexions simultanées
      out.connexion = [await loginScenario(ctxs, 5, 4), await loginScenario(ctxs, 20, 3)];
      console.log("[charge] connexion", JSON.stringify(out.connexion));
      for (const vus of vusList) {
        const obs: Obs[] = [], logins: number[] = [];
        const sampler = startSampler(app.pid!, pool, dbUrl.pathname.slice(1));
        const t0 = Date.now();
        const mon = startHealthMonitor(obs);
        await userSession(ctxs, vus, seconds, [p0, p1], obs, logins);
        await mon.stop();
        const secs = (Date.now() - t0) / 1000;
        const res = summarize(await sampler.stop());
        const agg = aggregate(obs, secs), fails = verdictOf(agg.routes);
        paliers.push({ vus, secondes: Math.round(secs), ...agg, ressources: res, verdict: fails.length ? "ÉCHEC" : "OK", echecs: fails });
        console.log(`\n### ${vus} utilisateurs simultanés, ${Math.round(secs)} s — ${fails.length ? "ÉCHEC" : "OK"}\n${md(agg)}\nRessources : ${JSON.stringify(res)}\n${fails.map((f) => "  ✗ " + f).join("\n")}`);
        if (fails.length) exitCode = 1;
      }
      out.paliers = paliers;
    } else if (mode === "fond") {
      exitCode = await fondScenario(out, app.pid!, pool, ctxs, dbUrl.pathname.slice(1), { p0, p1 }, Number(arg("charge-pendant-fond", "0")), quota);
    }
  } finally {
    mkdirSync(path.join(ROOT, "charge-results"), { recursive: true });
    writeFileSync(path.join(ROOT, "charge-results", label + ".json"), JSON.stringify(out, null, 2));
    console.log(`\n[charge] résultats bruts : charge-results/${label}.json`);
    await pool.end(); stopAll();
  }
  process.exit(exitCode);
}

/** Revue quotidienne planifiée : toutes les échéances sont dues au démarrage ; le vrai planificateur (premier passage 20 s après le démarrage) lit PriceLabs (faux, compté) et lance la revue des agents (faux LLM). */
async function fondScenario(out: Record<string, unknown>, appPid: number, pool: pg.Pool, ctxs: Awaited<ReturnType<typeof discover>>, dbName: string, pause: { p0: number; p1: number }, vusDuring: number, quota: number): Promise<number> {
  // compteur remis à zéro : seuls les appels de CE passage comptent
  await fetch(`http://127.0.0.1:${PORTS.pricelabs}/__meter`, { method: "DELETE" });
  const sampler = startSampler(appPid, pool, dbName);
  const t0 = Date.now(), obs: Obs[] = [], logins: number[] = [];
  const total = Number((await pool.query("select count(*)::int n from properties")).rows[0].n);
  let user: Promise<void> | null = null, stopUsers = false, mon: { stop: () => Promise<void> } | null = null;
  if (vusDuring > 0) {
    // utilisateurs pendant le fond : même parcours, jusqu'à la fin du passage
    mon = startHealthMonitor(obs);
    user = (async () => { while (!stopUsers) { await userSession(ctxs, vusDuring, 15, [pause.p0, pause.p1], obs, logins); } })();
  }
  const limit = Date.now() + 40 * 60_000;
  let doneAt: number | null = null, last = "";
  for (;;) {
    await sleep(2000);
    const r = (await pool.query("select (select count(*)::int from properties where (pricelabs->'lastSync'->>'at')::timestamptz > $1) lus, (select count(*)::int from review_runs where started_at > $1 and finished_at is not null and stats->>'trigger' in ('SCHEDULED','EVENT')) revues, (select count(*)::int from properties where next_review_at > now()) planifiees", [new Date(t0)])).rows[0];
    const hb = (await pool.query("select status, started_at, finished_at, duration_ms from job_heartbeats where job = 'scheduler' order by started_at desc limit 1").catch(() => ({ rows: [] as any[] }))).rows[0];
    const line = `lus ${r.lus}/${total} · revues ${r.revues}/${total} · scheduler ${hb?.status ?? "—"}`;
    if (line !== last) { console.log(`[fond +${Math.round((Date.now() - t0) / 1000)} s] ${line}`); last = line; }
    // passage fini : le battement du planificateur démarré après le lancement est terminé (des revues peuvent manquer si une lecture a échoué : elles sont comptées plus bas)
    if (hb?.finished_at && +new Date(hb.started_at) >= t0 - 1000 && r.lus >= total) { doneAt = +new Date(hb.finished_at); break; }
    if (Date.now() > limit) break;
  }
  stopUsers = true; if (user) await user; if (mon) await mon.stop();
  const samples = await sampler.stop();
  const meter = await (await fetch(`http://127.0.0.1:${PORTS.pricelabs}/__meter`)).json() as { quota: number; calls: { t: number; key: string; path: string; status: number; ms: number }[] };
  const calls = meter.calls.filter((c) => c.t >= t0);
  // débit PriceLabs : appels par minute civile, global et par clé (fenêtre glissante de 60 s : maximum observé)
  const byKey = new Map<string, number[]>();
  for (const c of calls) byKey.set(c.key, [...(byKey.get(c.key) ?? []), c.t]);
  const slide = (ts: number[]) => { ts.sort((a, b) => a - b); let max = 0, j = 0; for (let i = 0; i < ts.length; i++) { while (ts[i] - ts[j] >= 60_000) j++; max = Math.max(max, i - j + 1); } return max; };
  const perMin = new Map<number, number>(); for (const c of calls) perMin.set(Math.floor((c.t - t0) / 60_000), (perMin.get(Math.floor((c.t - t0) / 60_000)) ?? 0) + 1);
  const endpoints: Record<string, number> = {}; for (const c of calls) endpoints[c.path] = (endpoints[c.path] ?? 0) + 1;
  const dur = doneAt ? (doneAt - t0) / 1000 : null;
  const hb = (await pool.query("select status, started_at, finished_at, duration_ms, error from job_heartbeats where job='scheduler' order by started_at desc limit 3").catch(() => ({ rows: [] }))).rows;
  const agent = (await pool.query("select count(*)::int n, count(*) filter (where error is not null)::int err from agent_runs where created_at > $1", [new Date(t0)])).rows[0];
  const ls = (await pool.query("select count(*) filter (where pricelabs->'lastSync'->>'ok'='true')::int ok, count(*) filter (where pricelabs->'lastSync'->>'ok'='false')::int ko from properties")).rows[0];
  const rev = (await pool.query("select (finished_at - started_at) as d from review_runs where started_at > $1 and finished_at is not null", [new Date(t0)])).rows.map((r) => r.d);
  const revMs = rev.map((d: any) => (d.seconds ?? 0) * 1000 + (d.milliseconds ?? 0) + (d.minutes ?? 0) * 60000).sort((a: number, b: number) => a - b);
  const sorted = calls.map((c) => c.ms).sort((a, b) => a - b);
  out.fond = {
    logements: total, passageCompletSecondes: dur, heartbeats: hb, appelsPriceLabs: calls.length, parEndpoint: endpoints,
    appelsParLogement: +(calls.length / total).toFixed(2), statuts: calls.reduce((m: Record<string, number>, c) => ((m[c.status] = (m[c.status] ?? 0) + 1), m), {}),
    debitMaxGlissant60sParCle: Object.fromEntries([...byKey.entries()].map(([k, v]) => [k.slice(-8), slide(v)])), debitMaxGlissant60sGlobal: slide(calls.map((c) => c.t)),
    appelsParMinute: Object.fromEntries([...perMin.entries()].sort((a, b) => a[0] - b[0])), quotaSimule: quota || null,
    latencePriceLabsMs: { p50: Math.round(pct(sorted, 0.5)), p95: Math.round(pct(sorted, 0.95)), max: sorted[sorted.length - 1] ?? 0 },
    lecturesOk: ls.ok, lecturesEnEchec: ls.ko, executionsAgents: agent, revuesParLogementMs: { n: revMs.length, p50: Math.round(pct(revMs, 0.5)), p95: Math.round(pct(revMs, 0.95)), max: revMs[revMs.length - 1] ?? 0 },
    ressources: summarize(samples),
    parcoursPendantFond: vusDuring ? aggregate(obs, (Date.now() - t0) / 1000) : null,
  };
  console.log("\n[fond] " + JSON.stringify(out.fond, null, 2));
  const f = out.fond as { debitMaxGlissant60sParCle: Record<string, number>; statuts: Record<string, number>; lecturesEnEchec: number };
  const echecs: string[] = [];
  if (dur === null) echecs.push("passage non terminé dans le délai de l'essai");
  else if (dur / 60 > SEUILS.fondFenetreMin) echecs.push(`passage complet en ${(dur / 60).toFixed(1)} min (seuil ${SEUILS.fondFenetreMin} min)`);
  const pire = Math.max(0, ...Object.values(f.debitMaxGlissant60sParCle));
  if (pire > SEUILS.fondMaxParMinuteParCle) echecs.push(`débit glissant ${pire} appels/60 s sur une clé (seuil ${SEUILS.fondMaxParMinuteParCle})`);
  const n429 = f.statuts["429"] ?? 0;
  if (n429 > SEUILS.fondMax429) echecs.push(`${n429} réponse(s) 429 de PriceLabs (seuil ${SEUILS.fondMax429})`);
  if (f.lecturesEnEchec > SEUILS.fondMaxLecturesEnEchec) echecs.push(`${f.lecturesEnEchec} lecture(s) de logement en échec (seuil ${SEUILS.fondMaxLecturesEnEchec})`);
  (out.fond as Record<string, unknown>).verdict = echecs.length ? "ÉCHEC" : "OK"; (out.fond as Record<string, unknown>).echecs = echecs;
  console.log(`[fond] verdict : ${echecs.length ? "ÉCHEC" : "OK"}${echecs.map((e) => "\n  ✗ " + e).join("")}`);
  return echecs.length ? 1 : 0;
}

main().catch((e) => { console.error("[charge] échec :", e instanceof Error ? e.message : e); stopAll(); process.exit(2); });
