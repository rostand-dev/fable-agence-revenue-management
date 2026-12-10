// Tests des scripts de sauvegarde sans base de données (US-121) : refus sans clé, validation des réglages, rotation, variables documentées.
// La chaîne complète sauvegarde -> restauration -> contrôles est exercée sur PostgreSQL par scripts/backup/test-chaine.sh (job CI « Sauvegarde et restauration »).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const dir = __dirname;
const root = path.join(dir, "..", "..");
const sh = (args: string[], env: Record<string, string> = {}) =>
  spawnSync("sh", args, { encoding: "utf8", env: { PATH: process.env.PATH ?? "", ...env } as unknown as NodeJS.ProcessEnv });

describe("backup.sh : refus avant toute connexion", () => {
  it("refuse de sauvegarder sans clé de chiffrement et ne crée rien", () => {
    const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ns-bk-")), "sauvegardes");
    const r = sh([path.join(dir, "backup.sh")], { BACKUP_DIR: out });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("BACKUP_ENCRYPTION_KEY est absente ou vide");
    expect(fs.existsSync(out)).toBe(false);
  });
  it("refuse une clé vide (valeur par défaut de Coolify hors déploiement)", () => {
    const r = sh([path.join(dir, "backup.sh")], { BACKUP_ENCRYPTION_KEY: "" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("aucune sauvegarde en clair");
  });
  it("refuse une clé trop courte, sans la recopier dans le message", () => {
    const r = sh([path.join(dir, "backup.sh")], { BACKUP_ENCRYPTION_KEY: "secret-trop-court" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("trop courte");
    expect(r.stdout + r.stderr).not.toContain("secret-trop-court");
  });
  it("refuse une rotation invalide", () => {
    const key = "k".repeat(40);
    expect(sh([path.join(dir, "backup.sh")], { BACKUP_ENCRYPTION_KEY: key, BACKUP_KEEP_DAILY: "abc" }).stderr).toContain("BACKUP_KEEP_DAILY doit être un entier");
    expect(sh([path.join(dir, "backup.sh")], { BACKUP_ENCRYPTION_KEY: key, BACKUP_KEEP_DAILY: "0" }).stderr).toContain("1 au moins");
  });
});

describe("restore.sh : refus avant toute connexion", () => {
  const key = "k".repeat(40);
  it("exige la base cible explicite", () => {
    const r = sh([path.join(dir, "restore.sh"), "/tmp/x.dump.enc"], { BACKUP_ENCRYPTION_KEY: key });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("--target-db est obligatoire");
  });
  it("refuse un nom de base dangereux", () => {
    const r = sh([path.join(dir, "restore.sh"), "--target-db", 'x"; drop database y; --', "/tmp/x.dump.enc"], { BACKUP_ENCRYPTION_KEY: key });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("Nom de base cible invalide");
  });
  it("refuse un fichier introuvable", () => {
    const r = sh([path.join(dir, "restore.sh"), "--target-db", "nuitsignal_restauration", "/tmp/introuvable.dump.enc"], { BACKUP_ENCRYPTION_KEY: key });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("Fichier introuvable");
  });
});

describe("rotation des sauvegardes", () => {
  const name = (d: string) => `nuitsignal-${d}T030000Z`;
  const rotate = (days: string[], daily: number, monthly: number, extra: string[] = []) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ns-rot-"));
    for (const d of days) for (const ext of [".dump.enc", ".sha256", ".manifest"]) fs.writeFileSync(path.join(tmp, name(d) + ext), "");
    for (const e of extra) fs.writeFileSync(path.join(tmp, e), "");
    const r = sh(["-c", `. "${path.join(dir, "lib.sh")}"; rotate_backups "${tmp}" ${daily} ${monthly}`]);
    expect(r.status).toBe(0);
    return { left: fs.readdirSync(tmp).sort(), tmp };
  };
  const days = ["20260101", "20260102", "20260105", "20260301", "20260302", "20260303", "20260401", "20260402", "20260403", "20260404"];
  it("garde les quotidiennes récentes et la plus ancienne de chaque mois récent, avec leurs fichiers associés", () => {
    const { left } = rotate(days, 3, 2);
    const kept = left.filter((f) => f.endsWith(".dump.enc")).map((f) => f.slice(11, 19));
    expect(kept).toEqual(["20260301", "20260401", "20260402", "20260403", "20260404"]);
    expect(left.filter((f) => f.endsWith(".sha256"))).toHaveLength(5);
    expect(left.filter((f) => f.endsWith(".manifest"))).toHaveLength(5);
  });
  it("sans mensuelle, ne garde que les quotidiennes", () => {
    const { left } = rotate(days, 2, 0);
    expect(left.filter((f) => f.endsWith(".dump.enc")).map((f) => f.slice(11, 19))).toEqual(["20260403", "20260404"]);
  });
  it("ne touche à aucun fichier étranger", () => {
    const { left } = rotate(days, 1, 0, ["LAST_SUCCESS", "notes.txt", "nuitsignal-vieux.dump"]);
    expect(left).toEqual(expect.arrayContaining(["LAST_SUCCESS", "notes.txt", "nuitsignal-vieux.dump"]));
  });
  it("un dossier vide ou absent n'est pas une erreur", () => {
    expect(rotate([], 7, 12).left).toEqual([]);
    expect(sh(["-c", `. "${path.join(dir, "lib.sh")}"; rotate_backups /tmp/ns-absent-121 7 12`]).status).toBe(0);
  });
});

describe("variables de sauvegarde documentées", () => {
  const vars = ["BACKUP_ENCRYPTION_KEY", "BACKUP_DIR", "BACKUP_KEEP_DAILY", "BACKUP_KEEP_MONTHLY", "BACKUP_MAX_AGE_HOURS"];
  const read = (f: string) => fs.readFileSync(path.join(root, f), "utf8");
  for (const v of vars) {
    it(`${v} est décrite dans .env.example, docker-compose.yml, README.md et docs/sauvegardes.md`, () => {
      for (const f of [".env.example", "docker-compose.yml", "README.md", "docs/sauvegardes.md"]) expect(read(f), f).toContain(v);
    });
  }
  it("docker-compose.yml ne fixe aucune clé en clair et laisse un défaut pour chaque variable", () => {
    const compose = read("docker-compose.yml");
    for (const v of vars) expect(compose).toMatch(new RegExp(`- ${v}=\\$\\{[A-Z0-9_]+:-`));
    expect(compose).not.toMatch(/BACKUP_ENCRYPTION_KEY=[A-Za-z0-9]{16,}/);
  });
});
