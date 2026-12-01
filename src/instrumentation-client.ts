import { navStart } from "@/lib/nav-progress";

/** Appelé par Next.js au début de chaque navigation dans l'application (lien, routeur, retour en arrière). */
export function onRouterTransitionStart(url: string, type: "push" | "replace" | "traverse") {
  navStart(url, type);
}
