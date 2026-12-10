import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db, newId, schema } from "@/db";
import { hashPassword } from "@/lib/auth";
import { unzip } from "@/lib/privacy/zip";
import { makeProperty, makeTenant } from "@/test/db";
import { buildAccountExport } from "./account-data";

async function account(label: string) {
  const t = await makeTenant(label);
  const email = `${label.toLowerCase()}-${t.userId}@exemple.test`, name = `Prénom ${label}`;
  await db.update(schema.users).set({ email, name, passwordHash: hashPassword("mot-de-passe-solide-1") }).where(eq(schema.users.id, t.userId));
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
});
