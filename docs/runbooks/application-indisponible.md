# Application indisponible ou qui redémarre en boucle

> **Gravité par défaut : G1.** Alerte liée : `http-5xx` (erreurs serveur 5xx en rafale). Les autres signaux (site muet, conteneur qui redémarre) ne viennent **pas** de l'application : ils viennent de Coolify, d'une sonde extérieure ou d'un propriétaire.
> Voir aussi : [base-de-donnees-indisponible.md](base-de-donnees-indisponible.md) si `/api/health` répond 503 pour cause de base ; [restauration-sauvegarde.md](restauration-sauvegarde.md) si les données sont en cause.

## Symptômes et détection

| Ce qu'on voit | Où |
|---|---|
| Le domaine répond 502 / 503 / ne répond pas | navigateur, sonde extérieure sur `/api/health/live` (à installer, voir « Manques constatés »), propriétaire qui écrit |
| Conteneur `app` « unhealthy », « Restarting » ou « Exited » | Coolify (état et notifications du service), `docker ps -a` |
| `GET /api/health` répond **503** (`{"status":"degraded"}`) | santé : base injoignable, migrations non appliquées au démarrage, ou isolation exigée (`TENANT_RLS=on`) absente (`{"status":"degraded","tenantIsolation":"…"}`) |
| `GET /api/health` répond 200 mais `summary.level` vaut `warning` ou `critical` | l'application tourne ; une alerte d'exploitation est ouverte : voir l'écran Santé |
| Alerte d'exploitation **« Erreurs serveur 5xx en rafale »** (clé `http-5xx`) | e-mail à l'exploitante, écran **Paramètres › Santé de la plateforme**. Ouverte à **10 erreurs 5xx en 5 minutes**, résolue à 2 ou moins ; le compteur est **en mémoire du processus** (un redémarrage le remet à zéro). |
| Ligne de journal `"msg":"erreur serveur"` (niveau `error`, avec `requestId`, `routePath`, `err`) | Coolify → Logs, recherche `"level":"error"` |
| Ligne `"msg":"requête"` avec `"status":500` (ou 5xx) | journal d'accès des routes API |
| Ligne `[démarrage] migrations en échec` (champ `msg`, niveau `error`) | journal, juste après `"msg":"démarrage du serveur"` : le serveur web répond mais **aucune tâche planifiée n'a démarré** et `/api/health` répond 503 |

Un `HEALTHCHECK` Docker interroge `/api/health` toutes les 30 s (délai 5 s, 40 s de grâce, 5 échecs consécutifs pour passer « unhealthy »). Un retard de tâche ou une alerte ne fait **pas** passer la santé en 503, exprès : un conteneur « unhealthy » est retiré du proxy et couperait tout le site pour un problème partiel.

## Diagnostic pas à pas

Ne rien modifier avant d'avoir copié les journaux : un redéploiement les perd (`docs/observabilite.md`, §1).

1. **Le VPS est-il vivant ?** `ssh` impossible = problème hébergeur ou réseau, pas NuitSignal : console et état du VPS chez l'hébergeur, puis voir « Mitigation ».
2. **État des conteneurs** :
   ```sh
   docker ps -a --format 'table {{.Names}}\t{{.Status}}\t{{.RunningFor}}' | grep -E 'app-|db-|coolify-proxy'
   docker inspect -f 'redémarrages={{.RestartCount}} oom={{.State.OOMKilled}} code={{.State.ExitCode}} démarré={{.State.StartedAt}}' "$APP"
   docker inspect -f '{{.State.Health.Status}}' "$APP"        # healthy | unhealthy | starting
   ```
   `oom=true` : le conteneur a été tué faute de mémoire. `redémarrages` qui monte vite : boucle de redémarrage. Si `coolify-proxy` (nom habituel du proxy Traefik de Coolify) est arrêté, tous les sites du VPS sont coupés.
3. **Ressources du serveur** :
   ```sh
   df -h /var/lib/docker /          # disque : à 100 %, voir base-de-donnees-indisponible.md
   free -h && uptime
   docker stats --no-stream
   ```
4. **Le processus répond-il, et la base ?** Depuis le VPS, dans le conteneur (l'image n'a pas `curl`) :
   ```sh
   docker exec "$APP" node -e "fetch('http://127.0.0.1:3000/api/health/live').then(r=>r.text()).then(console.log)"
   docker exec "$APP" node -e "fetch('http://127.0.0.1:3000/api/health').then(async r=>console.log(r.status, await r.text()))"
   docker exec "$DB" pg_isready -U nuitsignal -d nuitsignal
   ```
   `live` répond mais `health` 503 : le processus est vivant, c'est la base ou les migrations.
