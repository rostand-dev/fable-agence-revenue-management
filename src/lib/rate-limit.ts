import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { db, newId, schema } from "@/db";

const HOUR = 60 * 60_000;

/**
 * Limitation de débit en base : enregistre la tentative et dit si elle est autorisée.
 * Toute tentative compte, même refusée, pour qu'un acharnement ne se « débloque » pas de lui-même.
 */
export async function allowAttempt(kind: string, keyHash: string, limit: number, windowMs = HOUR): Promise<boolean> {
  const since = new Date(Date.now() - windowMs);
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.authAttempts)
    .where(and(eq(schema.authAttempts.kind, kind), eq(schema.authAttempts.keyHash, keyHash), gte(schema.authAttempts.createdAt, since)));
  await db.insert(schema.authAttempts).values({ id: newId("att"), kind, keyHash });
  return (row?.n ?? 0) < limit;
}

/** Nombre de tentatives enregistrées pour cette clé dans la fenêtre, sans en ajouter une. */
export async function countAttempts(kind: string, keyHash: string, windowMs = HOUR): Promise<number> {
  const since = new Date(Date.now() - windowMs);
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.authAttempts)
    .where(and(eq(schema.authAttempts.kind, kind), eq(schema.authAttempts.keyHash, keyHash), gte(schema.authAttempts.createdAt, since)));
  return row?.n ?? 0;
}
/** Enregistre une tentative (échec) sans rien décider. */
export async function recordAttempt(kind: string, keyHash: string): Promise<string> {
  const id = newId("att");
  await db.insert(schema.authAttempts).values({ id, kind, keyHash });
  return id;
}
/** Retire des tentatives : un succès efface la réservation faite avant le calcul, et les échecs précédents de cette clé. */
export async function forgetAttempts(ids: string[], clear: { kind: string; keyHash: string }[] = []): Promise<void> {
  if (ids.length) await db.delete(schema.authAttempts).where(inArray(schema.authAttempts.id, ids));
  for (const c of clear) await db.delete(schema.authAttempts).where(and(eq(schema.authAttempts.kind, c.kind), eq(schema.authAttempts.keyHash, c.keyHash)));
}

/** Ménage : les tentatives de plus de 24 h ne servent plus. */
export async function purgeOldAttempts(): Promise<void> {
  await db.delete(schema.authAttempts).where(lt(schema.authAttempts.createdAt, new Date(Date.now() - 24 * HOUR)));
}
