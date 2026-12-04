import { afterAll } from "vitest";

/**
 * Tests purs sans isolation (vitest.config.mts) : plusieurs fichiers de test se suivent dans le même processus.
 * Chargé avant chaque fichier, ce filet lui rend en sortie les variables d'environnement qu'il avait en entrant,
 * même s'il les modifie directement (process.env.X = …, delete process.env.X) sans les restaurer.
 * Restauration sur place : remplacer l'objet process.env désynchroniserait vi.stubEnv / vi.unstubAllEnvs.
 */
const avant = { ...process.env };
afterAll(() => {
  for (const k of Object.keys(process.env)) if (!(k in avant)) delete process.env[k];
  Object.assign(process.env, avant);
});
