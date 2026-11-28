"use client";
import { useEffect, useState } from "react";
import { installHelp } from "@/lib/pwa/install-help";
import { Icon } from "./Icon";

/** Ligne repliée de la feuille « Plus » : « Ajouter à l'écran d'accueil ». Absente sur ordinateur et dans l'application déjà installée. */
export function InstallHelp() {
  // lu après l'affichage : le serveur ne sait pas si l'application est installée
  const [help, setHelp] = useState<string | null>(null);
  useEffect(() => {
    const installed = window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
    setHelp(installed ? null : installHelp(navigator.userAgent, navigator.maxTouchPoints));
  }, []);
  if (!help) return null;
  return (
    <details className="pk-install">
      <summary><span data-icon><Icon name="plus" /></span><span>Ajouter à l&apos;écran d&apos;accueil</span><span className="nav-sheet-chevron" aria-hidden="true"><Icon name="caret" /></span></summary>
      <p>{help}</p>
    </details>
  );
}
