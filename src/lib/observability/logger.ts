/**
 * Journaux structurés (US-120) : une ligne JSON par événement sur la sortie standard, lisible dans Coolify (Logs) ou avec `docker logs … | jq`.
 *
 * Champs, dans cet ordre : `level` (debug, info, warn, error), `time` (ISO 8601, UTC), `msg`, puis quand ils sont connus
 * `requestId` (requête HTTP, toujours généré par le serveur), `clientRequestId` (identifiant envoyé par le client, s'il est valide), `job` (nom de la tâche planifiée) et `jobId` (identifiant du passage), `tenantId`, `durationMs`, puis les champs propres à l'événement
 * (`method`, `path`, `status`, `err`…). Le contexte (requestId, job, tenantId) suit tout l'appel asynchrone : un `console.error` d'un service, dans une requête ou
 * un passage de tâche, porte donc le même `requestId` ou `jobId`.
 *
 * Données personnelles : le message et chaque champ passent par le masquage de lib/privacy/pii.ts (e-mail, téléphone, IBAN, carte, secrets, clés d'identité du voyageur).
 * LOG_PII_MASKING=off le désactive, comme pour console.* (débogage local seulement).
 * Niveau : variable LOG_LEVEL (debug, info, warn, error ; défaut info ; valeur inconnue ou vide : info), lue à chaque écriture.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { format } from "node:util";
import { maskLogArgs, maskPii, redactPii } from "@/lib/privacy/pii";

export const LEVELS = ["debug", "info", "warn", "error"] as const;
export type Level = (typeof LEVELS)[number];
const RANK: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export type LogContext = { requestId?: string; clientRequestId?: string; job?: string; jobId?: string; tenantId?: string };
export type LogFields = Record<string, unknown> & { err?: unknown; durationMs?: number };
type Env = Record<string, string | undefined>;

/** Niveau minimal écrit : LOG_LEVEL, sinon info. */
export function logLevel(env: Env = process.env): Level {
  const v = (env.LOG_LEVEL ?? "").trim().toLowerCase();
  return (LEVELS as readonly string[]).includes(v) ? (v as Level) : "info";
}
const maskingOn = (env: Env) => (env.LOG_PII_MASKING ?? "").trim().toLowerCase() !== "off";

const store = new AsyncLocalStorage<LogContext>();
/** Exécute `fn` avec ce contexte de journal (fusionné avec celui de l'appelant). */
export const withLogContext = <T,>(ctx: LogContext, fn: () => T): T => store.run({ ...store.getStore(), ...ctx }, fn);
export const currentLogContext = (): LogContext => store.getStore() ?? {};
/** Complète le contexte en cours (le tenantId n'est connu qu'après l'authentification). Sans effet hors contexte. */
export function addLogContext(ctx: LogContext): void { const s = store.getStore(); if (s) Object.assign(s, ctx); }

function serializeError(e: unknown): unknown {
  if (e instanceof Error) return { name: e.name, message: e.message, stack: e.stack?.split("\n").slice(0, 12).join("\n") };
  return e;
}

/** Une ligne de journal (sans retour à la ligne final). Pure : testée telle quelle. */
export function buildLine(level: Level, msg: string, fields: LogFields = {}, ctx: LogContext = {}, now: Date = new Date(), env: Env = process.env): string {
  const { err, durationMs, ...rest } = fields;
  const mask = maskingOn(env);
  const clean = <T,>(v: T): T => (mask ? (redactPii(v) as T) : v);
  // toute valeur Error (pas seulement la clé `err`) est sérialisée : JSON.stringify d'une Error donne `{}`
  const extra: Record<string, unknown> = clean(Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, serializeError(v)])));
  const base: Record<string, unknown> = {
    level, time: now.toISOString(), msg: mask ? maskPii(String(msg)) : String(msg),
    ...(ctx.requestId ? { requestId: ctx.requestId } : {}),
    ...(ctx.clientRequestId ? { clientRequestId: ctx.clientRequestId } : {}),
    ...(ctx.job ? { job: ctx.job } : {}),
    ...(ctx.jobId ? { jobId: ctx.jobId } : {}),
    ...(ctx.tenantId ? { tenantId: ctx.tenantId } : {}),
    ...(typeof durationMs === "number" ? { durationMs: Math.round(durationMs) } : {}),
  };
  // les champs réservés (level, time, msg, requestId…) ne se laissent pas écraser par ceux de l'événement
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(extra)) if (!(k in base)) out[k] = v;
  if (err !== undefined) out.err = clean(serializeError(err));
  try { return JSON.stringify(out); }
  catch { return JSON.stringify({ level, time: base.time, msg: base.msg, logError: "champs non sérialisables" }); }
}

export type Sink = (line: string) => void;
const stdout: Sink = (line) => { process.stdout.write(line + "\n"); };

export type Logger = Record<Level, (msg: string, fields?: LogFields) => void> & { child: (extra: LogFields) => Logger };
/** `sink` et `env` sont réglables pour les tests ; par défaut : sortie standard et variables du processus (lues à chaque écriture). */
export function createLogger(opts: { sink?: Sink; env?: Env; now?: () => Date; bound?: LogFields } = {}): Logger {
  const emit = (level: Level, msg: string, fields?: LogFields) => {
    const env = opts.env ?? process.env;
    if (RANK[level] < RANK[logLevel(env)]) return;
    (opts.sink ?? stdout)(buildLine(level, msg, { ...opts.bound, ...fields }, currentLogContext(), opts.now?.() ?? new Date(), env));
  };
  return {
    debug: (m, f) => emit("debug", m, f), info: (m, f) => emit("info", m, f), warn: (m, f) => emit("warn", m, f), error: (m, f) => emit("error", m, f),
    child: (extra) => createLogger({ ...opts, bound: { ...opts.bound, ...extra } }),
  };
}
/** Journal de l'application. */
export const log = createLogger();

const CONSOLE_LEVEL = { log: "info", info: "info", debug: "debug", warn: "warn", error: "error" } as const;
const bridged = new WeakSet<object>();
/**
 * Fait de `console.log/info/warn/error/debug` des lignes JSON (même format, même contexte) : les `console.error("[planificateur]", …)` existants et ceux des bibliothèques
 * sont donc structurés sans modifier chaque appel. Les arguments sont masqués (pii.ts) puis assemblés comme le fait console (`%s`, objets, piles d'erreur).
 * Tout part sur la sortie standard, erreurs comprises (Coolify réunit les deux flux, mais un seul rend l'ordre des lignes certain). Idempotente.
 */
export function installStructuredConsole(target: Pick<Console, keyof typeof CONSOLE_LEVEL> = console, opts: { sink?: Sink; env?: Env; now?: () => Date } = {}): boolean {
  if (bridged.has(target)) return false;
  bridged.add(target);
  const lg = createLogger(opts);
  for (const name of Object.keys(CONSOLE_LEVEL) as (keyof typeof CONSOLE_LEVEL)[]) {
    target[name] = (...args: unknown[]) => {
      const env = opts.env ?? process.env;
      lg[CONSOLE_LEVEL[name]](format(...(maskingOn(env) ? maskLogArgs(args) : args)));
    };
  }
  return true;
}
