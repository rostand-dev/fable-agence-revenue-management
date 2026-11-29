/**
 * Écran de démarrage de l'application installée, en deux temps (docs/pwa.md) :
 * 1. dessiné par le système : symbole seul sur fond APP_COLOR. Android le compose depuis le manifeste ; iPhone et iPad affichent une image par taille d'écran (ci-dessous) ;
 * 2. dessiné par l'application : src/components/SplashScreen.tsx.
 */

/** Largeur du dessin au temps 1 comme au temps 2, en points (public/brand/icon.svg, viewBox 72 × 64) : sur iPhone et iPad, le symbole ne change pas de taille entre les deux. Android choisit la taille de son icône. */
export const SPLASH_SYMBOL_WIDTH = 128;

/** Écrans pris en charge, en points et en portrait : [largeur, hauteur, densité]. Un nouvel appareil Apple : ajouter sa ligne puis `npm run icons:pwa`. */
export const SPLASH_SCREENS: ReadonlyArray<readonly [number, number, number]> = [
  // iPhone
  [375, 667, 2], [414, 736, 3], [375, 812, 3], [414, 896, 2], [414, 896, 3], [390, 844, 3],
  [428, 926, 3], [393, 852, 3], [430, 932, 3], [402, 874, 3], [420, 912, 3], [440, 956, 3],
  // iPhone XR et 11 avec le réglage « Zoom de l'affichage »
  [375, 812, 2],
  // iPad
  [744, 1133, 2], [768, 1024, 2], [810, 1080, 2], [820, 1180, 2], [834, 1112, 2],
  [834, 1194, 2], [834, 1210, 2], [1024, 1366, 2], [1032, 1376, 2],
];

export type SplashImage = {
  url: string;
  media: string;
  /** Taille de l'écran dans cette orientation, en points. */
  viewport: { width: number; height: number };
  ratio: number;
  /** Taille du fichier PNG, en pixels. */
  pixels: { width: number; height: number };
};

/** Une image par écran et par orientation. Sur iOS, `device-width` et `device-height` gardent leurs valeurs du portrait : seule `orientation` change. */
export const SPLASH_IMAGES: SplashImage[] = SPLASH_SCREENS.flatMap(([w, h, ratio]) =>
  (["portrait", "landscape"] as const).map((orientation) => {
    const [width, height] = orientation === "portrait" ? [w, h] : [h, w];
    return {
      url: `/splash/${width * ratio}x${height * ratio}.png`,
      media: `screen and (device-width: ${w}px) and (device-height: ${h}px) and (-webkit-device-pixel-ratio: ${ratio}) and (orientation: ${orientation})`,
      viewport: { width, height },
      ratio,
      pixels: { width: width * ratio, height: height * ratio },
    };
  }),
);

/**
 * Script exécuté dans l'en-tête, avant le premier affichage : lui seul décide d'afficher le temps 2, en posant `data-splash` sur <html>.
 * Quand React reconstruit la page côté client (page introuvable, erreur), il retire cet attribut et ne rejoue pas le script : l'écran ne revient pas.
 * - Application installée seulement (`navigator.standalone` sur iPhone et iPad, mode d'affichage « standalone » ailleurs).
 * - Une fois par lancement : le repère `sessionStorage` disparaît à la fermeture de l'application ; un rechargement ne rejoue pas l'écran.
 *   Stockage refusé : l'écran est montré.
 * - iOS : avec la barre d'état noire, la page commence sous elle alors que l'image du temps 1 couvre tout l'écran ; `--splash-shift` remonte le symbole
 *   de la moitié de l'écart pour qu'il reste à la même place. `screen.width` et `screen.height` ne tournent pas avec l'appareil.
 *   Un écart plus grand qu'une barre d'état (application en fenêtre sur iPad) est ignoré.
 */
export const SPLASH_BOOT_SCRIPT = `(function(){try{
var d=document.documentElement,ios=navigator.standalone===true;
if(!ios&&!matchMedia("(display-mode: standalone)").matches)return;
try{if(sessionStorage.getItem("ns_splash"))return;sessionStorage.setItem("ns_splash","1")}catch(e){}
if(ios){var h=matchMedia("(orientation: landscape)").matches?screen.width:screen.height,g=(h-innerHeight)/2;
d.style.setProperty("--splash-shift",(g>0&&g<=40?g:0)+"px")}
d.setAttribute("data-splash","on")
}catch(e){}})()`;
