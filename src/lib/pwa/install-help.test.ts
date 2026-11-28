import { describe, expect, it } from "vitest";
import { installHelp } from "./install-help";

const iphone = (tail: string) => `Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) ${tail}`;
const android = (tail: string, extra = "") => `Mozilla/5.0 (Linux; Android 14; Pixel 7${extra}) AppleWebKit/537.36 (KHTML, like Gecko) ${tail}`;
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15";

describe("instructions d'ajout à l'écran d'accueil", () => {
  it.each([
    ["iPhone, Safari", iphone("Version/18.6 Mobile/15E148 Safari/604.1"), /^Dans Safari, touchez Partager/],
    ["iPhone, Chrome", iphone("CriOS/140.0 Mobile/15E148 Safari/604.1"), /^Dans Chrome, touchez Partager/],
    ["iPhone, Firefox", iphone("FxiOS/140.0 Mobile/15E148 Safari/605.1.15"), /^Ouvrez cette page dans Safari/],
    ["iPhone, page ouverte dans une application", iphone("Mobile/15E148"), /^Ouvrez cette page dans Safari/],
    ["Android, Chrome", android("Chrome/140.0.0.0 Mobile Safari/537.36"), /^Dans Chrome, ouvrez le menu ⋮/],
    ["Android, Samsung Internet", android("SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36"), /^Ouvrez cette page dans Chrome/],
    ["Android, Firefox", "Mozilla/5.0 (Android 14; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0", /^Ouvrez cette page dans Chrome/],
    ["Android, page ouverte dans une application", android("Version/4.0 Chrome/140.0.0.0 Mobile Safari/537.36", "; wv"), /^Ouvrez cette page dans Chrome/],
  ])("%s", (_nom, ua, attendu) => expect(installHelp(ua)).toMatch(attendu));

  it("iPad récent (annoncé comme un Mac) reconnu à son écran tactile ; ordinateur : rien", () => {
    expect(installHelp(MAC, 5)).toMatch(/^Dans Safari/);
    expect(installHelp(MAC, 0)).toBeNull();
    expect(installHelp("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36", 10)).toBeNull();
  });
});
