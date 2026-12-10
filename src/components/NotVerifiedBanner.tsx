import Link from "next/link";
import { Icon } from "@/components/Icon";
import { Banner } from "@/components/ui";
import type { QualityItem } from "@/lib/quality";

const COHERENCE = ["directOverlap", "doubleNights", "zeroAmount", "directBulk"];

/** Alertes de cohérence actives (US-054, lot 1) d'une checklist de qualité. */
export const activeCoherenceAlerts = (items: QualityItem[]) => items.filter((i) => COHERENCE.includes(i.key) && !i.ok);

/** Textes du bandeau : « pas rapprochées » n'est vrai que sans aucun rapprochement (NOT_REQUIRED) ; avec des relevés importés mais un état non OK, le rapprochement est incomplet ou en écart. */
export function notVerifiedCopy(status: string): { title: string; body: string } {
  return status === "NOT_REQUIRED"
    ? { title: "Non vérifié sur relevés : contrôles automatiques de cohérence uniquement", body: "Ce logement n'est pas un logement pilote : ses réservations ne sont pas rapprochées de vos relevés Airbnb et Booking.com. Il reste protégé par quatre contrôles automatiques." }
    : { title: "Rapprochement sur relevés incomplet ou en écart (non exigé pour ce logement)", body: "Ce logement n'est pas un logement pilote : le rapprochement de ses réservations avec vos relevés Airbnb et Booking.com est incomplet ou montre des écarts, mais il n'est pas exigé pour l'activer. Les quatre contrôles automatiques de cohérence s'appliquent toujours." };
}

/**
 * Logement non pilote (US-054, lot 3) : le rapprochement sur relevés n'est pas exigé. Affiché tant qu'aucun rapprochement n'atteste le logement ; texte selon l'état du rapprochement,
 * liste des alertes de cohérence actives et, si le bloc d'import est rendu (`canImport`), lien vers l'import des relevés.
 */
export function NotVerifiedBanner({ propertyId, items, status, importHref, canImport = true }: { propertyId: string; items: QualityItem[]; status: string; importHref?: string; canImport?: boolean }) {
  const alerts = activeCoherenceAlerts(items);
  const copy = notVerifiedCopy(status);
  return (
    <div data-testid="not-verified" style={{ marginBottom: 16 }}>
      <Banner role="attention" title={copy.title}>
        <p data-testid="not-verified-text" style={{ margin: "0 0 8px", overflowWrap: "anywhere" }}>{copy.body}</p>
        {alerts.length > 0
          ? <ul role="list" data-testid="not-verified-alerts" style={{ margin: "0 0 8px", paddingLeft: 18 }}>{alerts.map((a) => <li key={a.key} data-testid={`not-verified-${a.key}`} style={{ overflowWrap: "anywhere" }}><strong>{a.label}</strong> : {a.detail}</li>)}</ul>
          : <p data-testid="not-verified-none" style={{ margin: "0 0 8px" }}>Aucune alerte de cohérence active.</p>}
        {canImport && <Link className="btn btn-ghost btn-sm" href={importHref ?? `/logements/${propertyId}/validations#releves-import`} data-testid="not-verified-link"><Icon name="doc" />Vérifier sur mes relevés</Link>}
      </Banner>
    </div>
  );
}
