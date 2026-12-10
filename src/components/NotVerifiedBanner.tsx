import Link from "next/link";
import { Icon } from "@/components/Icon";
import { Banner } from "@/components/ui";
import type { QualityItem } from "@/lib/quality";

const COHERENCE = ["directOverlap", "doubleNights", "zeroAmount", "directBulk"];

/** Alertes de cohérence actives (US-054, lot 1) d'une checklist de qualité. */
export const activeCoherenceAlerts = (items: QualityItem[]) => items.filter((i) => COHERENCE.includes(i.key) && !i.ok);

/**
 * Logement non pilote (US-054, lot 3) : le rapprochement sur relevés n'est pas exigé, seuls les contrôles automatiques de cohérence protègent les chiffres.
 * Affiché tant qu'aucun rapprochement n'atteste le logement ; liste les alertes de cohérence actives et renvoie vers l'import des relevés (inchangé).
 */
export function NotVerifiedBanner({ propertyId, items, importHref }: { propertyId: string; items: QualityItem[]; importHref?: string }) {
  const alerts = activeCoherenceAlerts(items);
  return (
    <div data-testid="not-verified" style={{ marginBottom: 16 }}>
      <Banner role="attention" title="Non vérifié sur relevés : contrôles automatiques de cohérence uniquement">
        <p style={{ margin: "0 0 8px", overflowWrap: "anywhere" }}>Ce logement n'est pas un logement pilote : ses réservations ne sont pas rapprochées de vos relevés Airbnb et Booking.com. Il reste protégé par quatre contrôles automatiques.</p>
        {alerts.length > 0
          ? <ul role="list" data-testid="not-verified-alerts" style={{ margin: "0 0 8px", paddingLeft: 18 }}>{alerts.map((a) => <li key={a.key} data-testid={`not-verified-${a.key}`} style={{ overflowWrap: "anywhere" }}><strong>{a.label}</strong> : {a.detail}</li>)}</ul>
          : <p data-testid="not-verified-none" style={{ margin: "0 0 8px" }}>Aucune alerte de cohérence active.</p>}
        <Link className="btn btn-ghost btn-sm" href={importHref ?? `/logements/${propertyId}/validations#releves-import`} data-testid="not-verified-link"><Icon name="sliders" />Vérifier sur mes relevés</Link>
      </Banner>
    </div>
  );
}
