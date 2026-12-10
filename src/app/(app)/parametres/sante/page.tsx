import Link from "next/link";
import { isolationStatus } from "@/db/tenant";
import { Icon } from "@/components/Icon";
import { Page } from "@/components/Page";
import { Banner, Metric, Recap, State, Vq } from "@/components/ui";
import { requireUser } from "@/lib/auth";
import { fmtDateTime } from "@/lib/dates";
import { emailConfigured } from "@/lib/email/resend";
import { ADMIN_ONLY_MESSAGE, isLlmAdmin, llmAdminEmails } from "@/lib/llm-registry/admin";
import { measuredAvailability } from "@/lib/observability/heartbeat";
import { migrationsStatus } from "@/lib/observability/health";
import { fmtSpan, LATE_AFTER_CADENCES, SLO_TARGET, SLOT_MS, MIN_SLOTS, type JobHealth, type JobState } from "@/lib/observability/jobs";
import { OPS_MAIL, OPS_THRESHOLDS, overallLevel } from "@/lib/observability/ops-rules";
import { opsAlertRunbook, runbookUrl } from "@/lib/observability/runbooks";
import { collectSnapshot } from "@/lib/observability/snapshot";
import { listPlatformAlerts, type PlatformAlert } from "@/lib/services/platform-alerts";

export const metadata = { title: "Santé de la plateforme" };
export const dynamic = "force-dynamic";

const JOB_STATE: Record<JobState, [string, "sain" | "attention" | "violation" | "tech" | "neutre"]> = {
  ok: ["À l'heure", "sain"], running: ["Passage en cours", "tech"], waiting: ["Attend son premier passage", "neutre"], late: ["En retard", "violation"], disabled: ["Désactivée", "neutre"],
};
const KIND_LABEL: Record<string, string> = { JOB_LATE: "Tâche en retard", INGESTION_QUEUE: "File d'ingestion", INTEGRATION_FAILING: "Intégration en échec", HTTP_5XX: "Erreurs serveur" };
/** Pourcentage tronqué (jamais arrondi vers le haut : 99,996 % ne s'affiche pas 100 %), sans zéros inutiles. */
const pct = (r: number) => `${(Math.floor(Math.round(r * 1e8) / 1e4) / 100).toLocaleString("fr-FR", { minimumFractionDigits: 0, maximumFractionDigits: 2 })} %`;
const minutes = (m: number) => (m < 1 ? "moins d'une minute" : fmtSpan(m * 60_000));

function AlertCard({ a, resolved }: { a: PlatformAlert; resolved?: boolean }) {
  const mail = a.notifiedAt ? `E-mail envoyé le ${fmtDateTime(a.notifiedAt)}${a.notifyCount > 1 ? ` (${a.notifyCount - 1} rappel${a.notifyCount > 2 ? "s" : ""})` : ""}` : "Aucun e-mail envoyé";
  return (
    <article className="stratum" data-testid="alerte-exploitation" data-key={a.dedupeKey} data-severity={a.severity}>
      <header>
        <h3>{a.title}</h3>
        <span className="metric-source">{KIND_LABEL[a.kind] ?? a.kind}</span>
        <span style={{ marginLeft: "auto" }}><State role={resolved ? "sain" : a.severity === "CRITICAL" ? "violation" : "attention"}>{resolved ? "Résolue" : a.severity === "CRITICAL" ? "Critique" : "À surveiller"}</State></span>
      </header>
      <div className="stratum-body stack">
        <p style={{ margin: 0, overflowWrap: "anywhere" }}>{a.detail}</p>
        {!resolved && <p style={{ margin: 0 }}><a href={runbookUrl(opsAlertRunbook(a))} target="_blank" rel="noopener noreferrer" data-testid="runbook-lien" className="btn btn-ghost btn-sm">Procédure à suivre (nouvel onglet)</a></p>}
        <p className="muted" style={{ margin: 0 }}>Ouverte le {fmtDateTime(a.openedAt)}.{resolved && a.resolvedAt ? ` Résolue le ${fmtDateTime(a.resolvedAt)} : ${a.resolution ?? ""}` : ` ${mail}.`}</p>
      </div>
    </article>
  );
}

function JobCard({ j, now }: { j: JobHealth; now: Date }) {
  const [label, role] = JOB_STATE[j.state];
  return (
    <article className="stratum" data-testid="tache-planifiee" data-job={j.name} data-state={j.state}>
      <header>
        <h3>{j.label}</h3>
        <span style={{ marginLeft: "auto" }}><State role={role}>{label}</State></span>
      </header>
      <div className="stratum-body">
        <Recap rows={[
          ["Dernier passage réussi", j.lastOkAt ? `${fmtDateTime(j.lastOkAt)} (il y a ${fmtSpan(+now - +j.lastOkAt)})` : <Vq>aucun depuis le démarrage du serveur</Vq>],
          ["Cadence attendue", j.enabled ? `toutes les ${fmtSpan(j.everyMs)}` : "désactivée par la configuration"],
          ...(j.state === "late" ? [["Retard", `${fmtSpan(j.ageMs ?? 0)} sans passage réussi (alerte au-delà de ${LATE_AFTER_CADENCES} cadences)`] as [string, string]] : []),
          ["Dernier passage terminé", j.lastFinished ? `${j.lastFinished.ok ? "réussi" : "en erreur"}${j.lastFinished.durationMs !== null ? `, ${j.lastFinished.durationMs < 1000 ? `${j.lastFinished.durationMs} ms` : fmtSpan(j.lastFinished.durationMs)}` : ""}` : <Vq>aucun</Vq>],
          ...(j.lastFinished && !j.lastFinished.ok && j.lastFinished.error ? [["Erreur", j.lastFinished.error, true] as [string, string, boolean]] : []),
        ]} />
      </div>
    </article>
  );
}

