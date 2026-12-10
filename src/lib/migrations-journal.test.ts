import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Le journal de Drizzle (drizzle/meta/_journal.json) décide de l'ordre et de l'application des migrations : drizzle ne rejoue que les migrations dont le `when`
 * est SUPÉRIEUR à celui de la dernière migration appliquée. Après une fusion, deux branches peuvent produire un `when` plus ancien que celui d'une migration déjà
 * en production : elle serait alors silencieusement ignorée. Ce test l'interdit (idx sans trou, `when` strictement croissants, une migration et un instantané par entrée,
 * chaîne des instantanés cohérente).
 */
const dir = path.join(process.cwd(), "drizzle");
type Entry = { idx: number; when: number; tag: string };
const journal: { entries: Entry[] } = JSON.parse(fs.readFileSync(path.join(dir, "meta", "_journal.json"), "utf8"));
const snapshot = (idx: number) => JSON.parse(fs.readFileSync(path.join(dir, "meta", `${String(idx).padStart(4, "0")}_snapshot.json`), "utf8")) as { id: string; prevId: string };

describe("journal des migrations Drizzle", () => {
  it("les idx se suivent sans trou, de 0 à n − 1", () => {
    expect(journal.entries.map((e) => e.idx)).toEqual(journal.entries.map((_, i) => i));
  });

  it("les `when` sont strictement croissants (sinon une migration serait ignorée sur une base déjà migrée)", () => {
    const bad = journal.entries.flatMap((e, i) => (i > 0 && e.when <= journal.entries[i - 1].when ? [`${e.tag} (${e.when}) ≤ ${journal.entries[i - 1].tag} (${journal.entries[i - 1].when})`] : []));
    expect(bad).toEqual([]);
  });

  it("chaque entrée a son fichier SQL (préfixé par son idx) et son instantané ; aucun fichier SQL n'est hors journal", () => {
    for (const e of journal.entries) {
      expect(e.tag.startsWith(String(e.idx).padStart(4, "0") + "_"), e.tag).toBe(true);
      expect(fs.existsSync(path.join(dir, `${e.tag}.sql`)), `${e.tag}.sql`).toBe(true);
      expect(fs.existsSync(path.join(dir, "meta", `${String(e.idx).padStart(4, "0")}_snapshot.json`)), `instantané ${e.idx}`).toBe(true);
    }
    const tags = new Set(journal.entries.map((e) => e.tag));
    expect(fs.readdirSync(dir).filter((f) => f.endsWith(".sql") && !tags.has(f.slice(0, -4)))).toEqual([]);
  });

  it("la chaîne des instantanés est continue : prevId de chaque instantané = id du précédent", () => {
    const bad: string[] = [];
    for (const e of journal.entries.slice(1)) {
      const prev = snapshot(e.idx - 1), cur = snapshot(e.idx);
      if (cur.prevId !== prev.id) bad.push(`${e.tag} : prevId ${cur.prevId} ≠ id précédent ${prev.id}`);
    }
    expect(bad).toEqual([]);
  });
});
