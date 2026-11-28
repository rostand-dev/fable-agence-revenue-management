import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it, vi } from "vitest";

type Listener = (event: any) => void;

/** Exécute un service worker dans un faux environnement : écouteurs relevés, caches et réseau observables. */
function load(file: string) {
  const listeners = new Map<string, Listener>();
  const self = {
    addEventListener: (type: string, fn: Listener) => listeners.set(type, fn),
    skipWaiting: vi.fn(),
    clients: { claim: vi.fn(async () => {}) },
    registration: { unregister: vi.fn(async () => true), navigationPreload: { enable: vi.fn(async () => {}) } },
  };
  const caches = { keys: vi.fn(async () => ["ancien-cache", "autre"]), delete: vi.fn(async () => true), open: vi.fn(), match: vi.fn() };
  const fetch = vi.fn();
  vm.runInNewContext(readFileSync(path.join(process.cwd(), file), "utf8"), { self, caches, fetch, Response });
  /** Émet un événement et attend ce que le service worker demande d'attendre. */
  const emit = async (type: string, event: Record<string, unknown> = {}) => {
    const waited: Promise<unknown>[] = [];
    const respondWith = vi.fn((p: Promise<Response>) => waited.push(p));
    listeners.get(type)?.({ ...event, waitUntil: (p: Promise<unknown>) => waited.push(p), respondWith });
    await Promise.all(waited);
    return respondWith;
  };
  return { self, caches, fetch, listeners, emit };
}
const navigation = { mode: "navigate", method: "GET", url: "https://exemple.test/portefeuille" };

describe("service worker (public/sw.js)", () => {
  it("une nouvelle version prend la main tout de suite et supprime tout cache", async () => {
    const sw = load("public/sw.js");
    await sw.emit("install");
    expect(sw.self.skipWaiting).toHaveBeenCalled();
    await sw.emit("activate");
    expect(sw.caches.delete.mock.calls).toEqual([["ancien-cache"], ["autre"]]);
    // une réponse 401 préchargée n'ouvre pas la fenêtre d'identifiants (Preview protégée) : le préchargement reste coupé
    expect(sw.self.registration.navigationPreload.enable).not.toHaveBeenCalled();
    expect(sw.self.clients.claim).toHaveBeenCalled();
  });

  it("ne prend en charge que l'ouverture d'une page en lecture", async () => {
    const sw = load("public/sw.js");
    for (const request of [{ mode: "cors", method: "GET" }, { mode: "same-origin", method: "GET" }, { mode: "no-cors", method: "GET" }, { mode: "navigate", method: "POST" }]) {
      expect(await sw.emit("fetch", { request }), JSON.stringify(request)).not.toHaveBeenCalled();
    }
    expect(sw.fetch).not.toHaveBeenCalled();
  });

  it("réseau présent : la réponse du serveur est transmise telle quelle, même en erreur (401 d'une Preview, 500)", async () => {
    for (const status of [200, 401, 500]) {
      const sw = load("public/sw.js");
      const server = new Response("serveur", { status });
      sw.fetch.mockResolvedValue(server);
      const answered = await sw.emit("fetch", { request: navigation });
      expect(sw.fetch).toHaveBeenCalledWith(navigation);
      expect(await answered.mock.calls[0][0]).toBe(server);
    }
  });

  it("réseau coupé : page « Vous êtes hors ligne », sans rien lire ni écrire en cache", async () => {
    const sw = load("public/sw.js");
    sw.fetch.mockRejectedValue(new TypeError("Failed to fetch"));
    const res: Response = await (await sw.emit("fetch", { request: navigation })).mock.calls[0][0];
    expect(res.status).toBe(503);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const html = await res.text();
    expect(html).toContain("<h1>Vous êtes hors ligne</h1>");
    // la page se suffit : aucun fichier à aller chercher
    expect(html).not.toMatch(/<(script|link|img)\b|url\(/);
    expect(sw.caches.open).not.toHaveBeenCalled();
    expect(sw.caches.match).not.toHaveBeenCalled();
    expect(readFileSync(path.join(process.cwd(), "public/sw.js"), "utf8")).not.toMatch(/caches\.(open|match)|\.put\(|addAll|\.add\(|indexedDB/);
  });
});

describe("retrait (scripts/sw-retrait.js)", () => {
  it("remplace l'ancien, vide les caches, se désinscrit et n'intercepte rien", async () => {
    const sw = load("scripts/sw-retrait.js");
    await sw.emit("install");
    expect(sw.self.skipWaiting).toHaveBeenCalled();
    await sw.emit("activate");
    expect(sw.caches.delete).toHaveBeenCalledTimes(2);
    expect(sw.self.registration.unregister).toHaveBeenCalled();
    expect(sw.listeners.has("fetch")).toBe(false);
  });
});
