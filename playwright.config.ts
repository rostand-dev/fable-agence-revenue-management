import { defineConfig, devices } from "@playwright/test";
import { readdirSync } from "node:fs";
import path from "node:path";
import { httpCredentials } from "./e2e/helpers/env";
import { SANS_360 } from "./e2e/couverture";

/**
 * Tests de bout en bout (navigateur réel), bureau et mobile.
 * - E2E_BASE_URL : adresse à tester (ex. une Preview Coolify). Absente : l'application est lancée ici (`npm run start`, après `npm run build`).
 * - E2E_EMAIL / E2E_PASSWORD : compte de démo utilisé pour se connecter.
 * - E2E_HTTP_USER / E2E_HTTP_PASSWORD : identifiants HTTP Basic si l'environnement testé est protégé (Preview Coolify). Absents : aucune authentification HTTP.
 * - E2E_CHROME_PATH : chemin d'un Chrome déjà installé (poste local sans téléchargement de navigateur). Absent : Chromium de Playwright.
 * - PLAYWRIGHT_WORKERS : nombre de tests lancés en même temps (entier positif). Absent : la moitié des cœurs de la machine (2 sur un runner GitHub).
 * - ANTHROPIC_API_BASE : adresse du faux serveur de modèle (ex. http://127.0.0.1:4011). Si elle pointe vers cette machine, le faux serveur (scripts/fake-llm-server.ts)
 *   est lancé avant l'application, qui le lit comme elle lirait Anthropic (avec la clé factice DEMO_ACCOUNT_LLM_KEY, enregistrée comme clé du propriétaire du compte de démo). Absente : les agents restent en repli déterministe.
 *   Le même faux serveur sert OpenAI (OPENAI_API_BASE), Mistral (MISTRAL_API_BASE, sous /mistral) et Agnes AI (AGNES_API_BASE, sous /agnes).
 * - OIDC_GOOGLE_ISSUER : adresse du faux fournisseur OpenID Connect (ex. http://127.0.0.1:4020). Si elle pointe vers cette machine, le faux fournisseur (scripts/fake-oidc-server.ts) est lancé avant l'application
 *   (avec OIDC_GOOGLE_ENABLED=true, OIDC_GOOGLE_CLIENT_ID=fake-client-id et OIDC_GOOGLE_CLIENT_SECRET=fake-client-secret, que l'application lit comme elle lirait Google). Google n'étant proposé que depuis l'adresse déclarée
 *   (APP_URL, ou OIDC_GOOGLE_ORIGIN en CI), e2e/google.spec.ts ouvre http://localhost:3000 comme e2e/passkeys.spec.ts. Absente : e2e/google.spec.ts est ignoré.
 * - E2E_MFA_PORT : port de la TROISIÈME instance (défaut 3002 ; « 0 » : pas de troisième instance), lancée avec MFA_REQUIRED_ROLES=REVENUE_MANAGER,AUDITOR (US-010, double authentification obligatoire par rôle) et lue par e2e/membres.spec.ts.
 *   La politique est une variable d'environnement du serveur : une instance dédiée évite d'imposer la double authentification à tous les autres tests (qui créent des comptes à chaque rôle). Application lancée ici seulement (pas d'E2E_BASE_URL) ; sinon le test est ignoré.
 * - NS_BACKGROUND_DISABLED=1 est posée à la seconde instance (planificateur, surveillance, conservation, tâches de fond coupés : la base est partagée avec la première, qui seule fait ce travail).
 * - PRICELABS_API_BASE : adresse du faux serveur PriceLabs (ex. http://127.0.0.1:4010/v1). Si elle pointe vers cette machine, le faux serveur
 *   (scripts/fake-pricelabs-server.ts) est lancé avant l'application, qui le lit comme elle lirait PriceLabs. Absente : les tests PriceLabs sont ignorés.
 * - E2E_WRITE_OPEN_PORT : port de la SECONDE instance de l'application (défaut 3001), lancée avec PRICELABS_WRITE_ENABLED=true et lue par e2e/temoin-ecriture-ouvert.spec.ts (écriture témoin
 *   contre un faux serveur PriceLabs). La première instance garde le verrou fermé, comme en CI et en production par défaut : c'est elle qui sert tous les autres tests, dont l'affichage « Écriture désactivée ».
 *   Cette seconde instance a son PROPRE faux serveur PriceLabs (E2E_WRITE_OPEN_FAKE_PORT, défaut 4012) : les autres tests vérifient qu'aucune écriture n'a eu lieu sur le leur (`/__calls`), une écriture témoin
 *   faite en parallèle ne doit pas les fausser. Seconde instance seulement quand le faux serveur PriceLabs est local (PRICELABS_API_BASE) et que l'application est lancée ici (pas d'E2E_BASE_URL) ; sinon le fichier est ignoré.
 */