5. **Journaux de démarrage et d'erreur** (une seule fois, copiés dans un fichier) :
   ```sh
   docker logs --since 1h "$APP" > /tmp/app-$(date +%Y%m%d-%H%M).log 2>&1
   jq -c 'select(.level=="error" or .level=="warn") | {time,msg,job,requestId,err:.err.message}' /tmp/app-*.log | tail -50
   grep -m3 '"démarrage du serveur"' /tmp/app-*.log                       # commit déployé et heure de chaque démarrage
   ```
   Causes que ces lignes montrent : `migrations en échec` (schéma ou base), erreur au premier import (variable d'environnement), `Error: connect ECONNREFUSED` ou `password authentication failed` (base ou `DATABASE_URL`), `JavaScript heap out of memory` (mémoire).
6. **Un déploiement récent ?** Coolify → **Deployments** : heure et commit du dernier déploiement, et son résultat. Comparer au commit publié par `/api/health` (`"commit"`) et à l'heure du début de l'incident.
7. **Quelle part du site ?** Le site entier muet = conteneur ou proxy. Quelques routes en 5xx = erreur applicative : regrouper par chemin :
   ```sh
   docker logs --since 30m "$APP" 2>&1 | jq -r 'select(.msg=="erreur serveur") | .routePath' | sort | uniq -c | sort -rn | head
   ```
8. **Migrations** : le nombre de migrations appliquées doit égaler celui du dépôt (l'écran Santé l'affiche : « Migrations ») :
   ```sh
   docker exec -i "$DB" psql -U nuitsignal -d nuitsignal -c "select count(*) as appliquees from drizzle.__drizzle_migrations"
   ```

## Mitigation

Du moins au plus intrusif ; s'arrêter dès que le service est revenu.

1. **Redémarrer** le conteneur : Coolify → service → **Restart**, ou `docker restart "$APP"`. Efface le compteur de 5xx et relance toutes les tâches (première passe du planificateur 20 s après le démarrage). À faire d'abord si la base était indisponible au démarrage : le résultat des migrations est mémorisé pour la durée du processus et un échec n'est pas retenté (voir « Manques constatés »).
2. **Mémoire** (`oom=true`) : réduire la charge avant de relancer : dans Coolify → **Environment Variables**, `JOBS_MAX_CONCURRENCY` (défaut 2, de 1 à 20) à `1`, puis **Redeploy**. Si la mémoire du VPS est en cause, la remonter chez l'hébergeur.
3. **Déploiement fautif** : Coolify → **Deployments** → redéployer le déploiement précédent qui fonctionnait. Attention : les migrations ne se défont pas ; un retour en arrière laisse le schéma à son niveau récent. Le retour en arrière est sûr dans la mesure où le suivi des migrations de Drizzle n'applique que les migrations **manquantes** : un redéploiement de l'ancienne version ne rejoue pas celles déjà passées. Le risque est ailleurs : l'ancien code face à un schéma plus récent (colonne supprimée ou renommée, contrainte ajoutée). C'est sans danger si la migration ajoutait seulement des colonnes ou des tables ; dans le doute, ne pas revenir en arrière sur un déploiement qui a migré sans comparer avec `drizzle/` (`ls drizzle | tail`), ou restaurer ([restauration-sauvegarde.md](restauration-sauvegarde.md)).
4. **Une variable d'environnement fautive** (modifiée juste avant l'incident) : la remettre à sa valeur précédente (la noter avant toute modification, dans le gestionnaire de mots de passe), **Redeploy**. Ne pas laisser une variable vide si elle n'a pas de défaut dans `docker-compose.yml` : la rétablir ou la retirer.
5. **Une route précise en 5xx en boucle** (un robot, un propriétaire) : repérer son `requestId` puis le chemin dans le journal ; si le déclencheur est une intégration, couper l'intégration (drapeau ou coupe-circuit, voir [superhote-degrade.md](superhote-degrade.md) et [pricelabs-ecriture-en-echec.md](pricelabs-ecriture-en-echec.md)) plutôt que l'application.
6. **Le VPS ou le proxy est en cause** : redémarrer le proxy depuis Coolify (Servers → Proxy → Restart), ou le VPS chez l'hébergeur ; la base est sur un volume Docker (`nuitsignal-db`) qui survit au redémarrage.
7. **Rien ne marche et les données sont suspectes** : ne pas redémarrer en boucle ; passer à [restauration-sauvegarde.md](restauration-sauvegarde.md) (RTO 8 h).

