/**
 * « Ajouter à l'écran d'accueil » : la marche à suivre selon le téléphone et le navigateur. Fonction pure (User-Agent lu dans le navigateur).
 * Null sur un ordinateur : la ligne n'est pas proposée.
 */
export function installHelp(userAgent: string, touchPoints = 0): string | null {
  // depuis iPadOS 13, l'iPad se présente comme un Mac : l'écran tactile le distingue
  const ios = /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && touchPoints > 1);
  if (ios) {
    if (/CriOS/.test(userAgent)) return "Dans Chrome, touchez Partager, puis «\u00a0Sur l'écran d'accueil\u00a0» et «\u00a0Ajouter\u00a0». Option absente ? Ouvrez cette page dans Safari.";
    // Safari annonce « Version/… Safari/ » ; les autres navigateurs et les pages ouvertes dans une application ajoutent leur nom ou omettent l'un des deux
    const safari = /Version\/[\d.]+.*Safari\//.test(userAgent) && !/FxiOS|EdgiOS|OPiOS|OPT\/|GSA\//.test(userAgent);
    return safari
      ? "Dans Safari, touchez Partager (carré avec une flèche vers le haut ; au besoin, ouvrez d'abord le menu «\u00a0…\u00a0»), puis «\u00a0Sur l'écran d'accueil\u00a0» et «\u00a0Ajouter\u00a0»."
      : "Ouvrez cette page dans Safari, touchez Partager, puis «\u00a0Sur l'écran d'accueil\u00a0» et «\u00a0Ajouter\u00a0».";
  }
  if (!/Android/.test(userAgent)) return null;
  // Chrome, et lui seul : les autres navigateurs ajoutent leur nom, les pages ouvertes dans une application portent « wv »
  const chrome = /Chrome\/\d/.test(userAgent) && !/SamsungBrowser|EdgA|OPR\/|Firefox|; wv\)/.test(userAgent);
  return chrome
    ? "Dans Chrome, ouvrez le menu ⋮, touchez «\u00a0Ajouter à l'écran d'accueil\u00a0» (ou «\u00a0Installer l'application\u00a0»), puis «\u00a0Installer\u00a0»."
    : "Ouvrez cette page dans Chrome, puis le menu ⋮ : «\u00a0Ajouter à l'écran d'accueil\u00a0», puis «\u00a0Installer\u00a0».";
}
