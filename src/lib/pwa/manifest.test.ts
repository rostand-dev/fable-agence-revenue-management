import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GET } from "@/app/manifest.webmanifest/route";
import { previewAuthDecision } from "@/lib/preview-auth";
import { APPLE_ICON, MANIFEST_PATH, WEB_MANIFEST } from "./manifest";
import { SPLASH_IMAGES } from "./splash";

/** Largeur et hauteur lues dans l'en-tête d'un fichier PNG versionné sous public/. */
function pngSize(src: string): [number, number] {
  const buf = readFileSync(path.join(process.cwd(), "public", src));
  expect(buf.subarray(1, 4).toString(), src).toBe("PNG");
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}

describe("manifeste de l'application installable", () => {
  it("nom, écran d'ouverture, plein écran et couleurs", async () => {
    const res = GET();
    expect(res.headers.get("content-type")).toContain("application/manifest+json");
    expect(await res.json()).toMatchObject({ id: "/", name: "NuitSignal", start_url: "/portefeuille", scope: "/", display: "standalone", theme_color: "#04050a", background_color: "#04050a" });
  });

  it("icônes 192, 512 et « maskable » : les fichiers ont la taille annoncée", () => {
    expect(WEB_MANIFEST.icons!.map((i) => `${i.sizes} ${i.purpose}`)).toEqual(["192x192 any", "512x512 any", "512x512 maskable"]);
    for (const icon of WEB_MANIFEST.icons!) expect(pngSize(icon.src), icon.src).toEqual(icon.sizes!.split("x").map(Number));
    expect(pngSize(APPLE_ICON)).toEqual([180, 180]);
  });

  it("Preview protégée : manifeste, icônes et service worker restent derrière le mot de passe", () => {
    const env = { PREVIEW_BASIC_AUTH_USER: "preview", PREVIEW_BASIC_AUTH_PASSWORD: "mot-de-passe-long" };
    for (const p of [MANIFEST_PATH, "/sw.js", APPLE_ICON, ...WEB_MANIFEST.icons!.map((i) => i.src), ...SPLASH_IMAGES.map((i) => i.url)]) {
      expect(previewAuthDecision(p, null, env), p).toBe("challenge");
      expect(previewAuthDecision(p, `Basic ${btoa("preview:mot-de-passe-long")}`, env), p).toBe("allow");
    }
  });
});