## Retour à la normale et vérification

1. `curl -s https://<domaine>/api/health` : `"status":"ok"`, `"database":"ok"`, `summary.level` à `ok` (la valeur peut rester à `warning` ou `critical` quelques minutes : les alertes ouvertes se résolvent au passage suivant de la surveillance, toutes les 5 minutes).
2. Écran **Santé de la plateforme** : les 6 tâches passent « À l'heure » (le décompte du retard repart du démarrage ; premières passes : `execution-watch` 10 s, `ops-watch` 15 s, `scheduler` 20 s, `llm-sync` 45 s après le démarrage) ; migrations « à jour ».
3. Alertes d'exploitation résolues d'elles-mêmes (`platform_alerts`, statut `RESOLVED`) :
   ```sql
   select dedupe_key, severity, status, opened_at, resolved_at, resolution from platform_alerts order by opened_at desc limit 10;
   ```
4. Une connexion de test (propre compte), l'écran **Tableau de bord** et un logement s'ouvrent.
5. Les passages manqués se rattrapent seuls : `scheduler` relit tout logement dont l'échéance est passée (`next_prices_at`, `next_reservations_at`, `next_review_at`) ; rien à rejouer à la main. Les webhooks SuperHote reçus pendant l'arrêt ont été renvoyés par SuperHote (1 puis 5 minutes) ou seront rattrapés par la prochaine lecture planifiée (réconciliation).
6. Mesurer : durée de l'indisponibilité (de T0 à maintenant) à rapporter au budget de 3 h 36 par 30 jours ; l'écran Santé affiche la disponibilité mesurée (limite : créneaux de 10 minutes, coupure devant le serveur non vue).

## Communication

- **Tout le site indisponible plus de 30 minutes** : e-mail à tous les propriétaires d'un espace (titulaires de rôle `OWNER`) :
  ```sql
  select t.name as espace, u.email from users u join tenants t on t.id = u.tenant_id where u.role = 'OWNER' order by t.name;
  ```
  Message type : « Le service NuitSignal a été indisponible de <heure> à <heure>. Vos données ne sont pas perdues ; les lectures SuperHote et PriceLabs se sont remises à jour. Aucune action n'a été écrite chez PriceLabs pendant l'arrêt. Nous vous tiendrons informé de la cause. » (À adapter : ne jamais affirmer ce qui n'est pas vérifié, notamment « aucune perte de données ».)
- **Indisponibilité courte (moins de 30 minutes)** : pas de message systématique ; répondre aux propriétaires qui écrivent.
- **Données perdues ou restaurées** : ajouter la perte réelle (RPO réalisé) et la liste de ce qui est à refaire (voir [restauration-sauvegarde.md](restauration-sauvegarde.md)).

## Post-mortem

Dans les 5 jours, avec [modele-post-mortem.md](modele-post-mortem.md). Points propres à cette situation : cause du démarrage en échec (commit, variable, mémoire, disque) ; combien de temps entre le début réel et la détection (l'alerte e-mail n'existe pas si tout le processus est tombé) ; temps consommé sur le budget du SLO ; faut-il une sonde extérieure, une limite de mémoire ou une alerte supplémentaire.

## Manques constatés

- **Aucune alerte quand le processus entier tombe** : les alertes d'exploitation partent du processus lui-même (`docs/observabilite.md`, « Limite connue »). Il faut une sonde extérieure sur `/api/health/live` et les notifications de Coolify sur l'état du conteneur ; aucune n'est configurée par le dépôt.
- **Une boucle de redémarrage échappe aux alertes d'exploitation** : le compteur de 5xx est remis à zéro à chaque démarrage et le calcul du retard des tâches repart du démarrage ; seules les notifications Coolify ou une sonde extérieure la voient.
- **`ensureMigrated` n'est pas retenté** : si la base est indisponible au démarrage, `/api/health` répond 503 et les tâches planifiées ne démarrent pas jusqu'au prochain redémarrage du processus, même une fois la base revenue (`src/db/index.ts`, `src/instrumentation-node.ts`).
- Pas de limite de mémoire déclarée sur le conteneur `app` (`docker-compose.yml`).