const external = process.env.E2E_BASE_URL?.trim();
const workerCount = () => { const n = Number(process.env.PLAYWRIGHT_WORKERS); return Number.isInteger(n) && n > 0 ? n : undefined; };
const baseURL = external || "http://127.0.0.1:3000";
const executablePath = process.env.E2E_CHROME_PATH?.trim() || undefined;
const launchOptions = executablePath ? { executablePath } : {};
const fakePriceLabs = (() => { try { const u = new URL(process.env.PRICELABS_API_BASE ?? ""); return u.hostname === "127.0.0.1" ? u : null; } catch { return null; } })();

const writeOpenPort = process.env.E2E_WRITE_OPEN_PORT?.trim() || "3001";
const writeOpenFakePort = process.env.E2E_WRITE_OPEN_FAKE_PORT?.trim() || "4012";
const writeOpenUrl = !external && fakePriceLabs ? `http://127.0.0.1:${writeOpenPort}` : null;
const writeOpenFakeOrigin = `http://127.0.0.1:${writeOpenFakePort}`;
// transmis aux processus de test (ils relisent cette configuration) : e2e/temoin-ecriture-ouvert.spec.ts s'y branche, ou s'ignore s'il est absent
if (writeOpenUrl) { process.env.E2E_WRITE_OPEN_URL = writeOpenUrl; process.env.E2E_WRITE_OPEN_FAKE_URL = writeOpenFakeOrigin; }

const mfaPort = process.env.E2E_MFA_PORT?.trim() || "3002";
// E2E_MFA_PORT=0 : pas de troisième instance (on ne lance que des tests qui n'en ont pas besoin) ; e2e/membres.spec.ts s'ignore alors
const mfaUrl = !external && mfaPort !== "0" ? `http://127.0.0.1:${mfaPort}` : null;
if (mfaUrl) process.env.E2E_MFA_URL = mfaUrl;

const fakeOidc = (() => { try { const u = new URL(process.env.OIDC_GOOGLE_ISSUER ?? ""); return u.hostname === "127.0.0.1" || u.hostname === "localhost" ? u : null; } catch { return null; } })();
// transmis aux processus de test : e2e/google.spec.ts s'y branche, ou s'ignore s'il est absent
if (fakeOidc && !external) process.env.E2E_OIDC_FAKE_URL = fakeOidc.origin;

const fakeLlm = (() => { try { const u = new URL(process.env.ANTHROPIC_API_BASE ?? ""); return u.hostname === "127.0.0.1" || u.hostname === "localhost" ? u : null; } catch { return null; } })();

// Les largeurs mobiles couvrent les petits téléphones (360 px) et les courants (390 px). Elles se présentent comme un téléphone Android :
// l'application y sert le mode poche (version allégée). Les tests d'un écran réservé à l'ordinateur choisissent la version complète (e2e/helpers/view.ts).
const PHONE_UA = devices["Pixel 7"].userAgent;
// Largeurs ciblées (e2e/couverture.ts). Un nom inconnu (fichier renommé, casse différente) ou en double arrête la configuration :
// un fichier ne doit jamais changer de largeurs sans qu'on le voie.
const specs = (noms: string[]) => {
  const fichiers = new Set(readdirSync(path.join(__dirname, "e2e")));
  const vus = new Set<string>();
  return noms.map((nom) => {
    if (vus.has(nom)) throw new Error(`e2e/couverture.ts : « ${nom} » apparaît deux fois`);
    vus.add(nom);
    if (!fichiers.has(`${nom}.spec.ts`)) throw new Error(`e2e/couverture.ts : e2e/${nom}.spec.ts n'existe pas`);
    return new RegExp(`[\\\\/]e2e[\\\\/]${nom.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.spec\\.ts$`);
  });
};
const chromium = (name: string, viewport: { width: number; height: number }, mobile: boolean, ignore: RegExp[] = []) => ({
  name,
  dependencies: ["setup"],
  testIgnore: [/auth\.setup\.ts/, ...ignore],
  use: {
    ...devices["Desktop Chrome"],
    ...(mobile ? { userAgent: PHONE_UA } : {}),
    viewport,
    isMobile: mobile,
    hasTouch: mobile,
    storageState: "e2e/.auth/state.json",
    launchOptions,
  },
});

