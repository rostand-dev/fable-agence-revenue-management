import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db, schema } from "@/db";
import { makeProperty, makeTenant } from "@/test/db";
import { prepareChat } from "../services/chat";
import { buildAgentSections, packText } from "./context-pack";

// Cause de l'incident : hors dossier, Lina ne recevait aucun fait et répondait « aucun logement dans les faits fournis ».
describe("contexte de conversation des agents (base réelle)", () => {
  async function espace() {
    const t = await makeTenant("ctx");
    const a = await makeProperty(t.tenantId, "Châtillon T3");
    await makeProperty(t.tenantId, "Évry T5");
    await db.update(schema.properties).set({ strategy: { basePriceCents: 9500, minPriceCents: 7000, maxPriceCents: 16000 } }).where(eq(schema.properties.id, a));
    await db.insert(schema.promotions).values({ id: "promo_ctx_" + t.tenantId, tenantId: t.tenantId, propertyId: a, channel: "AIRBNB", kind: "LAST_MINUTE", label: "Dernière minute", discountPct: 10, status: "ACTIVE" });
    return t;
  }

  it("la direction connaît les logements, la stratégie et les promotions", async () => {
    const t = await espace();
    const txt = packText(await buildAgentSections(t.tenantId, "direction", "OWNER"))!;
    expect(txt).toContain("Châtillon T3");
    expect(txt).toContain("Évry T5");
    expect(txt).toContain("2 logements enregistrés");
    expect(txt).toContain("prix de base");
    expect(txt).toContain("Dernière minute");
  });
  it("un spécialiste ne voit que son domaine : l'analyste marché ne voit ni la stratégie ni les promotions", async () => {
    const t = await espace();
    const txt = packText(await buildAgentSections(t.tenantId, "marche", "OWNER"))!;
    expect(txt).toContain("Châtillon T3");
    expect(txt).not.toContain("prix de base");
    expect(txt).not.toContain("Dernière minute");
  });
  it("l'espace d'un autre propriétaire n'est jamais lu", async () => {
    const t = await espace(), autre = await makeTenant("autre");
    await makeProperty(autre.tenantId, "Logement secret");
    expect(packText(await buildAgentSections(t.tenantId, "direction", "OWNER"))).not.toContain("Logement secret");
  });
  it("sans logement, le contexte le dit au lieu de rester vide", async () => {
    const t = await makeTenant("vide");
    expect(packText(await buildAgentSections(t.tenantId, "direction", "OWNER"))).toContain("Aucun logement n'est enregistré");
  });
  it("prepareChat : sans modèle, la réponse par règles liste les logements ; le rôle limite le contexte", async () => {
    const t = await espace();
    const c = await prepareChat(t.tenantId, "direction", null, "quels sont les noms de logement connus ?", "OWNER");
    expect(c.fallback).toContain("Châtillon T3");
    const lecture = await prepareChat(t.tenantId, "pricing", null, "quels logements ?", "OWNER_VIEWER");
    expect(lecture.fallback).toContain("Châtillon T3");
  });
  it("section indicateurs : un logement sans réservation est « inconnu », pas zéro", async () => {
    const t = await espace();
    const txt = packText(await buildAgentSections(t.tenantId, "reporting", "OWNER"))!;
    expect(txt).toContain("indicateurs certifiés");
    expect(txt).toContain("aucune réservation lue");
    expect(txt).not.toContain("prix de base");
  });
  it("AGENT_CONTEXT_MAX_CHARS limite la taille du bloc", async () => {
    const t = await espace();
    process.env.AGENT_CONTEXT_MAX_CHARS = "1000";
    try { expect(packText(await buildAgentSections(t.tenantId, "direction", "OWNER"))!.length).toBeLessThanOrEqual(1000); }
    finally { delete process.env.AGENT_CONTEXT_MAX_CHARS; }
  });
  it("le propriétaire du bien (lecture) ne reçoit ni veto ni stratégie, même via la direction", async () => {
    const t = await espace();
    const txt = packText(await buildAgentSections(t.tenantId, "direction", "OWNER_VIEWER"))!;
    expect(txt).toContain("Châtillon T3");
    expect(txt).not.toContain("veto");
    expect(txt).not.toContain("prix de base");
    expect(txt).not.toContain("Dernière minute");
  });
});
