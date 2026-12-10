# Observabilité de bout en bout (US-120)

Blueprint §16.5 : SLO 99,5 %, alertes, réconciliation nocturne. Tout reste sur le VPS : **aucun service tiers** (ni Sentry ni Datadog). Les journaux sortent sur la sortie standard et se lisent dans Coolify ; les alertes partent par Resend (déjà en place) à l'exploitant.

Qui est « l'exploitant » : les adresses de `LLM_ADMIN_EMAILS` (même mécanisme que la validation des prix de modèles). Lui seul voit **Paramètres › Santé de la plateforme** et reçoit les alertes d'exploitation.

## 1. Journaux structurés (JSON sur stdout)

Une ligne JSON par événement. Code : `src/lib/observability/logger.ts`.

| Champ | Présence | Sens |
|---|---|---|
| `level` | toujours | `debug`, `info`, `warn`, `error` |
| `time` | toujours | horodatage ISO 8601, UTC |
| `msg` | toujours | message, déjà masqué (voir plus bas) |
| `requestId` | dans une requête HTTP | identifiant de requête (en-tête `x-request-id`) |
| `job` | dans une tâche | `scheduler`, `execution-watch`, `ops-watch`… pour les tâches planifiées ; `tâche:REVIEW`, `tâche:PRICELABS_SYNC`… pour les tâches lancées depuis l'écran |
| `jobId` | dans une tâche | identifiant du passage (`hb_…`, retrouvable dans `job_heartbeats`) ou de la tâche (`job_…`) |
| `tenantId` | quand connu | espace du propriétaire concerné (tâches lancées depuis l'écran) |
| `durationMs` | fins de requête ou de passage | durée en millisecondes |
| `method`, `path`, `status` | journal d'accès | méthode, chemin **sans paramètres de requête**, code HTTP |
| `err` | erreurs | `{ name, message, stack }`, pile limitée à 12 lignes |

Exemple :

```json
{"level":"info","time":"2026-12-10T08:30:00.412Z","msg":"requête","requestId":"req_1f0c2a9b7d3e4a5b6c7d","durationMs":14,"method":"GET","path":"/api/jobs","status":200}
{"level":"error","time":"2026-12-10T08:31:10.001Z","msg":"passage en échec","job":"scheduler","jobId":"hb_3f15cc6aa597491996b2","durationMs":812,"err":{"name":"Error","message":"…","stack":"…"}}
```

Le contexte (`requestId`, `job`, `jobId`, `tenantId`) suit tout l'appel asynchrone : un ancien `console.error("[planificateur]", …)` placé dans un service porte donc, lui aussi, le `requestId` ou le `jobId` en cours. Au démarrage, `console.log/info/warn/error/debug` sont reroutés vers ce format (`installStructuredConsole`) : plus aucune ligne de texte libre venant de l'application. Les messages propres à Next.js (« Ready in… ») restent en texte.

**Niveau** : variable `LOG_LEVEL` (`debug`, `info`, `warn`, `error` ; défaut `info`). Une valeur vide ou inconnue revient à `info`.

**Données personnelles** : le message et chaque champ passent par le masquage de `src/lib/privacy/pii.ts` (e-mails, téléphones, IBAN, cartes, secrets, clés d'identité du voyageur). `LOG_PII_MASKING=off` le désactive, pour le débogage local seulement.

### Identifiant de requête

Le proxy (`src/proxy.ts`) accepte l'en-tête `x-request-id` s'il est raisonnable (8 à 128 caractères parmi `A-Za-z0-9._:-`), sinon en génère un (`req_` + 20 caractères hexadécimaux). Il le transmet aux pages, actions serveur et routes, et le **renvoie dans l'en-tête de toute réponse**, refus compris. Les routes API sont enveloppées par `withRequestLog` (`src/lib/observability/request-log.ts`) : une ligne d'accès par requête. Les erreurs de pages et d'actions serveur sont journalisées par `onRequestError` (`src/instrumentation.ts`) avec le même `requestId`. Pour retrouver un incident vu par un utilisateur : lui demander (ou lire dans l'outil de développement du navigateur) l'en-tête `x-request-id` de la réponse, puis chercher cette valeur dans les journaux.

### Les lire dans Coolify

1. Application NuitSignal → **Logs** : flux en direct. Zone de recherche : taper `"level":"error"` pour les erreurs, `"requestId":"req_…"` pour une requête, `"job":"scheduler"` pour une tâche.
2. Sur le serveur, avec `jq` : `docker logs <conteneur> 2>&1 | jq -c 'select(.level=="error")'`, ou `… | jq -c 'select(.requestId=="req_…")'`, ou `… | jq -c 'select(.durationMs > 2000)'` pour les passages lents.
3. Coolify garde les journaux selon la rotation Docker du serveur (par défaut, ceux du conteneur courant) : en cas d'incident, les copier avant de redéployer.

## 2. Battement de cœur des tâches planifiées

Chaque passage laisse une ligne dans `job_heartbeats` (migration 0047) : début, fin, durée, statut (`OK`, `ERROR`, `RUNNING`), résumé chiffré, erreur masquée et tronquée à 500 caractères. Code : `src/lib/observability/heartbeat.ts` (`trackJob`). Conservation 35 jours (purge toutes les 6 h).

| Tâche (`job`) | Rôle | Cadence attendue |
|---|---|---|
| `scheduler` | lectures et revues de chaque logement (`runDue`) | 15 min |
| `execution-watch` | détection des actions bloquées (alertes d'exécution, US-094) | `EXECUTION_WATCH_MINUTES` (5 par défaut) |
| `execution-notify` | relances d'e-mail des alertes d'exécution | idem |
| `execution-drift` | relecture PriceLabs (dérive) | idem |
| `llm-sync` | contrôle horaire du registre des modèles (ne synchronise que si la dernière passe est ancienne) | 1 h ; désactivée si `LLM_SYNC_INTERVAL_HOURS=0` |
| `ops-watch` | surveillance d'exploitation (alertes, purge) ; sert aussi de mesure de disponibilité | 5 min |

**Retard** : une tâche est « en retard » quand son dernier passage **réussi** a plus de 2 cadences. Un passage en cours (moins d'une heure) prouve qu'elle tourne. Après un démarrage du serveur, le décompte repart du démarrage. Une tâche désactivée n'est jamais en retard. Les passages restés « en cours » d'un processus disparu sont clos en erreur au démarrage suivant.

## 3. `/api/health` et `/api/health/live`

### `/api/health` (prêt et sain), ouvert sans session

Réponse (la CI Preview lit `status` et `commit`, le `HEALTHCHECK` Docker lit seulement le code HTTP) :

```json
{
  "status": "ok", "tenantIsolation": "available", "commit": "abc123…",
  "database": "ok",
  "migrations": { "upToDate": true, "applied": 47, "expected": 47 },
  "summary": {
    "level": "ok",
    "jobs": [{ "name": "scheduler", "state": "ok", "everySeconds": 900, "lastOkAgeSeconds": 312, "lateBySeconds": 0 }],
    "ingestionQueue": { "pending": 0, "abandoned": 0 },
    "integrations": { "superhote": { "failingProperties": 0 }, "pricelabs": { "failingProperties": 0 } },
    "openAlerts": 0
  }
}
```

- **Compatibilité** : `status`, `tenantIsolation`, `commit` et les codes HTTP sont inchangés. 503 uniquement si la base est injoignable ou si l'isolation exigée (`TENANT_RLS=on`) manque.
- **Un retard de tâche ou une alerte ne change pas le code HTTP** : un conteneur « unhealthy » est retiré de Traefik, ce qui couperait tout le site pour un problème partiel. `summary.level` (`ok`, `warning`, `critical`) le dit, et les alertes d'exploitation préviennent l'exploitant.
- `state` d'une tâche : `ok`, `running`, `waiting` (aucun passage depuis le démarrage), `late`, `disabled`.
- **Compteurs seulement** : aucun nom de propriétaire ou de logement, aucun message d'erreur, aucun secret. « Intégration en échec répété » = logements dont la dernière lecture est en échec avec au moins 3 échecs consécutifs.
- Rapide : le résumé est mis en cache 5 secondes par processus (quelques requêtes agrégées sinon). Si le résumé échoue, `summary` vaut `null` et le code reste 200.

### `/api/health/live` (processus vivant)

`{"status":"alive"}`, code 200, sans base ni appel. À utiliser pour une sonde externe (Uptime Kuma, sonde du fournisseur du VPS) : elle ne dépend pas de la base. Comme `/api/health`, elle reste ouverte sans mot de passe sur une Preview protégée.

### HEALTHCHECK Docker

**Inchangé** (`/api/health`) : c'est la bonne sonde de *disponibilité* pour Coolify, qui ne bascule le trafic vers un nouveau déploiement qu'une fois les migrations passées et la base joignable. `/api/health/live` ne conviendrait pas à ce rôle (elle répond avant les migrations).

## 4. Alertes d'exploitation

Pour l'exploitant (adresses de `LLM_ADMIN_EMAILS`), table `platform_alerts` (sans propriétaire). **Une seule alerte ouverte par clé** (index unique), **résolue automatiquement** au retour à la normale. Évaluées toutes les 5 minutes par `ops-watch` (`src/lib/observability/ops-watch.ts`, règles pures dans `ops-rules.ts`).

| Clé | Déclenchement | Résolution | Gravité |
|---|---|---|---|
| `job:<tâche>` | plus de 2 cadences sans passage réussi | un passage réussi (ou tâche désactivée) | critique pour `scheduler` et `execution-watch`, sinon à surveiller |
| `ingestion-queue` | 20 livraisons SuperHote en échec ou interrompues ou plus (tous propriétaires) | 10 ou moins | à surveiller |
| `integration:superhote` / `integration:pricelabs` | au moins 2 logements avec 3 lectures consécutives en échec | moins de 2 logements | critique |
| `http-5xx` | 10 erreurs serveur 5xx en 5 minutes sur l'instance | 2 ou moins dans la fenêtre | critique |

Seuils en constantes (`OPS_THRESHOLDS`, `OPS_MAIL`), pas en variables d'environnement : calibrés pour un VPS à un exploitant. Le compteur de 5xx est en mémoire du processus (exceptions vues par `onRequestError` et réponses 5xx des routes API) : un redémarrage le remet à zéro.

**E-mail** (Resend, gabarit responsive `src/lib/email/templates/ops-alert.ts`, bouton vers l'écran de santé) : un e-mail par exploitant à l'ouverture, **un rappel par jour au plus** (3 rappels maximum), pas de nouvel e-mail si la même clé a été notifiée il y a moins d'une heure (alerte qui clignote), **6 e-mails par heure au plus** toutes clés confondues (les suivants partent dès que la place se libère), 5 tentatives au plus si Resend refuse. **Sans Resend** (`RESEND_API_KEY` ou `EMAIL_FROM` absent) ou sans adresse dans `LLM_ADMIN_EMAILS`, rien n'est tenté : l'alerte reste visible dans Paramètres › Santé de la plateforme (l'écran le dit).

**Limite connue** : si tout le processus tombe, rien ne peut alerter depuis le processus lui-même. Brancher une sonde extérieure sur `/api/health/live` (et les notifications de Coolify sur l'état du conteneur).

## 5. Écran « Santé de la plateforme »

`/parametres/sante`, dans le menu **Paramètres**, visible de l'exploitant seulement ; un autre compte qui ouvre l'adresse voit un refus expliqué. Réservé à l'ordinateur (hors mode poche, comme les autres écrans de Paramètres). Lecture seule : état des 6 tâches, alertes ouvertes (et dernières résolues), résumé santé, disponibilité sur 7 et 30 jours, seuils.

## 6. SLO : ce qui est mesuré

Objectif du blueprint : **99,5 %** de disponibilité (soit 3 h 36 d'indisponibilité tolérées par 30 jours, 50 minutes par 7 jours).

Mesure : la surveillance d'exploitation (`ops-watch`) bat toutes les 5 minutes. La période est découpée en créneaux de 10 minutes ; un créneau est « disponible » s'il contient au moins un battement réussi. Disponibilité = créneaux disponibles / créneaux écoulés, **depuis le premier battement enregistré** (une période plus courte que la fenêtre est affichée comme telle). Moins de 2 h de mesure : l'écran affiche « Mesure en cours » plutôt qu'un pourcentage.

Ce que cette mesure ne voit pas : une coupure **devant** le serveur (réseau du VPS, Traefik, DNS), un serveur éteint avant le premier battement, une application qui répond mal sans planter. C'est une mesure interne ; la mesure de référence reste une sonde extérieure sur `/api/health/live`. Coupures de moins de 10 minutes : invisibles par construction.

## 7. Retrouver le code

| Sujet | Fichier |
|---|---|
| Journaux, contexte, console JSON | `src/lib/observability/logger.ts` |
| Identifiant de requête | `src/lib/observability/request-id.ts`, `src/proxy.ts` |
| Journal d'accès des routes API | `src/lib/observability/request-log.ts` |
| Battements, disponibilité | `src/lib/observability/heartbeat.ts`, `jobs.ts` (calcul du retard, pur), `catalog.ts` |
| Instantané, règles, surveillance | `snapshot.ts`, `ops-rules.ts`, `ops-watch.ts` |
| Alertes et e-mail | `src/lib/services/platform-alerts.ts`, `src/lib/email/templates/ops-alert.ts` |
| Santé | `src/app/api/health/route.ts`, `src/app/api/health/live/route.ts`, `src/lib/observability/health.ts`, `src/app/(app)/parametres/sante/page.tsx` |
| Démarrage et erreurs Next | `src/instrumentation.ts`, `src/instrumentation-node.ts` |