/**
 * Santé de la plateforme (US-120), réservée à l'exploitant (LLM_ADMIN_EMAILS) : tâches planifiées, alertes d'exploitation, résumé et disponibilité mesurée.
 * Lecture seule : aucune action, rien n'est modifié ici. Les chiffres sont des compteurs de toute la plateforme, sans détail par propriétaire.
 */
export default async function SantePlateforme() {
  const user = await requireUser();
  const crumbs = [{ label: "Paramètres", href: "/parametres" }, { label: "Santé de la plateforme" }];
  if (!isLlmAdmin(user.email)) {
    return (
      <Page title="Santé de la plateforme" sub="Réservé à l'exploitant" crumbs={crumbs}>
        <div data-testid="reserve-exploitant">
          <Banner role="tech" icon="shield" title="Écran réservé à l'exploitant de la plateforme" style={{ marginBottom: 16 }}>{ADMIN_ONLY_MESSAGE}</Banner>
          <Link className="btn btn-ghost btn-sm" href="/parametres"><Icon name="back" />Retour aux paramètres</Link>
        </div>
      </Page>
    );
  }
  const now = new Date();
  const [snap, alerts, mig, iso, d7, d30] = await Promise.all([
    collectSnapshot(now), listPlatformAlerts(10), migrationsStatus().catch(() => null), isolationStatus().catch(() => null),
    measuredAvailability(7 * 86_400_000, now), measuredAvailability(30 * 86_400_000, now),
  ]);
  const level = overallLevel(snap, alerts.open);
  const mail = emailConfigured(), operators = llmAdminEmails().length;
  const failingTotal = snap.failing.superhote + snap.failing.pricelabs;
  return (
    <Page title="Santé de la plateforme" sub="État des tâches, alertes et disponibilité" crumbs={crumbs}>
      <div className="page-head">
        <h1>Santé de la plateforme</h1>
        <p>Ce qui tourne sur ce serveur, mesuré par les battements des tâches planifiées. Réservé à l'exploitant : les chiffres couvrent toute la plateforme, sans détail par propriétaire. Les journaux détaillés sont dans Coolify (voir docs/observabilite.md).</p>
      </div>

      <div data-testid="sante-niveau" data-level={level}>
        {level === "ok"
          ? <Banner role="sain" title="Tout est normal">Toutes les tâches planifiées sont à l'heure et aucune alerte d'exploitation n'est ouverte.</Banner>
          : <Banner role={level === "critical" ? "violation" : "attention"} title={level === "critical" ? "Une alerte critique demande votre attention" : "Un point demande votre attention"}>{alerts.open.length > 0 ? `${alerts.open.length} alerte${alerts.open.length > 1 ? "s" : ""} d'exploitation ouverte${alerts.open.length > 1 ? "s" : ""}, détaillée${alerts.open.length > 1 ? "s" : ""} ci-dessous.` : "Une tâche est en retard ou la file d'ingestion est chargée ; l'alerte s'ouvre au prochain passage de la surveillance (toutes les 5 minutes)."}</Banner>}
      </div>

      <section className="section" aria-labelledby="alertes-h" data-testid="alertes-exploitation">
        <h2 id="alertes-h">Alertes d'exploitation ouvertes</h2>
        <p className="section-note">Une seule alerte par sujet ; elle se referme d'elle-même quand la situation revient à la normale.{" "}
          {mail && operators > 0 ? `Chaque alerte est aussi envoyée par e-mail aux ${operators} adresse${operators > 1 ? "s" : ""} de LLM_ADMIN_EMAILS (au plus un rappel par jour).` : <strong data-testid="mail-inactif">E-mail d'alerte inactif ({!mail ? "Resend non configuré : RESEND_API_KEY ou EMAIL_FROM absent" : "LLM_ADMIN_EMAILS vide"}) : les alertes ne sont visibles qu'ici.</strong>}</p>
        {alerts.open.length === 0
          ? <Banner role="sain" title="Aucune alerte ouverte" />
          : <div className="stack">{alerts.open.map((a) => <AlertCard key={a.id} a={a} />)}</div>}
        {alerts.resolved.length > 0 && (
          <details style={{ marginTop: 12 }} data-testid="alertes-resolues">
            <summary style={{ cursor: "pointer", minHeight: 44, display: "flex", alignItems: "center", textDecoration: "underline" }}>Dernières alertes résolues ({alerts.resolved.length})</summary>
            <div className="stack">{alerts.resolved.map((a) => <AlertCard key={a.id} a={a} resolved />)}</div>
          </details>
        )}
      </section>

      <section className="section" aria-labelledby="taches-h" data-testid="taches-planifiees">
        <h2 id="taches-h">Tâches planifiées</h2>
        <p className="section-note">Chaque passage enregistre son début, sa fin, sa durée et son résultat. Une tâche est « en retard » après plus de {LATE_AFTER_CADENCES} cadences sans passage réussi.</p>
        <div className="stack">{snap.jobs.map((j) => <JobCard key={j.name} j={j} now={now} />)}</div>
      </section>

      <section className="section" aria-labelledby="resume-h" data-testid="resume-sante">
        <h2 id="resume-h">Résumé</h2>
        <Recap rows={[
          ["Base de données", "joignable"],
          ["Migrations", mig ? (mig.upToDate ? `à jour (${mig.applied} appliquées sur ${mig.expected} attendues)` : <Vq>en retard : {mig.applied} sur {mig.expected}</Vq>) : <Vq>illisible</Vq>],
          ["Isolation entre propriétaires", iso ?? "inconnue"],
          ["File des erreurs d'ingestion", `${snap.ingestion.pending} en attente, dont ${snap.ingestion.abandoned} abandonnée${snap.ingestion.abandoned > 1 ? "s" : ""} (alerte à partir de ${OPS_THRESHOLDS.ingestionOpenAt})`],
          ["Intégrations en échec répété", failingTotal === 0 ? "aucune" : `SuperHote : ${snap.failing.superhote} logement${snap.failing.superhote > 1 ? "s" : ""} · PriceLabs : ${snap.failing.pricelabs} logement${snap.failing.pricelabs > 1 ? "s" : ""}`],
          [`Erreurs serveur 5xx (${fmtSpan(OPS_THRESHOLDS.http5xxWindowMs)})`, `${snap.http5xx} sur cette instance (alerte à partir de ${OPS_THRESHOLDS.http5xxOpenAt})`],
          ["Commit déployé", (process.env.APP_COMMIT || process.env.SOURCE_COMMIT || "").trim() || <Vq>non renseigné</Vq>, true],
        ]} />
      </section>

      <section className="section" aria-labelledby="slo-h" data-testid="slo">
        <h2 id="slo-h">Disponibilité (objectif {pct(SLO_TARGET)})</h2>
        <div className="synth">
          {([["7 jours", d7], ["30 jours", d30]] as const).map(([label, a]) => (
            <Metric key={label} label={`Sur ${label}`} tone={a.ratio === null ? undefined : a.ratio >= SLO_TARGET ? "sain" : "veto"}
              value={a.ratio === null ? <Vq kind="nonchiffrable">Mesure en cours</Vq> : pct(a.ratio)}
              source={a.ratio === null ? `Au moins ${MIN_SLOTS * SLOT_MS / 3_600_000} h de battements sont nécessaires (${minutes(a.measuredMs / 60_000)} mesurées).` : `${minutes(a.downMinutes)} sans battement sur ${fmtSpan(a.measuredMs)} mesurées · l'objectif tolère ${minutes(a.budgetMinutes)} par ${label}`} />
          ))}
        </div>
        <p className="section-note" style={{ marginTop: 10 }}>Méthode : la surveillance d'exploitation bat toutes les 5 minutes. La période est découpée en créneaux de 10 minutes ; un créneau est « disponible » s'il contient au moins un battement réussi. Les périodes où le serveur était arrêté ou ne battait plus comptent donc comme indisponibles, mais seulement depuis le premier battement enregistré. C'est une mesure interne : elle ne voit pas une coupure du réseau ou de Traefik devant le serveur, qu'une sonde extérieure sur /api/health/live détecterait.</p>
      </section>

      <section className="section" aria-labelledby="seuils-h">
        <details data-testid="seuils">
          <summary id="seuils-h" style={{ cursor: "pointer", minHeight: 44, display: "flex", alignItems: "center", textDecoration: "underline" }}>Seuils des alertes</summary>
          <Recap rows={[
            ["Tâche en retard", `plus de ${LATE_AFTER_CADENCES} cadences sans passage réussi`],
            ["File d'ingestion", `ouverte à ${OPS_THRESHOLDS.ingestionOpenAt} livraisons en attente, résolue à ${OPS_THRESHOLDS.ingestionResolveAt} ou moins`],
            ["Intégration en échec répété", `au moins ${OPS_THRESHOLDS.integrationMinProperties} logements avec ${OPS_THRESHOLDS.integrationFailureStreak} lectures consécutives en échec`],
            ["Erreurs serveur 5xx", `${OPS_THRESHOLDS.http5xxOpenAt} en ${fmtSpan(OPS_THRESHOLDS.http5xxWindowMs)}, résolue à ${OPS_THRESHOLDS.http5xxResolveAt} ou moins`],
            ["E-mails", `un à l'ouverture, un rappel par jour au plus (${OPS_MAIL.maxReminders} rappels), ${OPS_MAIL.maxPerHour} par heure au plus`],
          ]} />
        </details>
      </section>
    </Page>
  );
}
