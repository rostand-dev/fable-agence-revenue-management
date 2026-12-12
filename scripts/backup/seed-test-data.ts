// Jeu de données réaliste pour le test de restauration (US-121) : migrations, deux propriétaires, logements, annonces, réservations,
// dossiers de décision et journal d'audit (réutilise le seed de démonstration). Usage : DATABASE_URL=… npx tsx scripts/backup/seed-test-data.ts
import { eq } from "drizzle-orm";
import { db, ensureMigrated, newId, schema } from "../../src/db";
import { hashPassword } from "../../src/lib/auth";
import { seedDemo } from "../../src/lib/services/seed";

async function main() {
  await ensureMigrated();
  // Deux espaces : la vérification RLS doit voir que le rôle restreint ne lit que le sien.
  for (const label of ["a", "b"]) {
    const tenantId = newId("tn"), userId = newId("usr");
    await db.insert(schema.tenants).values({ id: tenantId, name: `Espace sauvegarde ${label}` });
    await db.insert(schema.users).values({ id: userId, tenantId, email: `sauvegarde-${label}-${userId}@example.test`, name: `Propriétaire ${label}`, passwordHash: await hashPassword("mot-de-passe-factice-ci") });
    await seedDemo(tenantId);
    for (const p of await db.select().from(schema.properties).where(eq(schema.properties.tenantId, tenantId))) {
      await db.insert(schema.listings).values({ id: newId("lst"), tenantId, propertyId: p.id, channel: "AIRBNB", externalId: `abnb-${p.id}`, title: `Annonce ${p.name}` });
    }
    await db.insert(schema.auditEvents).values({ id: newId("aud"), tenantId, actor: userId, type: "backup.test", entity: "Tenant", entityId: tenantId, summary: "Événement ajouté pour le test de restauration.", payload: { origine: "seed-test-data" } });
  }
  const [{ n }] = (await db.execute(`select count(*)::int as n from reservations`)).rows as { n: number }[];
  console.log(`Jeu de données prêt : ${n} réservations.`);
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
