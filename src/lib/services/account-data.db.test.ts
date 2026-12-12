import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db, newId, schema } from "@/db";
import { hashPassword } from "@/lib/auth";
import { unzip } from "@/lib/privacy/zip";
import { makeProperty, makeTenant } from "@/test/db";
import { buildAccountExport, ExportTooLargeError } from "./account-data";

async function account(label: string) {
  const t = await makeTenant(label);
  const email = `${label.toLowerCase()}-${t.userId}@exemple.test`, name = `Prénom ${label}`;
  await db.update(schema.users).set({ email, name, passwordHash: await hashPassword("mot-de-passe-solide-1") }).where(eq(schema.users.id, t.userId));
  return { ...t, email, name };
}

describe("export des données du compte", () => {
  it("produit une archive complète (JSON + CSV), limitée à l'espace, sans secret", async () => {
    const a = await account("ExportA"), b = await account("ExportB");
    await makeProperty(a.tenantId, "Villa Export A");
    await makeProperty(b.tenantId, "Villa Export B");
    await db.insert(schema.owners).values({ id: newId("own"), tenantId: a.tenantId, name: "Claire Export", email: "claire@export.test", notes: "n" });
    await db.insert(schema.owners).values({ id: newId("own"), tenantId: b.tenantId, name: "Voisin Secret", email: "voisin@export.test", notes: "n" });
    await db.insert(schema.sessions).values({ id: "ses_SECRETSESSION", userId: a.userId, expiresAt: new Date(Date.now() + 86_400_000) });
    await db.insert(schema.llmCredentials).values({ tenantId: a.tenantId, provider: "anthropic", apiKeyEnc: "v1.CLECHIFFREE.y.z", keyHint: "••••1234" });

    const ex = await buildAccountExport({ id: a.userId, tenantId: a.tenantId }, new Date("2026-12-10T10:00:00Z"));
    expect(ex.filename).toBe("nuitsignal-donnees-2026-12-10.zip");
    const files = unzip(ex.bytes);
    const names = files.map((f) => f.name);
    for (const n of ["LISEZ-MOI.txt", "manifeste.json", "donnees.json", "csv/compte.csv", "csv/proprietaires.csv", "csv/logements.csv", "csv/reservations.csv", "csv/journal_audit.csv"]) expect(names, n).toContain(n);
    const all = files.map((f) => f.data.toString("utf8")).join("\n");
    expect(all).toContain(a.email);
    expect(all).toContain("Claire Export");
    expect(all).toContain("Villa Export A");
    // isolation entre espaces
    for (const other of ["Voisin Secret", "voisin@export.test", "Villa Export B", b.email]) expect(all, other).not.toContain(other);
    // jamais de secret
    for (const secret of ["scrypt$", "SECRETSESSION", "CLECHIFFREE"]) expect(all, secret).not.toContain(secret);
    const donnees = JSON.parse(files.find((f) => f.name === "donnees.json")!.data.toString("utf8"));
    expect(donnees.cles_ia.lignes[0]).toMatchObject({ fournisseur: "anthropic" });
    const manifest = JSON.parse(files.find((f) => f.name === "manifeste.json")!.data.toString("utf8"));
    expect(manifest.sections.find((s: { key: string }) => s.key === "proprietaires").rows).toBe(1);
  });

  it("reprend les rubriques liées à la personne (relevés, remboursements, confirmations, validations, tâches, actions approuvées), JSON non indenté, et dit ce qui n'est pas inclus", async () => {
    const a = await account("Rubriques"), b = await account("Voisine");
    const propertyId = await makeProperty(a.tenantId, "Villa Rubriques"), otherProp = await makeProperty(b.tenantId, "Villa Voisine");
    await db.insert(schema.guestRefunds).values({ id: newId("grf"), tenantId: a.tenantId, propertyId, externalId: "x1", channel: "AIRBNB", reference: "HM1", amountCents: 1200, basisCents: 10000, basisFeesCents: 300, confirmedBy: a.userId, confirmedByName: "Prénom Rubriques" });
    await db.insert(schema.guestRefunds).values({ id: newId("grf"), tenantId: b.tenantId, propertyId: otherProp, externalId: "x2", channel: "AIRBNB", reference: "HM2", amountCents: 999, basisCents: 1, basisFeesCents: 1, confirmedBy: b.userId, confirmedByName: "Voisine Secrète" });
    await db.insert(schema.statementImports).values({ id: newId("stm"), tenantId: a.tenantId, propertyId, channel: "AIRBNB", lines: [{ reference: "HM1", adjustments: [{ label: "texte libre du relevé", cents: 1 }] } as any], ignored: {}, importedBy: a.userId, importedByName: "Prénom Rubriques" });
    await db.insert(schema.backgroundJobs).values({ id: newId("job"), tenantId: a.tenantId, propertyId, userId: a.userId, type: "STATEMENT_IMPORT", label: "Import de relevé", status: "SUCCEEDED", input: { text: "CONTENU BRUT DU FICHIER" } });
    const files = unzip((await buildAccountExport({ id: a.userId, tenantId: a.tenantId })).bytes);
    const raw = files.find((f) => f.name === "donnees.json")!.data.toString("utf8");
    expect(raw).not.toContain("\n  "); // non indenté
    const d = JSON.parse(raw);
    expect(d.remboursements_voyageurs.lignes).toHaveLength(1);
    expect(d.remboursements_voyageurs.lignes[0]).toMatchObject({ "confirmé par": "Prénom Rubriques" });
    expect(d.releves_importes.lignes[0]).toMatchObject({ lignes: 1, "importé par": "Prénom Rubriques" });
    expect(d.taches_arriere_plan.lignes).toHaveLength(1);
    const all = files.map((f) => f.data.toString("utf8")).join("\n");
    for (const x of ["texte libre du relevé", "CONTENU BRUT DU FICHIER", "Voisine Secrète"]) expect(all, x).not.toContain(x);
    const readme = files.find((f) => f.name === "LISEZ-MOI.txt")!.data.toString("utf8");
    expect(readme).toContain("collecte volontairement aucune identité de voyageur");
    expect(readme).toContain("ne contient PAS");
    expect(readme).toContain("journaux techniques du serveur");
  });

  it("plafonds en octets : une rubrique trop lourde est tronquée et signalée, une archive trop lourde est refusée clairement", async () => {
    const a = await account("Plafonds");
    for (let i = 0; i < 6; i++) await db.insert(schema.chatMessages).values({ id: newId("msg"), tenantId: a.tenantId, agentId: "direction", role: "user", content: `message ${i} ` + "x".repeat(2_000) });
    const ex = await buildAccountExport({ id: a.userId, tenantId: a.tenantId }, new Date(), { sectionBytes: 5_000 });
    const sec = ex.manifest.sections.find((s) => s.key === "conversations_agents")!;
    expect(sec.truncated).toBe(true);
    expect(sec.rows).toBeGreaterThan(0);
    expect(sec.rows).toBeLessThan(6);
    expect(unzip(ex.bytes).find((f) => f.name === "LISEZ-MOI.txt")!.data.toString("utf8")).toContain("Rubriques tronquées");
    const refused = buildAccountExport({ id: a.userId, tenantId: a.tenantId }, new Date(), { archiveBytes: 1_000 });
    await expect(refused).rejects.toBeInstanceOf(ExportTooLargeError);
    await expect(buildAccountExport({ id: a.userId, tenantId: a.tenantId }, new Date(), { rawBytes: 1_000 })).rejects.toThrow(/trop volumineux/);
  });
});
