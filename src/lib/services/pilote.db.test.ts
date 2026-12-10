import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db, schema } from "@/db";
import { listAuditEvents } from "@/lib/audit/query";
import { ROLES, type Role } from "@/lib/rbac";
import { OPERATOR_ONLY_MESSAGE } from "@/lib/rights";
import { makeProperty, makeTenant } from "@/test/db";

// Marqueur « logement pilote » (US-054, lot 2) : posé par l'exploitant de la plateforme seulement, audité avant → après, isolé par espace.
type Actor = { id: string; name: string; tenantId: string; role: Role; email: string };
let current: Actor;
const user = () => ({ sessionId: "s", passwordVerified: true, tenantName: "Test", settings: {}, ...current });
vi.mock("@/lib/auth", async (orig) => ({ ...(await orig<typeof import("@/lib/auth")>()), getUser: async () => user(), requireUser: async () => user() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { setPilotAction } from "@/app/actions/validations";
import { getValidations } from "@/lib/services/validations";
import { propertyView } from "@/lib/api/v1";

const OPERATOR = "exploitant@test.local";
const form = (propertyId: string, pilot: string) => { const fd = new FormData(); fd.set("propertyId", propertyId); fd.set("pilot", pilot); return fd; };
const flag = async (id: string) => (await db.select().from(schema.properties).where(eq(schema.properties.id, id)))[0].reconciliationRequired;
const events = async (tenantId: string, type: string) => (await listAuditEvents(tenantId, { limit: 200 })).events.filter((e) => e.type === type);

let a: Awaited<ReturnType<typeof makeTenant>>, b: Awaited<ReturnType<typeof makeTenant>>, pa: string, pb: string;
beforeAll(async () => {
  vi.stubEnv("LLM_ADMIN_EMAILS", OPERATOR);
  a = await makeTenant("pilote-a"); b = await makeTenant("pilote-b");
  pa = await makeProperty(a.tenantId, "Pilote A"); pb = await makeProperty(b.tenantId, "Pilote B");
});
afterAll(() => vi.unstubAllEnvs());
beforeEach(() => { current = { ...a.actor, email: OPERATOR }; });

describe("marqueur logement pilote", () => {
  it("est faux par défaut : aucune migration ne l'active", async () => {
    expect(await flag(pa)).toBe(false);
    expect((await getValidations(a.tenantId, pa)).reconciliationRequired).toBe(false);
    expect(propertyView({ ...(await db.select().from(schema.properties).where(eq(schema.properties.id, pa)))[0] }).reconciliationRequired).toBe(false);
  });

  it("l'exploitant le pose puis le retire, avec un audit avant → après à chaque changement", async () => {
    expect(await setPilotAction(null, form(pa, "1"))).toMatchObject({ ok: expect.stringContaining("pilote") });
    expect(await flag(pa)).toBe(true);
    expect((await getValidations(a.tenantId, pa)).reconciliationRequired).toBe(true);
    // reposer la même valeur ne change rien et ne consigne rien
    await setPilotAction(null, form(pa, "1"));
    expect(await events(a.tenantId, "property.pilot_set")).toHaveLength(1);
    expect(await setPilotAction(null, form(pa, "0"))).toMatchObject({ ok: expect.any(String) });
    expect(await flag(pa)).toBe(false);
    const audit = await events(a.tenantId, "property.pilot_set");
    expect(audit).toHaveLength(2);
    expect(audit.map((e) => e.payload)).toEqual([{ before: true, after: false }, { before: false, after: true }]);
    expect(audit[0]).toMatchObject({ actor: "user:" + a.userId, entity: "Property", entityId: pa });
  });

  it.each(ROLES)("%s sans être l'exploitant : refusé, rien modifié, tentative consignée", async (role) => {
    current = { ...a.actor, role, email: "proprietaire@test.local" };
    const denied = (await events(a.tenantId, "access.denied")).length, changed = (await events(a.tenantId, "property.pilot_set")).length;
    expect(await setPilotAction(null, form(pa, "1"))).toEqual({ error: OPERATOR_ONLY_MESSAGE });
    expect(await flag(pa)).toBe(false);
    const after = await events(a.tenantId, "access.denied");
    expect(after).toHaveLength(denied + 1);
    // on cible la tentative de ce logement, sans supposer l'ordre du journal
    const mine = after.filter((e) => e.entityId === pa && (e.payload as { role?: string })?.role === role);
    expect(mine.length).toBeGreaterThanOrEqual(1);
    expect(mine[0]).toMatchObject({ actor: "user:" + a.userId, entityId: pa, payload: { required: "operator", role } });
    expect(await events(a.tenantId, "property.pilot_set")).toHaveLength(changed);
  });

  it.each(ROLES)("l'exploitant est accepté quel que soit son rôle dans son espace (%s)", async (role) => {
    current = { ...a.actor, role, email: OPERATOR };
    try {
      expect(await setPilotAction(null, form(pa, "1"))).toMatchObject({ ok: expect.any(String) });
      expect(await flag(pa)).toBe(true);
    } finally {
      await db.update(schema.properties).set({ reconciliationRequired: false }).where(eq(schema.properties.id, pa));
    }
  });

  it("l'exploitant ne touche pas un logement d'un autre espace", async () => {
    expect(await setPilotAction(null, form(pb, "1"))).toEqual({ error: "Logement introuvable." });
    expect(await flag(pb)).toBe(false);
    expect(await events(b.tenantId, "property.pilot_set")).toHaveLength(0);
  });

  it("valeur invalide et logement de démonstration refusés", async () => {
    expect(await setPilotAction(null, form(pa, "peut-être"))).toEqual({ error: "Indiquez si le logement est pilote." });
    const demo = await makeProperty(a.tenantId, "Démo");
    await db.update(schema.properties).set({ isDemo: true }).where(and(eq(schema.properties.id, demo)));
    expect(await setPilotAction(null, form(demo, "1"))).toEqual({ error: "Un logement de démonstration ne se modifie pas." });
    expect(await flag(demo)).toBe(false);
  });

  it("l'adresse de l'exploitant est reconnue sans tenir compte de la casse", async () => {
    current = { ...a.actor, email: "  EXPLOITANT@test.local " };
    try {
      expect(await setPilotAction(null, form(pa, "1"))).toMatchObject({ ok: expect.any(String) });
    } finally {
      await db.update(schema.properties).set({ reconciliationRequired: false }).where(eq(schema.properties.id, pa));
    }
  });
});
