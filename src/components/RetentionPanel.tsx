import { Banner } from "@/components/ui";
import { fmtDateTime } from "@/lib/dates";
import type { RetentionReport } from "@/lib/services/retention";
import { latestRetentionRuns } from "@/lib/services/retention";

const KIND: Record<string, string> = { pseudonymisation: "Pseudonymisation", purge: "Purge", controle: "Contrôle (ajout seul, jamais modifié)", information: "Information" };

/**
 * Rapport de la tâche de conservation, visible de l'exploitant seulement (adresses de LLM_ADMIN_EMAILS). Nombres par catégorie : aucune donnée personnelle.
 * En rapport à blanc (RETENTION_MODE absente ou différente de « active »), « Traités » reste à 0 pour les voyageurs : rien n'est modifié ; la purge des comptes dont le délai est échu, elle, ne dépend pas du mode.
 */
export async function RetentionPanel() {
  const { runs, stale } = await latestRetentionRuns(5);
  const last = runs[0], report = (last?.report ?? null) as RetentionReport | null;
  return (
    <section className="section" id="conservation" data-testid="conservation-exploitant">
      <h2>Conservation des données (exploitant)</h2>
      <p className="section-note">Tâche planifiée une fois par jour (tâche à part, avec son battement de cœur) : pseudonymisation de l'identité des voyageurs 3 ans après le départ, purge des comptes supprimés 30 jours après la demande. <strong>Pour les voyageurs, elle ne fait que compter par défaut</strong> (« rapport à blanc ») tant que la variable <code>RETENTION_MODE</code> n'est pas posée à <code>active</code> dans Coolify ; <strong>la purge des comptes dont le délai est échu ne dépend pas de cette variable</strong>.</p>
      {!last && <Banner role="attention" title="Aucun passage enregistré">La tâche n'a pas encore tourné (premier passage dans les minutes qui suivent le démarrage du serveur).</Banner>}
      {last && (
        <>
          <Banner role={stale || !last.ok ? "attention" : last.mode === "ACTIVE" ? "sain" : "tech"} title={`${last.mode === "ACTIVE" ? "Mode actif" : "Rapport à blanc : aucune donnée de voyageur n'est modifiée"} · ${last.finishedAt ? (last.ok ? "dernier passage réussi" : "dernier passage en échec") : "passage en cours"}`}>
            <p style={{ margin: 0 }}>Début {fmtDateTime(last.startedAt)} · dernier battement de cœur {fmtDateTime(last.heartbeatAt)}{last.finishedAt ? ` · fin ${fmtDateTime(last.finishedAt)}` : ""}.{stale ? " Aucun passage depuis plus de 48 h : le planificateur ne tourne plus ?" : ""}</p>
            {report?.modeInvalid && <p style={{ margin: "6px 0 0" }}>RETENTION_MODE a une valeur inconnue : par sécurité, rapport seul. Valeurs admises : <code>report</code> ou <code>active</code>.</p>}
          </Banner>
          {report && (
            <div className="table-wrap" style={{ marginTop: 14 }}>
              <table className="econ">
                <caption className="visually-hidden">Enregistrements concernés par catégorie</caption>
                <thead><tr><th scope="col">Catégorie</th><th scope="col">Type</th><th scope="col">Concernés</th><th scope="col">Traités</th></tr></thead>
                <tbody>{report.categories.map((c) => <tr key={c.key} data-category={c.key}><th scope="row">{c.label}</th><td>{KIND[c.kind]}</td><td>{c.eligible}</td><td>{report.mode === "ACTIVE" || c.key === "comptes_a_purger" ? c.processed : "— (à blanc)"}</td></tr>)}</tbody>
              </table>
            </div>
          )}
          {report && <p className="help" style={{ marginTop: 8 }}>Séjours partis au plus tard le {report.cutoff} (aujourd'hui {report.today}, conservation {report.retentionYears} ans). {report.mode === "ACTIVE" ? `${report.tenantsTouched} espace(s) touché(s).` : ""}</p>}
          {last.error && <Banner role="attention" title="Erreurs du dernier passage"><p style={{ margin: 0, overflowWrap: "anywhere" }}>{last.error}</p></Banner>}
        </>
      )}
      <p className="help" style={{ marginTop: 10 }}>Procédure et durées : <code>docs/rgpd/politique-de-conservation.md</code>. Une catégorie « Contrôle » non nulle signale une identité dans une table en ajout seul : elle ne se corrige que par une migration contrôlée, jamais automatiquement.</p>
    </section>
  );
}
