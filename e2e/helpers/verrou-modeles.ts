import type { test as playwrightTest } from "@playwright/test";
import pg from "pg";
import { hasDatabase } from "./roles";

/**
 * Verrou partagé des tests qui lisent ou écrivent l'état global des modèles de langage (catalogue, prix, qualifications) ou les clés fournisseurs du compte de démo.
 * Les trois formats d'écran et les fichiers de test tournent en parallèle sur la même base : un test qui qualifie un modèle ou saisit une clé ferait échouer les autres.
 * Même identifiant que celui des tests qui prennent le verrou eux-mêmes (agents-modeles-testes, chat-agent-fournisseurs).
 */
export const LOCK_MODELES = 7420017;

/** Fait prendre le verrou à chaque test du fichier (avant le test) et le relâche à la fin. Sans base locale (Preview) : sans effet. */
export function serialiserEtatModeles(test: typeof playwrightTest) {
  let db: pg.Client | null = null;
  test.beforeEach(async () => {
    if (!hasDatabase() || process.env.E2E_BASE_URL?.trim()) return;
    db = new pg.Client({ connectionString: process.env.DATABASE_URL }); await db.connect();
    await db.query("select pg_advisory_lock($1)", [LOCK_MODELES]);
  });
  test.afterEach(async () => {
    if (!db) return;
    await db.query("select pg_advisory_unlock($1)", [LOCK_MODELES]).catch(() => undefined);
    await db.end().catch(() => undefined); db = null;
  });
}
