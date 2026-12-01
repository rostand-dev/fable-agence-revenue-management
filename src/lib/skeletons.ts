import { deskScreen } from "./nav";

/** Écrans les plus lourds : ceux qui ont une silhouette pendant leur chargement (components/PageSkeleton). */
export type SkeletonKind = "opportunites" | "tableau" | "logement" | "dossier" | "historique" | "integrations";

const FIXED: Record<string, SkeletonKind> = { "/": "opportunites", "/portefeuille": "tableau", "/historique": "historique", "/integrations": "integrations" };

const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };

/**
 * Silhouette de l'écran à cette adresse (chemin et paramètres), avec le logement ou le dossier qu'elle désigne ; `null` : pas de
 * silhouette. En mode poche, un écran réservé à l'ordinateur n'en a pas : la page montre un encart, sans rapport avec elle.
 */
export function skeletonFor(address: string, pocket = false): { kind: SkeletonKind; id?: string; code?: string } | null {
  const { pathname: path, searchParams } = new URL(address, "http://app");
  if (pocket && deskScreen(address)) return null;
  if (Object.hasOwn(FIXED, path)) return { kind: FIXED[path] };
  const logement = /^\/logements\/([^/]+)$/.exec(path)?.[1];
  // « nouveau » est le formulaire de création ; les autres rubriques de la fiche ne ressemblent pas à sa vue d'ensemble
  if (logement) return logement !== "nouveau" && (searchParams.get("tab") ?? "apercu") === "apercu" ? { kind: "logement", id: logement } : null;
  const dossier = /^\/dossier\/([^/]+)$/.exec(path)?.[1];
  return dossier ? { kind: "dossier", code: decode(dossier) } : null;
}
