import { describe, expect, it } from "vitest";
import { buildLine, createLogger, installStructuredConsole, logLevel, withLogContext, addLogContext } from "./logger";

const NOW = new Date("2026-12-10T08:30:00.000Z");
const capture = (env: Record<string, string | undefined> = {}) => {
  const lines: string[] = [];
  return { lines, log: createLogger({ sink: (l) => lines.push(l), env, now: () => NOW }), json: () => lines.map((l) => JSON.parse(l) as Record<string, unknown>) };
};

describe("journaux structurés (US-120)", () => {
  it("écrit une ligne JSON avec niveau, horodatage ISO, message, puis le contexte et la durée dans cet ordre", () => {
    const line = buildLine("info", "requête", { method: "GET", path: "/api/jobs", status: 200, durationMs: 12.6 }, { requestId: "req_1234567890", tenantId: "tn_1" }, NOW, {});
    expect(line).not.toContain("\n");
    const o = JSON.parse(line);
    expect(o).toMatchObject({ level: "info", time: "2026-12-10T08:30:00.000Z", msg: "requête", requestId: "req_1234567890", tenantId: "tn_1", durationMs: 13, method: "GET", path: "/api/jobs", status: 200 });
    expect(Object.keys(o).slice(0, 6)).toEqual(["level", "time", "msg", "requestId", "tenantId", "durationMs"]);
  });
  it("porte la tâche et le passage (job, jobId)", () => {
    const o = JSON.parse(buildLine("info", "passage terminé", {}, { job: "scheduler", jobId: "hb_abc" }, NOW, {}));
    expect(o).toMatchObject({ job: "scheduler", jobId: "hb_abc" });
    expect(o).not.toHaveProperty("requestId");
    expect(o).not.toHaveProperty("tenantId");
  });
  it("masque les données personnelles du message et des champs (e-mail, téléphone, IBAN, secret, identité du voyageur)", () => {
    const o = JSON.parse(buildLine("error", "échec pour jean.dupont@example.fr au 06 12 34 56 78", { iban: "FR7630006000011234567890189", detail: "Authorization: Bearer abcdef123456", guest_name: "Jean Dupont", email: "x@y.fr", nested: { token: "sk-abcdefghijklmnop12345" } }, {}, NOW, {}));
    const flat = JSON.stringify(o);
    for (const leak of ["jean.dupont", "06 12 34 56 78", "FR7630006000011234567890189", "abcdef123456", "Jean Dupont", "x@y.fr", "sk-abcdefghijklmnop12345"]) expect(flat, leak).not.toContain(leak);
    expect(o.msg).toContain("[e-mail masqué]");
  });
  it("LOG_PII_MASKING=off désactive le masquage (débogage local), comme pour console", () => {
    const o = JSON.parse(buildLine("info", "a@b.fr", {}, {}, NOW, { LOG_PII_MASKING: "off" }));
    expect(o.msg).toBe("a@b.fr");
  });
  it("sérialise une erreur (nom, message, pile) sans la laisser écraser les champs réservés", () => {
    const o = JSON.parse(buildLine("error", "boum", { err: new Error("connexion refusée pour a@b.fr"), level: "debug", msg: "autre", time: "x" }, {}, NOW, {}));
    expect(o.level).toBe("error"); expect(o.msg).toBe("boum"); expect(o.time).toBe("2026-12-10T08:30:00.000Z");
    expect(o.err.name).toBe("Error"); expect(o.err.message).toContain("[e-mail masqué]"); expect(o.err.stack).toContain("Error");
  });
  it("toute valeur Error d'un champ (pas seulement `err`) est sérialisée, jamais « {} »", () => {
    const o = JSON.parse(buildLine("error", "échec", { cause: new TypeError("refusé pour a@b.fr"), other: "x" }, {}, NOW, {}));
    expect(o.cause).toMatchObject({ name: "TypeError" });
    expect(o.cause.message).toContain("[e-mail masqué]");
    expect(o.cause.stack).toContain("TypeError");
    expect(o.other).toBe("x");
  });
  it("porte l'identifiant du client à côté du requestId serveur", () => {
    const o = JSON.parse(buildLine("info", "x", {}, { requestId: "req_0123456789abcdef0123", clientRequestId: "client-trace-1" }, NOW, {}));
    expect(Object.keys(o).slice(0, 5)).toEqual(["level", "time", "msg", "requestId", "clientRequestId"]);
  });
  it("ne plante jamais sur des champs non sérialisables", () => {
    const o = JSON.parse(buildLine("info", "x", { big: 10n as unknown }, {}, NOW, {}));
    expect(o.msg).toBe("x");
  });
  it("niveau réglé par LOG_LEVEL (défaut info, valeur inconnue = info)", () => {
    expect(logLevel({})).toBe("info");
    expect(logLevel({ LOG_LEVEL: "" })).toBe("info");
    expect(logLevel({ LOG_LEVEL: "trace" })).toBe("info");
    expect(logLevel({ LOG_LEVEL: " WARN " })).toBe("warn");
    const def = capture(); def.log.debug("d"); def.log.info("i"); def.log.warn("w"); def.log.error("e");
    expect(def.json().map((l) => l.level)).toEqual(["info", "warn", "error"]);
    const warn = capture({ LOG_LEVEL: "warn" }); warn.log.info("i"); warn.log.warn("w");
    expect(warn.json().map((l) => l.msg)).toEqual(["w"]);
    const dbg = capture({ LOG_LEVEL: "debug" }); dbg.log.debug("d");
    expect(dbg.json()).toHaveLength(1);
  });
  it("le contexte (requestId, job, tenantId) suit l'appel asynchrone et s'enrichit", async () => {
    const c = capture();
    await withLogContext({ requestId: "req_abcdefgh1" }, async () => {
      c.log.info("début");
      await new Promise((r) => setTimeout(r, 5));
      addLogContext({ tenantId: "tn_9" });
      c.log.info("après authentification");
    });
    c.log.info("hors contexte");
    const [a, b, d] = c.json();
    expect(a.requestId).toBe("req_abcdefgh1"); expect(a).not.toHaveProperty("tenantId");
    expect(b).toMatchObject({ requestId: "req_abcdefgh1", tenantId: "tn_9" });
    expect(d).not.toHaveProperty("requestId");
  });
  it("child() ajoute des champs fixes", () => {
    const c = capture(); c.log.child({ component: "planificateur" }).info("x");
    expect(c.json()[0].component).toBe("planificateur");
  });
});

