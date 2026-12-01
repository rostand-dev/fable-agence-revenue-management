"use client";
import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { navTarget, subscribeNav } from "@/lib/nav-progress";
import { skeletonFor } from "@/lib/skeletons";
import { PageSkeleton } from "./PageSkeleton";
import { useDelayed } from "./pending";
import { useScreen } from "./Shell";

/**
 * Écran courant. Quand la page demandée tarde plus de 300 ms et qu'elle a une silhouette, celle-ci le recouvre jusqu'à son arrivée.
 * L'écran quitté n'est que couvert : il garde sa mise en page, donc son défilement (retour arrière) et les ancres visées par le
 * routeur à l'arrivée de la page suivante. Il revient tel quel si la navigation est abandonnée.
 */
export function NavScreen({ children }: { children: React.ReactNode }) {
  const target = useSyncExternalStore(subscribeNav, navTarget, () => null);
  const late = useDelayed(target !== null);
  const { pocket } = useScreen();
  const next = late && target ? skeletonFor(target, pocket) : null;
  const page = useRef<HTMLDivElement>(null), covered = next !== null;
  useLayoutEffect(() => {
    const el = page.current;
    if (!covered || !el) return;
    // couvert, il ne se lit ni ne s'actionne ; le focus que cela lui retire lui est rendu s'il revient
    const focused = document.activeElement;
    el.inert = true;
    return () => {
      el.inert = false;
      if (focused instanceof HTMLElement && focused.isConnected && el.contains(focused) && (!document.activeElement || document.activeElement === document.body)) focused.focus({ preventScroll: true });
    };
  }, [covered]);
  return (
    <>
      <div className="nav-page" ref={page}>{children}</div>
      {next && <div className="nav-skeleton" key={target}><PageSkeleton {...next} /></div>}
      {/* toujours présente : une région qui naît avec son texte n'est pas annoncée */}
      <p className="visually-hidden" role="status">{covered ? "Chargement de la page…" : ""}</p>
    </>
  );
}
