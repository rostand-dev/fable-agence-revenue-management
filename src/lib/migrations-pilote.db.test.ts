import fs from "node:fs";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db, newId, schema } from "@/db";
import { makeProperty, makeTenant } from "@/test/db";

/** Migration 0046 : les logements non démo ayant déjà un relevé importé deviennent pilotes. */
describe("migration 0046 : logements pilotes déjà rapprochés", () => {
  const file = path.join(process.cwd(), "drizzle", "0046_pilote_logements_deja_rapproches.sql");
  const run = () => db.execute(sql.raw(fs.readFileSync(file, "utf8")));
  const flag = async (id: string) => (await db.select({ r: schema.properties.reconciliationRequired }).from(schema.properties).where(eq(schema.properties.id, id)))[0].r;
  const statement = (tenantId: string, propertyId: string) => db.insert(schema.statementImports).values({ id: newId("stm"), tenantId, propertyId, channel: "AIRBNB", lines: [], ignored: {}, importedBy: "u", importedByName: "Test" });

  it("pose le marqueur sur les logements réels avec relevé, pas sur les démos ni sans relevé ; rejouable", async () => {
    const t = await makeTenant("pil46");
    const withStatement = await makeProperty(t.tenantId);
    const withoutStatement = await makeProperty(t.tenantId);
    const demo = await makeProperty(t.tenantId);
    await db.update(schema.properties).set({ isDemo: true }).where(eq(schema.properties.id, demo));
    await statement(t.tenantId, withStatement);
    await statement(t.tenantId, demo);

    await run();
    await run(); // deuxième passage : aucune erreur, aucun changement
    expect(await flag(withStatement)).toBe(true);
    expect(await flag(withoutStatement)).toBe(false);
    expect(await flag(demo)).toBe(false);

  });
});
