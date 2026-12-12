import { randomBytes, scryptSync } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { generateToken } from "../src/lib/password-reset";
import { expectNoHorizontalOverflow } from "./helpers/layout";
import { codeCourant, creerEspace, PASSWORD, saisirIdentifiants, type Espace } from "./helpers/mfa";
import { baseLocalhost } from "./helpers/passkeys";
import { hasDatabase } from "./helpers/roles";
import { sql } from "./helpers/tenant";
import { versionComplete } from "./helpers/view";

/**
 * Membres de l'espace (US-010, PR 4) : inviter, renvoyer, révoquer, accepter (mot de passe ou Google contre le faux fournisseur OIDC), changer un rôle, retirer, restrictions de
 * l'administrateur, adresse déjà inscrite, lien expiré, et double authentification OBLIGATOIRE (troisième instance de l'application, MFA_REQUIRED_ROLES=REVENUE_MANAGER,AUDITOR).
 * Le jeton d'invitation n'existe que dans l'e-mail : les tests d'acceptation créent la ligne avec un jeton connu (seul son hash est stocké, comme l'application).
 * Aux trois largeurs (bureau, 390, 360), sans débordement horizontal ni erreur console. E2E_CAPTURES_DIR écrit aussi une copie des captures.
 */
const capture = async (page: Page, nom: string) => {
  const info = test.info(), file = `${nom}.png`;
  await page.screenshot({ path: info.outputPath(file), animations: "disabled", fullPage: true });
  const dir = process.env.E2E_CAPTURES_DIR;
  if (dir) { mkdirSync(dir, { recursive: true }); await page.screenshot({ path: path.join(dir, `${info.project.name}-${file}`), animations: "disabled", fullPage: true }); }
};
function surveiller(page: Page) {
  const erreurs: string[] = [];
  page.on("console", (m) => { if (m.type() === "error" && !m.location().url.endsWith("/favicon.ico")) erreurs.push(m.text()); });
  page.on("pageerror", (e) => erreurs.push(String(e)));
  return erreurs;
}
const tag = () => `${test.info().project.name}-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
const hash = (pw: string) => { const salt = randomBytes(16); return `scrypt$${salt.toString("hex")}$${scryptSync(pw, salt, 64).toString("hex")}`; };
const evenements = async (tenant: string) => (await sql("select type from audit_events where tenant_id = $1", [tenant])).rows.map((r) => r.type as string);
const user = async (email: string) => (await sql("select id, tenant_id, role, password_hash, name from users where email = $1", [email])).rows[0] as { id: string; tenant_id: string; role: string; password_hash: string | null; name: string } | undefined;

/** Membre ajouté à l'espace (mot de passe commun des tests MFA). */
async function ajouterMembre(espace: Espace, role: string, name: string) {
  const t = tag(), id = `usr_e2e_mb_${t}`.slice(0, 60), email = `e2e-mb-${t}@example.test`;
  await sql("insert into users (id, tenant_id, email, name, password_hash, role) values ($1, $2, $3, $4, $5, $6)", [id, espace.tenant, email, name, hash(PASSWORD), role]);
  return { id, email, name };
}
/** Invitation avec un jeton connu du test : l'application ne conserve que le hash SHA-256. */
async function inviter(espace: Espace, o: { email: string; role: string; expire?: boolean }) {
  const { token, hash: tokenHash } = generateToken();
  await sql("insert into tenant_invitations (id, tenant_id, email, role, invited_by, token_hash, expires_at) values ($1, $2, $3, $4, $5, $6, $7)",
    [`inv_e2e_${randomBytes(6).toString("hex")}`, espace.tenant, o.email, o.role, espace.userId, tokenHash, new Date(Date.now() + (o.expire ? -60_000 : 3 * 86_400_000))]);
  return token;
}
const nouvelleAdresse = () => `e2e-inv-${tag()}@example.test`;

test.describe("Équipe & accès", () => {
  test.skip(!hasDatabase(), "DATABASE_URL absent : espaces de test non créables sur cet environnement");
  test.use({ storageState: { cookies: [], origins: [] } });
  const espaces: Espace[] = [];
  test.afterEach(async () => { for (const e of espaces.splice(0)) await e.drop(); });
  const nouvelEspace = async (): Promise<Espace> => { const e = await creerEspace(test.info(), { mfa: false }); espaces.push(e); return e; };
  const connecter = async (page: Page, email: string) => { await saisirIdentifiants(page, email); await page.waitForURL((u) => !u.pathname.startsWith("/connexion")); };

  test("le propriétaire invite, renvoie et révoque ; aucune adresse au journal ; le jeton n'est jamais en clair", async ({ page }) => {
    const erreurs = surveiller(page);
    const espace = await nouvelEspace();
    await connecter(page, espace.email);
    await page.goto("/parametres/equipe");
    await expect(page.getByRole("heading", { name: "Équipe & accès", level: 1 })).toBeVisible();
    const moi = page.getByTestId("membre");
    await expect(moi).toHaveCount(1);
    await expect(moi).toContainText("(vous)");
    await expect(moi.getByTestId("membre-role")).toHaveText("Propriétaire du compte");
    await expect(moi.getByTestId("membre-mfa")).toContainText("MFA non activée");
    // le dernier propriétaire n'a ni retrait ni changement de rôle
    await expect(moi).toContainText("Dernier propriétaire du compte");
    await expect(moi.getByText("Retirer de l'espace")).toHaveCount(0);
    await expect(page.getByTestId("aucune-invitation")).toBeVisible();
    await expectNoHorizontalOverflow(page, "équipe : un membre");
    await capture(page, "equipe-liste");

    const adresse = nouvelleAdresse();
    await page.getByLabel("Adresse e-mail").fill(adresse);
    await page.getByLabel("Rôle", { exact: true }).selectOption({ label: "Analyste" });
    await page.getByRole("button", { name: "Envoyer l'invitation" }).click();
    const attente = page.getByTestId("invitation-attente").filter({ hasText: adresse });
    await expect(attente).toBeVisible();
    await expect(attente).toContainText("Analyste");
    await expect(attente).toContainText("Valable jusqu'au");
    const [inv] = (await sql("select * from tenant_invitations where tenant_id = $1", [espace.tenant])).rows;
    expect(inv).toMatchObject({ email: adresse, role: "ANALYST", invited_by: espace.userId, accepted_at: null, revoked_at: null });
    expect(inv.token_hash).toMatch(/^[0-9a-f]{64}$/);
    const events = (await sql("select * from audit_events where tenant_id = $1 and type = 'member.invited'", [espace.tenant])).rows;
    expect(events).toHaveLength(1);
    expect(JSON.stringify(events[0])).not.toContain(adresse);
    expect(events[0].entity_id).toBe(inv.id);
    await expectNoHorizontalOverflow(page, "équipe : invitation en attente");
    await capture(page, "equipe-invitation-en-attente");

    // une seconde invitation à la même adresse est refusée (une seule en attente)
    await page.getByLabel("Adresse e-mail").fill(adresse.toUpperCase());
    await page.getByRole("button", { name: "Envoyer l'invitation" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "déjà en attente" })).toBeVisible();

    // renvoyer : nouveau jeton, l'ancien lien meurt
    await attente.getByRole("button", { name: "Renvoyer" }).click();
    await expect.poll(async () => (await sql("select token_hash from tenant_invitations where id = $1", [inv.id])).rows[0].token_hash).not.toBe(inv.token_hash);
    // révoquer
    await attente.getByRole("button", { name: "Révoquer" }).click();
    await expect(page.getByTestId("invitation-attente")).toHaveCount(0);
    expect((await sql("select revoked_at from tenant_invitations where id = $1", [inv.id])).rows[0].revoked_at).not.toBeNull();
    expect(await evenements(espace.tenant)).toEqual(expect.arrayContaining(["member.invited", "member.invitation_revoked"]));
    expect(erreurs).toEqual([]);
  });

  test("changer le rôle d'un membre, puis le retirer : sessions supprimées, journal conservé", async ({ page }) => {
    const erreurs = surveiller(page);
    const espace = await nouvelEspace();
    const marc = await ajouterMembre(espace, "ANALYST", "Marc Membre");
    await sql("insert into sessions (id, user_id, expires_at) values ($1, $2, now() + interval '1 hour')", [`ses_e2e_${tag()}`, marc.id]);
    await sql("insert into audit_events (id, tenant_id, actor, type, entity, entity_id, summary) values ($1, $2, $3, 'account.login', 'User', $4, 'Marc se connecte.')", [`evt_e2e_${randomBytes(6).toString("hex")}`, espace.tenant, `user:${marc.id}`, marc.id]);
    await connecter(page, espace.email);
    await page.goto("/parametres/equipe");
    const ligne = page.getByTestId("membre").filter({ hasText: marc.email });
    await expect(ligne).toBeVisible();
    await expect(ligne.getByTestId("membre-role")).toHaveText("Analyste");
    await ligne.getByLabel("Rôle de Marc Membre").selectOption({ label: "Auditeur" });
    await ligne.getByRole("button", { name: "Changer le rôle" }).click();
    await expect.poll(async () => (await user(marc.email))?.role).toBe("AUDITOR");
    await expect(ligne.getByTestId("membre-role")).toHaveText("Auditeur");
    expect(await evenements(espace.tenant)).toContain("member.role_changed");
    await expectNoHorizontalOverflow(page, "équipe : rôle changé");
    await capture(page, "equipe-role-change");

    await ligne.getByText("Retirer de l'espace").click();
    await expect(ligne.getByRole("button", { name: "Retirer Marc Membre définitivement" })).toBeVisible();
    await expectNoHorizontalOverflow(page, "équipe : confirmation de retrait");
    await capture(page, "equipe-retrait-confirmation");
    await ligne.getByRole("button", { name: "Retirer Marc Membre définitivement" }).click();
    await expect(page.getByTestId("membre")).toHaveCount(1);
    expect(await user(marc.email)).toBeUndefined();
    expect((await sql("select count(*)::int as n from sessions where user_id = $1", [marc.id])).rows[0].n).toBe(0);
    const journal = await sql("select type, actor from audit_events where tenant_id = $1", [espace.tenant]);
    expect(journal.rows.map((r) => r.type)).toContain("member.removed");
    expect(journal.rows.some((r) => r.actor === `user:${marc.id}` && r.type === "account.login")).toBe(true);
    expect(erreurs).toEqual([]);
  });

  test("un administrateur ne touche ni au propriétaire ni aux rôles de direction", async ({ page }) => {
    const erreurs = surveiller(page);
    const espace = await nouvelEspace();
    const admin = await ajouterMembre(espace, "TENANT_ADMIN", "Alice Admin");
    const analyste = await ajouterMembre(espace, "ANALYST", "Anna Analyste");
    await connecter(page, admin.email);
    await page.goto("/parametres/equipe");
    const proprio = page.getByTestId("membre").filter({ hasText: espace.email });
    await expect(proprio).toBeVisible();
    await expect(proprio.getByRole("combobox")).toHaveCount(0);
    await expect(proprio.getByText("Retirer de l'espace")).toHaveCount(0);
    const autre = page.getByTestId("membre").filter({ hasText: analyste.email });
    await expect(autre.getByLabel("Rôle de Anna Analyste")).toBeVisible();
    const options = await page.getByLabel("Rôle", { exact: true }).locator("option").allInnerTexts();
    expect(options).toEqual(expect.arrayContaining(["Revenue manager", "Analyste", "Auditeur"]));
    expect(options).not.toContain("Propriétaire du compte");
    expect(options).not.toContain("Administrateur");
    expect(await autre.getByLabel("Rôle de Anna Analyste").locator("option").allInnerTexts()).not.toContain("Propriétaire du compte");
    await expectNoHorizontalOverflow(page, "équipe vue par un administrateur");
    await capture(page, "equipe-administrateur");
    expect(erreurs).toEqual([]);
  });

  test("un rôle sans le droit n'a pas la page", async ({ page }) => {
    const espace = await nouvelEspace();
    const lecteur = await ajouterMembre(espace, "ANALYST", "Lou Lecteur");
    await connecter(page, lecteur.email);
    await page.goto("/parametres/equipe");
    await expect(page.getByTestId("reserve")).toContainText("ne permet pas de gérer l'équipe");
    await expect(page.getByRole("button", { name: "Envoyer l'invitation" })).toHaveCount(0);
    await expectNoHorizontalOverflow(page, "équipe : accès refusé");
    // les pages compte d'un membre ne proposent ni l'export ni la suppression du compte d'espace, mais gardent la sécurité personnelle
    await versionComplete(page.context()); // le compte est un écran réservé à l'ordinateur en mode poche
    await page.goto("/parametres/compte");
    await expect(page.getByTestId("donnees-reservees")).toBeVisible();
    await expect(page.getByTestId("export-donnees")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Supprimer mon compte" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Activer la double authentification" })).toBeVisible();
    await expectNoHorizontalOverflow(page, "compte d'un membre");
  });

  test("accepter par mot de passe : compte créé avec l'adresse et le rôle de l'invitation, lien à usage unique", async ({ page, browser }) => {
    const erreurs = surveiller(page);
    const espace = await nouvelEspace();
    const adresse = nouvelleAdresse();
    const jeton = await inviter(espace, { email: adresse, role: "REVENUE_MANAGER" });
    await page.goto(`/invitation/${jeton}`);
    await expect(page.getByLabel("Adresse e-mail")).toHaveValue(adresse);
    await expect(page.getByTestId("invitation-resume")).toContainText("Revenue manager");
    await expect(page.getByLabel("Adresse e-mail")).toHaveAttribute("readonly", "");
    await expect(page.getByTestId("invitation-mfa")).toHaveCount(0);
    await expectNoHorizontalOverflow(page, "invitation");
    await capture(page, "invitation-formulaire");
    // mot de passe trop court : refusé, rien n'est créé
    await page.getByLabel("Votre nom").fill("Nina Nouvelle");
    await page.getByLabel("Mot de passe").fill("court");
    await page.getByRole("button", { name: "Créer mon compte et rejoindre" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "au moins 10 caractères" })).toBeVisible();
    expect(await user(adresse)).toBeUndefined();
    await page.getByLabel("Mot de passe").fill("Une-phrase-secrete-bien-longue-7");
    await page.getByRole("button", { name: "Créer mon compte et rejoindre" }).click();
    await page.waitForURL((u) => !u.pathname.startsWith("/invitation"));
    const u = (await user(adresse))!;
    expect(u).toMatchObject({ tenant_id: espace.tenant, role: "REVENUE_MANAGER", name: "Nina Nouvelle" });
    expect(u.password_hash).toMatch(/^scrypt\$/);
    await expect(page.locator("body")).toContainText("Nina Nouvelle");
    expect(await evenements(espace.tenant)).toContain("member.joined");
    expect((await sql("select count(*)::int as n from tenants where id <> $1 and name = 'Nina Nouvelle'", [espace.tenant])).rows[0].n).toBe(0);
    await expectNoHorizontalOverflow(page, "accueil du nouveau membre");
    // le lien ne sert qu'une fois, même depuis un autre navigateur
    const autre = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    try {
      const p = await autre.newPage();
      await p.goto(new URL(`/invitation/${jeton}`, page.url()).toString());
      await expect(p.getByTestId("invitation-invalide")).toBeVisible();
      await expectNoHorizontalOverflow(p, "invitation déjà utilisée");
      await p.screenshot({ path: test.info().outputPath("invitation-utilisee.png"), fullPage: true });
    } finally { await autre.close(); }
    expect(erreurs).toEqual([]);
  });

  test("adresse déjà inscrite : l'invitant ne le sait pas, la personne invitée est invitée à se connecter", async ({ page }) => {
    const erreurs = surveiller(page);
    const espace = await nouvelEspace(), ailleurs = await nouvelEspace();
    await connecter(page, espace.email);
    await page.goto("/parametres/equipe");
    // même réponse pour une adresse inscrite ailleurs et pour une adresse libre
    for (const adresse of [ailleurs.email, nouvelleAdresse()]) {
      await page.getByLabel("Adresse e-mail").fill(adresse);
      await page.getByRole("button", { name: "Envoyer l'invitation" }).click();
      await expect(page.getByTestId("invitation-attente").filter({ hasText: adresse })).toBeVisible();
      await expect(page.getByRole("alert").filter({ hasText: /compte|existe|déjà/i })).toHaveCount(0);
    }
    // la personne déjà inscrite ouvre son lien (jeton connu du test : on remplace le hash de l'invitation envoyée)
    const { token: lien, hash: h } = generateToken();
    await sql("update tenant_invitations set token_hash = $1 where tenant_id = $2 and email = $3", [h, espace.tenant, ailleurs.email]);
    await page.context().clearCookies();
    await page.goto(`/invitation/${lien}`);
    await expect(page.getByTestId("invitation-compte-existant")).toContainText("Connectez-vous");
    await expect(page.getByLabel("Mot de passe")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Se connecter" })).toBeVisible();
    await expectNoHorizontalOverflow(page, "invitation : compte existant");
    await capture(page, "invitation-compte-existant");
    expect(erreurs).toEqual([]);
  });

  test("lien expiré ou inconnu : invitation non valable", async ({ page }) => {
    const espace = await nouvelEspace();
    const jeton = await inviter(espace, { email: nouvelleAdresse(), role: "ANALYST", expire: true });
    await page.goto(`/invitation/${jeton}`);
    await expect(page.getByTestId("invitation-invalide")).toContainText("n'est plus valable");
    await expectNoHorizontalOverflow(page, "invitation expirée");
    await capture(page, "invitation-invalide");
    await page.goto("/invitation/jeton-inconnu");
    await expect(page.getByTestId("invitation-invalide")).toBeVisible();
  });
});

const LOCAL = baseLocalhost();
const FAKE = process.env.E2E_OIDC_FAKE_URL;
async function chezGoogle(page: Page, who: { email: string; name?: string }) {
  await page.waitForURL((u) => u.origin === FAKE && u.pathname === "/authorize");
  await page.getByLabel("Adresse e-mail Google").fill(who.email);
  if (who.name) await page.getByLabel("Nom").fill(who.name);
  await page.getByRole("button", { name: "Autoriser" }).click();
}

test.describe("Invitation : continuer avec Google", () => {
  test.skip(!hasDatabase() || !FAKE || !!process.env.E2E_BASE_URL, "faux fournisseur OIDC (OIDC_GOOGLE_ISSUER local) ou DATABASE_URL absent");
  test.use({ baseURL: LOCAL, storageState: { cookies: [], origins: [] } });
  const espaces: Espace[] = [];
  test.afterEach(async () => { for (const e of espaces.splice(0)) await e.drop(); });

  test("l'adresse Google vérifiée doit être celle de l'invitation ; le compte est créé sans mot de passe", async ({ page }) => {
    const erreurs = surveiller(page);
    const espace = await creerEspace(test.info(), { mfa: false }); espaces.push(espace);
    const adresse = nouvelleAdresse();
    const jeton = await inviter(espace, { email: adresse, role: "OTA_OPERATOR" });
    await page.goto(`/invitation/${jeton}`);
    await expect(page.getByTestId("google-invitation")).toBeVisible();
    await capture(page, "invitation-google");
    // une autre adresse Google : refus, rien n'est créé ni lié, l'invitation reste utilisable
    await page.getByRole("link", { name: "Continuer avec Google" }).click();
    await chezGoogle(page, { email: `autre-${tag()}@example.test`, name: "Intruse" });
    await page.waitForURL(/\/invitation\/.+\?google=autre-adresse/);
    await expect(page.getByTestId("google-message")).toContainText("n'a pas l'adresse e-mail de l'invitation");
    await expectNoHorizontalOverflow(page, "invitation : autre adresse Google");
    await capture(page, "invitation-google-autre-adresse");
    expect(await user(adresse)).toBeUndefined();
    expect((await sql("select accepted_at from tenant_invitations where tenant_id = $1", [espace.tenant])).rows[0].accepted_at).toBeNull();
    // la bonne adresse
    await page.getByRole("link", { name: "Continuer avec Google" }).click();
    await chezGoogle(page, { email: adresse, name: "Gaëlle Invitée" });
    await page.waitForURL((u) => u.origin === LOCAL && !u.pathname.startsWith("/invitation") && !u.pathname.startsWith("/api/"));
    const u = (await user(adresse))!;
    expect(u).toMatchObject({ tenant_id: espace.tenant, role: "OTA_OPERATOR", name: "Gaëlle Invitée", password_hash: null });
    expect((await sql("select provider, email from user_identities where user_id = $1", [u.id])).rows[0]).toMatchObject({ provider: "google", email: adresse });
    expect(await evenements(espace.tenant)).toContain("member.joined");
    await expect(page.locator("body")).toContainText("Gaëlle Invitée");
    await expectNoHorizontalOverflow(page, "accueil après invitation Google");
    expect(erreurs).toEqual([]);
  });
});

const MFA = process.env.E2E_MFA_URL?.trim() || "";
test.describe("Double authentification obligatoire par rôle", () => {
  test.skip(!hasDatabase() || !MFA || !!process.env.E2E_BASE_URL, "troisième instance (MFA_REQUIRED_ROLES) ou DATABASE_URL absent");
  test.use({ baseURL: MFA || undefined, storageState: { cookies: [], origins: [] } });
  const espaces: Espace[] = [];
  test.afterEach(async () => { for (const e of espaces.splice(0)) await e.drop(); });

  test("un rôle concerné sans second facteur ne peut rien faire d'autre que l'activer", async ({ page }) => {
    test.setTimeout(150_000);
    const erreurs = surveiller(page);
    const espace = await creerEspace(test.info(), { mfa: false }); espaces.push(espace);
    const rm = await ajouterMembre(espace, "REVENUE_MANAGER", "Rémi Revenue");
    await saisirIdentifiants(page, rm.email);
    await page.waitForURL(/\/securite-obligatoire/);
    await expect(page.getByRole("heading", { name: "Activez la double authentification pour continuer" })).toBeVisible();
    await expect(page.getByTestId("mfa-obligatoire")).toContainText("Revenue manager");
    await expect(page.getByRole("link", { name: "Continuer vers NuitSignal" })).toHaveCount(0);
    await expectNoHorizontalOverflow(page, "double authentification obligatoire");
    await capture(page, "mfa-obligatoire");
    // aucune autre page, aucune API
    for (const chemin of ["/", "/portefeuille", "/parametres/compte", "/parametres/equipe", "/logements"]) {
      await page.goto(chemin);
      await page.waitForURL(/\/securite-obligatoire/);
    }
    expect((await page.request.get("/api/jobs")).status()).toBe(401);
    expect((await page.request.get("/api/audit-events")).status()).toBe(401);
    // activation par application d'authentification
    await page.getByRole("button", { name: "Activer la double authentification" }).click();
    await expect(page.getByTestId("mfa-qr").locator("svg")).toBeVisible();
    const secret = (await page.getByTestId("mfa-secret").innerText()).replace(/\s/g, "");
    const suivi = { secret, dernier: 0 };
    await page.locator("#mfa-confirm-password").fill(PASSWORD);
    await page.getByLabel("Code à 6 chiffres").fill(codeCourant(suivi));
    await page.getByRole("button", { name: "Confirmer et activer" }).click();
    await expect(page.getByTestId("mfa-codes")).toBeVisible();
    await page.getByRole("button", { name: "J'ai conservé mes codes" }).click();
    await expect(page.getByTestId("mfa-obligatoire-ok")).toBeVisible();
    await expectNoHorizontalOverflow(page, "double authentification activée");
    await capture(page, "mfa-obligatoire-activee");
    await page.getByTestId("mfa-obligatoire-continuer").click();
    await page.waitForURL((u) => !u.pathname.startsWith("/securite-obligatoire"));
    await expect(page.locator("body")).toContainText("Rémi Revenue");
    await page.goto("/portefeuille");
    await expect(page).toHaveURL(/\/portefeuille/);
    expect(erreurs).toEqual([]);
  });

  test("un rôle non concerné entre normalement ; la page dédiée le renvoie à l'accueil", async ({ page }) => {
    const espace = await creerEspace(test.info(), { mfa: false }); espaces.push(espace);
    await saisirIdentifiants(page, espace.email);
    await page.waitForURL((u) => !u.pathname.startsWith("/connexion"));
    await page.goto("/portefeuille");
    await expect(page).toHaveURL(/\/portefeuille/);
    await page.goto("/securite-obligatoire");
    await page.waitForURL((u) => !u.pathname.startsWith("/securite-obligatoire"));
  });

  test("l'invitation d'un rôle concerné l'annonce avant l'acceptation", async ({ page }) => {
    const espace = await creerEspace(test.info(), { mfa: false }); espaces.push(espace);
    const jeton = await inviter(espace, { email: nouvelleAdresse(), role: "AUDITOR" });
    await page.goto(`/invitation/${jeton}`);
    await expect(page.getByTestId("invitation-mfa")).toContainText("Double authentification obligatoire");
    await expectNoHorizontalOverflow(page, "invitation avec MFA obligatoire");
    await capture(page, "invitation-mfa-obligatoire");
  });
});
