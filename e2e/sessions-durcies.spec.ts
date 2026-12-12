import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import { expectNoHorizontalOverflow } from "./helpers/layout";
import { creerEspace, saisirIdentifiants } from "./helpers/mfa";
import { hasDatabase } from "./helpers/roles";
import { sql } from "./helpers/tenant";
import { VERSION_COMPLETE } from "./helpers/view";

/**
 * Sessions durcies (audit sécurité SEC-012) : la base ne garde que le SHA-256 du jeton du cookie, et une session de plus de SESSION_ABSOLUTE_HOURS (24 h par défaut) est
 * refermée même si la personne est active. Un appareil « Rester connecté » rouvre une session sans mot de passe (elle ne pourra pas lancer de geste à effet réel : SEC-005,
 * testé en base dans mfa.db.test.ts). Ignoré sans base (il crée un espace propre) ou sur un environnement externe.
 */
const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");

test.describe("Sessions durcies", () => {
  test.skip(!hasDatabase() || !!process.env.E2E_BASE_URL, "DATABASE_URL absent ou environnement externe : le test écrit en base");
  test.use({ ...VERSION_COMPLETE, storageState: { cookies: [], origins: [] } });

  test("la base ne contient que le hachage du jeton ; passé 24 h, la session est refermée même active", async ({ page, context }, info) => {
    const espace = await creerEspace(info, { mfa: false });
    try {
      await saisirIdentifiants(page, espace.email);
      await expect(page).not.toHaveURL(/\/connexion/);
      const jeton = (await context.cookies()).find((c) => /ns_session$/.test(c.name))?.value ?? "";
      expect(jeton).toMatch(/^[0-9a-f]{64}$/);
      const lignes = (await sql("select id from sessions where user_id = $1", [espace.userId])).rows.map((r) => r.id as string);
      expect(lignes).toContain(sha256(jeton));
      expect(lignes).not.toContain(jeton);
      // la session active reste ouverte
      await page.goto("/parametres/compte");
      await expect(page.getByRole("heading", { name: "Données personnelles" })).toBeVisible();
      // trop ancienne : refermée à la requête suivante, retour à la connexion
      await sql("update sessions set created_at = now() - interval '25 hours' where user_id = $1", [espace.userId]);
      await page.goto("/parametres/compte");
      await page.waitForURL(/\/connexion/);
      await expect(page.getByRole("button", { name: "Se connecter", exact: true })).toBeVisible();
      await expectNoHorizontalOverflow(page, "connexion après durée absolue");
      expect((await sql("select count(*)::int as n from sessions where user_id = $1", [espace.userId])).rows[0].n).toBe(0);
    } finally { await espace.drop(); }
  });

  test("« Rester connecté » : l'appareil rouvre une session sans mot de passe vérifié", async ({ page, context }, info) => {
    const espace = await creerEspace(info, { mfa: false });
    try {
      await saisirIdentifiants(page, espace.email, true);
      await expect(page).not.toHaveURL(/\/connexion/);
      expect((await context.cookies()).some((c) => c.name === "ns_remember")).toBe(true);
      await sql("delete from sessions where user_id = $1", [espace.userId]); // expiration par inactivité
      await page.goto("/parametres/compte");
      await page.waitForURL((u) => !u.pathname.startsWith("/connexion"));
      await page.goto("/parametres/compte");
      await expect(page.getByRole("heading", { name: "Données personnelles" })).toBeVisible();
      expect((await sql("select password_verified_at from sessions where user_id = $1", [espace.userId])).rows[0].password_verified_at).toBeNull();
      await expectNoHorizontalOverflow(page, "session rétablie");
    } finally { await espace.drop(); }
  });
});
