"use client";
import { createContext, useContext, useEffect, useOptimistic, useRef } from "react";
import { announce } from "@/lib/toasts";
import { Icon } from "./Icon";
import { useDelayed } from "./pending";
import { State } from "./ui";

/** Ce que la personne vient de décider, affiché avant la réponse du serveur. */
export type Intent = "approved" | "inaction" | "rejected" | "deferred" | "acknowledged";

const SHOWN: Record<Intent, { role: "sain" | "neutre"; label: string }> = {
  approved: { role: "sain", label: "Approuvé" },
  inaction: { role: "neutre", label: "Inaction retenue" },
  rejected: { role: "neutre", label: "Rejeté" },
  deferred: { role: "neutre", label: "Différé" },
  acknowledged: { role: "neutre", label: "Prise en compte" },
};

const ShowContext = createContext<(intent: Intent) => void>(() => {});
const IntentContext = createContext<Intent | null>(null);

/** À appeler dans l'action du formulaire (donc dans sa transition) : sans carte englobante, rien ne se passe. */
export const useShowIntent = () => useContext(ShowContext);

/**
 * Affichage optimiste d'une carte : dès l'envoi, ses éléments `.opt-out` s'effacent et `OptimisticOutcome` montre la décision.
 * React revient de lui-même à l'état du serveur à la fin de l'action : un refus rétablit la carte, avec son erreur.
 * Les formulaires restent montés (seulement masqués), sinon leur erreur serait perdue.
 */
export function OptimisticScope({ children }: { children: React.ReactNode }) {
  const [intent, show] = useOptimistic<Intent | null>(null);
  return (
    <ShowContext.Provider value={show}>
      <IntentContext.Provider value={intent}>
        <div className="opt-scope" data-optimistic={intent ?? undefined}>{children}</div>
      </IntentContext.Provider>
    </ShowContext.Provider>
  );
}

/** La décision affichée en attendant le serveur. La zone reste dans la page, vide, pour que son contenu soit annoncé. */
export function OptimisticOutcome() {
  const intent = useContext(IntentContext);
  const slow = useDelayed(intent !== null);
  const box = useRef<HTMLDivElement>(null);
  // les gestes masqués raccourcissent la page : la décision affichée reste à l'écran
  useEffect(() => { if (intent) box.current?.scrollIntoView({ block: "nearest" }); }, [intent]);
  // la carte est occupée (aria-busy) pendant l'attente : l'annonce passe par la région permanente du Toaster
  useEffect(() => { if (!intent) return; announce(`${SHOWN[intent].label} : en cours de confirmation.`); return () => announce(""); }, [intent]);
  return (
    <div ref={box} className="opt-outcome">
      {intent && (
        <p data-testid="decision-provisoire">
          <State role={SHOWN[intent].role}>{SHOWN[intent].label}</State>
          <span className="opt-wait">{slow && <Icon name="spin" spinning />}En cours de confirmation…</span>
        </p>
      )}
    </div>
  );
}