export default defineConfig({
  testDir: "e2e",
  outputDir: "test-results",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  // PLAYWRIGHT_WORKERS : nombre de navigateurs lancés en parallèle sur la machine. Absent : réglage par défaut de Playwright (la moitié des cœurs).
  workers: workerCount(),
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : [["list"]],
  use: { baseURL, httpCredentials,
  // Service worker bloqué par défaut : ses requêtes échappent aux réglages d'un test (en-têtes ajoutés, identifiants HTTP de la Preview).
  // Les tests de l'application installable l'autorisent (e2e/pwa.spec.ts).
  serviceWorkers: "block",
  // Environnement distant : jamais de trace (elle contiendrait l'en-tête Authorization et le mot de passe saisi).
  trace: external ? "off" : "retain-on-failure", screenshot: "only-on-failure", locale: "fr-FR" },
  projects: [
    { name: "setup", testMatch: /auth\.setup\.ts/, use: { ...devices["Desktop Chrome"], launchOptions } },
    chromium("bureau", { width: 1280, height: 800 }, false),
    chromium("mobile-390", { width: 390, height: 844 }, true),
    chromium("mobile-360", { width: 360, height: 740 }, true, specs(SANS_360)),
  ],
  webServer: external
    ? undefined
    : [
      // le faux serveur PriceLabs démarre avant l'application (qui le lit via PRICELABS_API_BASE)
      ...(fakePriceLabs ? [{ command: "npx tsx scripts/fake-pricelabs-server.ts", url: `${fakePriceLabs.origin}/__health`, env: { FAKE_PRICELABS_PORT: fakePriceLabs.port || "4010" }, reuseExistingServer: !process.env.CI, timeout: 60_000 }] : []),
      ...(fakeOidc ? [{ command: "npx tsx scripts/fake-oidc-server.ts", url: `${fakeOidc.origin}/__health`, env: { FAKE_OIDC_PORT: fakeOidc.port || "4020" }, reuseExistingServer: !process.env.CI, timeout: 60_000 }] : []),
      ...(fakeLlm ? [{ command: "npx tsx scripts/fake-llm-server.ts", url: `${fakeLlm.origin}/__health`, env: { FAKE_LLM_PORT: fakeLlm.port || "4011" }, reuseExistingServer: !process.env.CI, timeout: 60_000 }] : []),
      { command: "npm run start", url: `${baseURL}/api/health`, reuseExistingServer: !process.env.CI, timeout: 120_000 },
      // seconde instance, démarrée après la première (les migrations ne se rejouent pas en même temps) : même base, verrou d'écriture OUVERT, et son propre faux serveur PriceLabs.
      // Elle ne sert qu'à l'écriture témoin ; le faux serveur ne parle à aucun vrai compte.
      ...(writeOpenUrl ? [
        { command: "npx tsx scripts/fake-pricelabs-server.ts", url: `${writeOpenFakeOrigin}/__health`, env: { FAKE_PRICELABS_PORT: writeOpenFakePort }, reuseExistingServer: !process.env.CI, timeout: 60_000 },
        { command: `npm run start -- -p ${writeOpenPort}`, url: `${writeOpenUrl}/api/health`, env: { PRICELABS_WRITE_ENABLED: "true", NS_BACKGROUND_DISABLED: "1", PRICELABS_API_BASE: `${writeOpenFakeOrigin}/v1` }, reuseExistingServer: !process.env.CI, timeout: 120_000 },
      ] : []),
      // troisième instance (même base) : double authentification OBLIGATOIRE pour deux rôles (US-010). Démarrée après la première, comme la précédente.
      ...(mfaUrl ? [
        { command: `npm run start -- -p ${mfaPort}`, url: `${mfaUrl}/api/health`, env: { MFA_REQUIRED_ROLES: "REVENUE_MANAGER,AUDITOR", NS_BACKGROUND_DISABLED: "1" }, reuseExistingServer: !process.env.CI, timeout: 120_000 },
      ] : []),
    ],
});
