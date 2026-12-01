"use client";
import { useSyncExternalStore } from "react";
import { navActive, subscribeNav } from "@/lib/nav-progress";
import { useDelayed } from "./pending";

/** Barre fine en haut de l'écran pendant le chargement d'une page ; rien pour une page affichée en moins de 300 ms. */
export function NavProgress() {
  const shown = useDelayed(useSyncExternalStore(subscribeNav, navActive, () => false));
  if (!shown) return null;
  return <div className="nav-progress" role="progressbar" aria-label="Chargement de la page"><i /></div>;
}
