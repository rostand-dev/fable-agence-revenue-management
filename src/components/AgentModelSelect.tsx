import Link from "next/link";
import { State } from "@/components/ui";
import type { TestedModel } from "@/lib/agents/llm-config";

/**
 * Liste déroulante des modèles TESTÉS pour un agent (qualifiés par le banc d'évaluation). Jamais de saisie libre.
 * « Automatique » est toujours proposé. Un choix enregistré qui n'est plus testé n'est pas proposé : l'agent repasse en automatique et on le dit.
 */
export function AgentModelSelect({ id, name, models, current, defaultLabel, disabled, staleChoice }: { id: string; name: string; models: TestedModel[]; current?: string | null; defaultLabel: string; disabled?: boolean; staleChoice?: string | null }) {
  return (
    <>
      <select id={id} name={name} defaultValue={current ?? ""} disabled={disabled} aria-describedby={models.length === 0 ? id + "-aide" : undefined}>
        <option value="">{defaultLabel}</option>
        {models.map((m) => <option key={m.id} value={m.id}>{m.untested ? `${m.name} (non testé)` : `✓ ${m.name}`}</option>)}
      </select>
      <span className="help" id={id + "-aide"} data-testid={id + "-aide"} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        {current && (models.find((m) => m.id === current)?.untested ? <State role="neutre">Non testé</State> : <State role="sain">Qualifié</State>)}
        {models.some((m) => m.untested) && <span>Les modèles 1min.AI se choisissent à la main : aucun prix par jeton n'étant publié, ils ne se testent pas et ne sont jamais choisis en automatique.</span>}
        {models.every((m) => m.untested)
          ? <span>Aucun modèle testé pour l'instant : cet agent reste en mode automatique. Les tests se lancent dans le <Link href="/modeles/catalogue?etat=disponible">Catalogue</Link>.</span>
          : <span>{models.filter((m) => !m.untested).length} modèle{models.filter((m) => !m.untested).length > 1 ? "s" : ""} testé{models.filter((m) => !m.untested).length > 1 ? "s" : ""} proposé{models.filter((m) => !m.untested).length > 1 ? "s" : ""}. Les autres se testent dans le <Link href="/modeles/catalogue?etat=disponible">Catalogue</Link>.</span>}
      </span>
      {staleChoice && <span className="help" data-testid={id + "-repli"}>Le modèle « {staleChoice} » n'est plus testé pour cet agent : il utilise le mode automatique.</span>}
    </>
  );
}