describe("console structurée", () => {
  it("transforme console.* en lignes JSON masquées, au bon niveau, avec le contexte", () => {
    const lines: string[] = [];
    const fake = { log: () => {}, info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } as unknown as Console;
    expect(installStructuredConsole(fake, { sink: (l) => lines.push(l), env: {}, now: () => NOW })).toBe(true);
    expect(installStructuredConsole(fake, { sink: (l) => lines.push(l), env: {} })).toBe(false); // idempotent
    withLogContext({ job: "scheduler", jobId: "hb_1" }, () => {
      fake.error("[planificateur]", "p_1", "échec pour marie@example.org");
      fake.log("lecture de %d logements", 3);
      fake.debug("ignoré au niveau info");
      fake.warn(new Error("tel 06 12 34 56 78"));
    });
    const o = lines.map((l) => JSON.parse(l));
    expect(o).toHaveLength(3);
    expect(o[0]).toMatchObject({ level: "error", job: "scheduler", jobId: "hb_1", msg: "[planificateur] p_1 échec pour [e-mail masqué]" });
    expect(o[1]).toMatchObject({ level: "info", msg: "lecture de 3 logements" });
    expect(o[2].level).toBe("warn"); expect(o[2].msg).not.toContain("06 12 34 56 78");
  });
});
