import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { count5xx, reset5xx } from "./http-errors";
import { currentLogContext } from "./logger";
import { withRequestLog } from "./request-log";

const lines = () => vi.mocked(process.stdout.write).mock.calls.map((c) => JSON.parse(String(c[0])) as Record<string, unknown>);
const req = (headers: Record<string, string> = {}, url = "http://localhost/api/x?token=abc", method = "GET") => new Request(url, { method, headers });

beforeEach(() => {
  vi.stubEnv("LOG_LEVEL", "debug");
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  reset5xx();
});
afterEach(() => { reset5xx(); });

describe("withRequestLog (US-120)", () => {
  it("journalise méthode, chemin sans paramètres, statut et durée ; renvoie l'identifiant du serveur dans la réponse", async () => {
    const res = await withRequestLog(async (_r: Request) => Response.json({ ok: true }, { status: 201 }))(req());
    expect(res.status).toBe(201);
    expect(res.headers.get("x-request-id")).toMatch(/^req_[a-f0-9]{20}$/);
    const [l] = lines();
    expect(l).toMatchObject({ level: "info", msg: "requête", method: "GET", path: "/api/x", status: 201, requestId: res.headers.get("x-request-id") });
    expect(JSON.stringify(l)).not.toContain("token=abc");
    expect(typeof l.durationMs).toBe("number");
  });
  it("reprend l'identifiant posé par le proxy (forme serveur) et le client à part ; ignore un x-request-id libre", async () => {
    const own = "req_0123456789abcdef0123";
    const ok = await withRequestLog(async (_r: Request) => new Response(null, { status: 204 }))(req({ "x-request-id": own, "x-client-request-id": "client-trace-1" }));
    expect(ok.headers.get("x-request-id")).toBe(own);
    expect(lines()[0]).toMatchObject({ requestId: own, clientRequestId: "client-trace-1" });
    vi.mocked(process.stdout.write).mockClear();
    const forged = await withRequestLog(async (_r: Request) => new Response(null, { status: 204 }))(req({ "x-request-id": "forged-by-client-1" }));
    expect(forged.headers.get("x-request-id")).toMatch(/^req_[a-f0-9]{20}$/);
    expect(lines()[0].requestId).not.toBe("forged-by-client-1");
    expect(lines()[0]).not.toHaveProperty("clientRequestId");
  });
  it("le contexte de journal de la route porte le requestId (un journal d'un service appelé pendant la requête)", async () => {
    let seen: unknown;
    const res = await withRequestLog(async (_r: Request) => { seen = currentLogContext().requestId; return new Response(null, { status: 204 }); })(req());
    expect(seen).toBe(res.headers.get("x-request-id"));
  });
  it("réponse aux en-têtes figés (fetch transmis tel quel) : renvoyée sans erreur, sans en-tête ajouté", async () => {
    const frozen = Response.redirect("http://localhost/ailleurs", 302); // Response.redirect : en-têtes immuables, comme une réponse de fetch transmise
    expect(() => frozen.headers.set("x-test", "1")).toThrow();
    const res = await withRequestLog(async (_r: Request) => frozen)(req());
    expect(res).toBe(frozen);
    expect(res.status).toBe(302);
    expect(res.headers.has("x-request-id")).toBe(false);
  });
  it("une exception est journalisée en erreur puis relancée telle quelle, sans être comptée en 5xx ici (onRequestError le fait)", async () => {
    const boom = new Error("boum pour marie@example.org");
    await expect(withRequestLog(async (_r: Request) => { throw boom; })(req())).rejects.toBe(boom);
    const [l] = lines();
    expect(l).toMatchObject({ level: "error", msg: "requête en échec", path: "/api/x" });
    expect(JSON.stringify(l)).not.toContain("marie@example.org");
    expect(count5xx(60_000)).toBe(0);
  });
  it("compte chaque réponse 5xx une fois, pas les 4xx", async () => {
    await withRequestLog(async (_r: Request) => new Response("x", { status: 500 }))(req());
    await withRequestLog(async (_r: Request) => new Response("x", { status: 503 }))(req());
    await withRequestLog(async (_r: Request) => new Response("x", { status: 404 }))(req());
    await withRequestLog(async (_r: Request) => new Response("x", { status: 200 }))(req());
    expect(count5xx(60_000)).toBe(2);
    expect(lines().map((l) => l.level)).toEqual(["error", "error", "info", "info"]);
  });
  it("option quiet : les 2xx passent en debug (absents avec LOG_LEVEL=info), les autres statuts restent visibles", async () => {
    vi.stubEnv("LOG_LEVEL", "info");
    const quiet = (status: number) => withRequestLog(async (_r: Request) => new Response(null, { status }), { quiet: true })(req());
    await quiet(200); await quiet(204);
    expect(lines()).toHaveLength(0);
    await quiet(401); await quiet(500);
    expect(lines().map((l) => [l.level, l.status])).toEqual([["info", 401], ["error", 500]]);
    vi.stubEnv("LOG_LEVEL", "debug");
    vi.mocked(process.stdout.write).mockClear();
    await quiet(200);
    expect(lines()[0]).toMatchObject({ level: "debug", status: 200 });
  });
  it("sans Request en premier argument : journalise quand même (chemin « ? »)", async () => {
    await withRequestLog(async (_n: number) => new Response(null, { status: 204 }))(1);
    expect(lines()[0]).toMatchObject({ path: "?", method: "GET", status: 204 });
  });
});
