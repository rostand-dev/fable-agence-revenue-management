import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { SPLASH_BOOT_SCRIPT, SPLASH_IMAGES, SPLASH_SCREENS } from "./splash";

const publicDir = path.join(process.cwd(), "public");

describe("images de démarrage (temps 1)", () => {
  it("une image portrait et une paysage par écran, sans adresse ni requête média en double", () => {
    expect(SPLASH_IMAGES).toHaveLength(SPLASH_SCREENS.length * 2);
    expect(new Set(SPLASH_IMAGES.map((i) => i.url)).size).toBe(SPLASH_IMAGES.length);
    expect(new Set(SPLASH_IMAGES.map((i) => i.media)).size).toBe(SPLASH_IMAGES.length);
  });

  it("chaque fichier existe à la taille annoncée, et le dossier ne contient rien d'autre (sinon : npm run icons:pwa)", () => {
    for (const { url, pixels } of SPLASH_IMAGES) {
      const buf = readFileSync(path.join(publicDir, url));
      expect(buf.subarray(1, 4).toString(), url).toBe("PNG");
      expect([buf.readUInt32BE(16), buf.readUInt32BE(20)], url).toEqual([pixels.width, pixels.height]);
    }
    expect(readdirSync(path.join(publicDir, "splash")).filter((f) => !f.startsWith(".")).sort()).toEqual(SPLASH_IMAGES.map((i) => path.basename(i.url)).sort());
  });

  it("iPhone 11 : 828 × 1792 en portrait, l'inverse en paysage, avec device-width et device-height inchangés", () => {
    const iphone11 = SPLASH_IMAGES.filter((i) => i.media.includes("(device-width: 414px) and (device-height: 896px) and (-webkit-device-pixel-ratio: 2)"));
    expect(iphone11.map((i) => i.url)).toEqual(["/splash/828x1792.png", "/splash/1792x828.png"]);
    expect(iphone11.map((i) => /orientation: (\w+)/.exec(i.media)![1])).toEqual(["portrait", "landscape"]);
  });

  it("le dessin de l'écran de l'application est celui de l'icône : cadre, tracés et dégradés", () => {
    const dessin = (s: string) => ({
      cadre: /viewBox="([^"]+)"/.exec(s)![1],
      traces: [...s.matchAll(/ d="([^"]+)"/g)].map((m) => m[1]),
      axes: [...s.matchAll(/ x1="(\d+)" y1="(\d+)" x2="(\d+)" y2="(\d+)"/g)].map((m) => m.slice(1).join(" ")),
      arrets: [...s.matchAll(/<stop offset="([^"]+)" (?:stop-color|stopColor)="([^"]+)"/g)].map((m) => `${m[1]} ${m[2]}`),
    });
    const icone = dessin(readFileSync(path.join(publicDir, "brand/icon.svg"), "utf8"));
    expect([icone.traces.length, icone.axes.length, icone.arrets.length]).toEqual([2, 2, 5]);
    expect(dessin(readFileSync(path.join(process.cwd(), "src/components/SplashScreen.tsx"), "utf8"))).toEqual(icone);
  });
});

type Cas = { standalone?: boolean; modeApplication?: boolean; vu?: boolean; stockageRefuse?: boolean; paysage?: boolean; screen?: [number, number]; innerHeight?: number };

function lancer({ standalone, modeApplication = false, vu = false, stockageRefuse = false, paysage = false, screen = [414, 896], innerHeight = 848 }: Cas) {
  const attributs: Record<string, string> = {}, variables: Record<string, string> = {}, stockage: Record<string, string> = vu ? { ns_splash: "1" } : {};
  runInNewContext(SPLASH_BOOT_SCRIPT, {
    navigator: { standalone },
    matchMedia: (q: string) => ({ matches: q.includes("display-mode") ? modeApplication : paysage }),
    screen: { width: screen[0], height: screen[1] },
    innerHeight,
    document: { documentElement: { setAttribute: (k: string, v: string) => (attributs[k] = v), style: { setProperty: (k: string, v: string) => (variables[k] = v) } } },
    sessionStorage: {
      getItem: (k: string) => { if (stockageRefuse) throw new Error("refusé"); return stockage[k] ?? null; },
      setItem: (k: string, v: string) => { stockage[k] = v; },
    },
  });
  return { attributs, variables, stockage };
}

describe("script d'en-tête (temps 2)", () => {
  it("navigateur classique : rien n'est touché", () => {
    expect(lancer({})).toEqual({ attributs: {}, variables: {}, stockage: {} });
  });

  it("premier affichage depuis le lancement : écran montré et repère posé (hors iOS, sans décalage)", () => {
    const r = lancer({ modeApplication: true });
    expect(r.attributs).toEqual({ "data-splash": "on" });
    expect(r.stockage).toEqual({ ns_splash: "1" });
    expect(r.variables).toEqual({});
  });

  it("page rechargée : rien n'est posé, l'écran ne revient pas", () => {
    for (const cas of [{ modeApplication: true }, { standalone: true }]) {
      const r = lancer({ ...cas, vu: true });
      expect([r.attributs, r.variables]).toEqual([{}, {}]);
    }
  });

  it("stockage refusé : l'écran reste montré", () => {
    expect(lancer({ modeApplication: true, stockageRefuse: true }).attributs).toEqual({ "data-splash": "on" });
  });

  it("iPhone : le symbole remonte de la moitié de la barre d'état, en portrait comme en paysage ; un écart trop grand est ignoré", () => {
    expect(lancer({ standalone: true }).variables).toEqual({ "--splash-shift": "24px" });
    expect(lancer({ standalone: true, paysage: true, innerHeight: 414 }).variables).toEqual({ "--splash-shift": "0px" });
    expect(lancer({ standalone: true, innerHeight: 816 }).variables).toEqual({ "--splash-shift": "40px" });
    expect(lancer({ standalone: true, innerHeight: 500 }).variables).toEqual({ "--splash-shift": "0px" });
    expect(lancer({ standalone: true, innerHeight: 900 }).variables).toEqual({ "--splash-shift": "0px" });
  });
});
