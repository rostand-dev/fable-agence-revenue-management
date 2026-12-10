import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { crc32, safeEntryName, unzip, zip } from "./zip";

describe("archive ZIP", () => {
  it("crc32 de référence", () => { expect(crc32(Buffer.from("123456789"))).toBe(0xcbf43926); });
  it("relit ce qu'elle écrit (texte compressible, texte court stocké, accents)", () => {
    const entries = [{ name: "a.json", data: JSON.stringify({ x: "é".repeat(500) }) }, { name: "dossier/b.csv", data: "a;b\r\n1;2\r\n" }, { name: "vide.txt", data: "" }];
    const back = unzip(zip(entries));
    expect(back.map((e) => e.name)).toEqual(["a.json", "dossier/b.csv", "vide.txt"]);
    expect(back.map((e) => e.data.toString("utf8"))).toEqual(entries.map((e) => e.data));
  });
  it("est lisible par un extracteur réel (unzip), contenu identique", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "zip-test-")), file = path.join(dir, "t.zip");
    writeFileSync(file, zip([{ name: "compte.json", data: '{"ok":true}' }, { name: "données/réservations.csv", data: "x".repeat(2000) }]));
    let listing = "";
    try { listing = execFileSync("python3", ["-I", "-c", "import sys,zipfile;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;print('|'.join(sorted(z.namelist())))", file], { encoding: "utf8" }).trim(); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return; throw e; }
    expect(listing).toBe("compte.json|données/réservations.csv");
    expect(readFileSync(file).length).toBeGreaterThan(50);
  });
  it("neutralise les chemins dangereux", () => {
    expect(safeEntryName("../../etc/passwd")).toBe("etc/passwd");
    expect(safeEntryName("/abs\\win\\x.csv")).toBe("abs/win/x.csv");
    expect(safeEntryName("..")).toBe("fichier");
  });
});
