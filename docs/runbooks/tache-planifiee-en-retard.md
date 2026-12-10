# Tâche planifiée en retard

> **Gravité par défaut : G2** pour une tâche critique (`scheduler`, `execution-watch`), **G3** pour les autres. Alertes liées : `job:scheduler`, `job:execution-watch` (critiques), `job:execution-notify`, `job:execution-drift`, `job:llm-sync`, `job:ops-watch` (à surveiller). Type `JOB_LATE`.
> Une tâche en retard ne change **pas** le code HTTP de `/api/health` (un conteneur « unhealthy » serait retiré du proxy et couperait tout le site) : seul `summary.level` le dit.

## Symptômes et détection

Les 6 tâches planifiées du processus `app` (chacune laisse un battement dans `job_heartbeats` à chaque passage) :

| Tâche (`job`) | Rôle | Cadence | Critique |
|---|---|---|---|
| `scheduler` | lectures SuperHote et PriceLabs, revues, expiration des promotions, logement par logement | 15 min | oui |
| `execution-watch` | détection des actions bloquées (`STUCK`, `STUCK_WRITE`), fermeture automatique des alertes d'exécution (base seule, aucun appel réseau) | `EXECUTION_WATCH_MINUTES` (5 par défaut, de 1 à 7) | oui |
| `execution-notify` | relances d'e-mail des alertes d'exécution (Resend) | idem | non |
| `execution-drift` | relecture PriceLabs des écritures déjà faites (dérive) | idem | non |
| `llm-sync` | contrôle horaire du registre des modèles (ne synchronise que si la dernière passe est ancienne) | 1 h ; **désactivée** si `LLM_SYNC_INTERVAL_HOURS=0` (jamais en retard) | non |
| `ops-watch` | surveillance d'exploitation : ouvre et résout les alertes, envoie leurs e-mails, purge les battements de plus de 35 jours ; **sert aussi de mesure de disponibilité** | 5 min | non |

**Règle de retard** : « en retard » = dernier passage **réussi** vieux de **plus de 2 cadences**. Un passage en cours depuis moins d'une heure prouve que la tâche tourne. Après un démarrage du serveur, le décompte repart du démarrage.

| Ce qu'on voit | Où |
|---|---|
| Alerte **« Tâche planifiée en retard : <nom de la tâche> »** | e-mail à l'exploitante (un par alerte, rappel quotidien, 6 par heure au plus) ; écran **Paramètres › Santé de la plateforme** (alertes ouvertes) |
| Carte de la tâche en **« En retard »**, avec « Dernier passage réussi », « Retard » et, le cas échéant, « Erreur » | écran Santé, section **Tâches planifiées** |
| `/api/health` : `summary.level` `critical` (tâche critique en retard) ou `warning` | santé publique |
| Journal `"msg":"passage en échec"` (niveau `error`, champs `job`, `jobId`, `durationMs`, `err`) | Coolify → Logs |
| Journal `"msg":"passage terminé"` (niveau `info`) avec `durationMs` et `result` | une ligne par passage réussi : leur absence prolongée = tâche à l'arrêt |
| Journal `"msg":"battement non enregistré"` / `"fin de battement non enregistrée"` | la base refuse les écritures de battement : [base-de-donnees-indisponible.md](base-de-donnees-indisponible.md) |
| Journal `"msg":"surveillance d'exploitation en échec"` | `ops-watch` lui-même |

## Diagnostic pas à pas

1. **La tâche tourne-t-elle, et depuis quand n'a-t-elle plus réussi ?**
   ```sql
   select job,
          count(*) filter (where status = 'OK') as ok,
          count(*) filter (where status = 'ERROR') as erreurs,
          count(*) filter (where status = 'RUNNING') as en_cours,
          max(finished_at) filter (where status = 'OK') as dernier_ok,
          max(started_at) as dernier_debut
   from job_heartbeats where started_at > now() - interval '3 hours' group by job order by job;
   ```
   - `dernier_debut` récent mais `dernier_ok` ancien : la tâche **tourne et échoue** : voir 2.
   - `dernier_debut` ancien aussi : la tâche **ne démarre plus** : processus arrêté, redémarré en boucle ([application-indisponible.md](application-indisponible.md)), ou minuterie perdue.
   - `en_cours` > 0 avec un début vieux de plus d'une heure : passage mort (plantage) ; il ne protège plus la tâche du retard.
2. **Pourquoi échoue-t-elle ?**
   ```sql
   select job, started_at, duration_ms, left(error, 200) as erreur from job_heartbeats
   where status = 'ERROR' and started_at > now() - interval '24 hours' order by started_at desc limit 15;
   ```
   et dans les journaux (le champ `job` identifie la tâche, `jobId` le passage `hb_…` retrouvable dans `job_heartbeats.id`) :
   ```sh
   docker logs --since 3h "$APP" 2>&1 | jq -c 'select(.job=="<tâche>" and (.level=="error" or .msg=="passage en échec")) | {time,msg,jobId,durationMs,err:.err.message}' | tail -20
   docker logs --since 3h "$APP" 2>&1 | jq -c 'select(.job=="<tâche>" and .msg=="passage terminé") | {time,durationMs,result}' | tail -5
   ```
3. **Causes selon la tâche** :
   - **`scheduler`** : erreur par logement (`[planificateur]` suivi de l'identifiant du logement : une erreur sur un logement n'arrête pas les autres), lecture PriceLabs ou SuperHote qui échoue (ne fait **pas** échouer le passage, voir [superhote-degrade.md](superhote-degrade.md) et [pricelabs-lecture-degradee.md](pricelabs-lecture-degradee.md)), passage très long (beaucoup de logements : un passage en cours moins d'une heure compte comme vivant), base lente. Le verrou est local au processus (un seul passage à la fois).
   - **`execution-watch`** : base seule ; en retard = base indisponible, ou processus arrêté.
   - **`execution-notify`** : Resend lent ou refusant ([resend-en-panne.md](resend-en-panne.md)) ; budget de 90 s par passage.
   - **`execution-drift`** : PriceLabs lent ou en panne ([pricelabs-lecture-degradee.md](pricelabs-lecture-degradee.md)) ; une relecture impossible ouvre une alerte `UNREADABLE`, elle ne fait pas échouer le passage ; budget de 90 s.
   - **`llm-sync`** : registre des modèles injoignable ([fournisseur-llm-en-panne.md](fournisseur-llm-en-panne.md)) : `select started_at, ok, left(stats::text, 200) from llm_sync_runs order by started_at desc limit 5;`.
   - **`ops-watch`** : base, ou erreur de règle ; si elle ne tourne plus, plus aucune alerte d'exploitation ne s'ouvre (voir « Manques constatés »).
4. **Les tâches lancées depuis l'écran** (revue, lecture, rapport, import de relevé) sont une autre famille (`background_jobs`), pas les tâches planifiées ci-dessus :
   ```sql
   select type, status, left(label, 60) as tache, attempts, heartbeat_at, step_at, left(message, 100) as message
   from background_jobs where status in ('QUEUED', 'RUNNING') order by created_at;
   ```
   Une tâche déclarée en échec après `JOBS_TIMEOUT_SECONDS` (300 par défaut) sans changement d'étape ; `JOBS_MAX_CONCURRENCY` (2 par défaut) tâches à la fois sur tout le serveur : les autres attendent.
5. **Ressources** : `docker stats --no-stream`, `df -h` (un serveur saturé en mémoire ou en disque retarde tout).

## Mitigation

1. **Redémarrer `app`** (Coolify → Restart, ou `docker restart "$APP"`) : relance toutes les minuteries (premiers passages à 10 s, 12 s, 15 s, 20 s et 45 s après le démarrage), libère les verrous en mémoire, et ferme en erreur les passages restés « en cours ». C'est la mitigation de la plupart des retards sans erreur. **Le décompte du retard repart du démarrage** : un retard qui disparaît après un redémarrage n'est pas la preuve que la cause est levée.
2. **Cause côté base ou ressources** : traiter d'abord ([base-de-donnees-indisponible.md](base-de-donnees-indisponible.md)).
3. **Passage du `scheduler` trop long ou en échec constant** : réduire la charge pendant la correction. **Paramètres › Compte & sécurité › Fonctions activées** : couper **« Lectures planifiées des intégrations »** (`sync.scheduled`) et/ou **« Revue quotidienne automatique »** (`review.scheduled`) à l'échelle de l'espace ou du logement fautif (l'échéance reste due, rien n'est perdu). Les alertes d'exécution ne passent pas par le planificateur : couper ces drapeaux ne les retarde pas.
4. **`llm-sync` en échec chronique** : désactiver le contrôle avec `LLM_SYNC_INTERVAL_HOURS=0` (Coolify → Environment Variables, puis Redeploy) : la tâche est « Désactivée » et n'est jamais en retard ; le registre des prix de modèles n'est plus mis à jour (voir [fournisseur-llm-en-panne.md](fournisseur-llm-en-panne.md)).
5. **Détection d'exécution trop lente** : `EXECUTION_WATCH_MINUTES` de 1 à 7 (5 par défaut) règle `execution-watch`, `execution-notify` et `execution-drift` ensemble ; au-delà de 7, le délai de 15 minutes du blueprint n'est plus tenu. Lue au démarrage.
6. **Une tâche de l'écran bloquée** (`background_jobs`) : elle se déclare en échec seule après `JOBS_TIMEOUT_SECONDS` ; l'augmenter (jusqu'à 86 400) si des tâches saines sont arrêtées à tort, ou la relancer depuis l'écran. Ne pas supprimer ses lignes.
7. **Il n'y a pas de commande pour lancer une tâche planifiée à la main** : seul le redémarrage les relance ; une lecture se relance depuis l'onglet du logement (**Relire SuperHote maintenant**, **Relire PriceLabs maintenant**).

## Retour à la normale et vérification

1. Après la mitigation, attendre **2 cadences** (30 min pour `scheduler`, 10 min pour `execution-*` et `ops-watch`, 2 h pour `llm-sync`) puis vérifier que `dernier_ok` avance (requête du § 1) : c'est la preuve que la cause est levée, pas l'absence de retard juste après un démarrage.
2. Carte de la tâche à **« À l'heure »** dans l'écran Santé ; l'alerte `job:*` se résout seule au passage suivant de `ops-watch` (5 minutes) : ligne de résolution « La tâche a de nouveau un passage réussi. » (ou « La tâche est désactivée par la configuration. »).
   ```sql
   select dedupe_key, severity, status, opened_at, resolved_at, resolution from platform_alerts where dedupe_key like 'job:%' order by opened_at desc limit 10;
   ```
3. `/api/health` : `summary.level` redevient `ok` (cache de 5 secondes).
4. Si des drapeaux ont été coupés : les **réactiver**, puis vérifier que les échéances dues se rattrapent (`select count(*) from properties where next_prices_at < now() or next_reservations_at < now();` doit redescendre au fil des passages).
5. Si `LLM_SYNC_INTERVAL_HOURS` a été mis à 0 : décider quand le remettre à sa valeur (24 par défaut) ; noter la décision.

## Communication

Pas de message aux propriétaires pour un retard G3 sans effet visible. Pour `scheduler` ou `execution-watch` en retard de plus de 2 h :
- les lectures et revues sont en retard (données périmées) : prévenir les propriétaires dont les logements sont concernés, avec l'heure de la dernière lecture réussie ;
- la détection des écritures bloquées ou en dérive est suspendue : si des écritures PriceLabs ont eu lieu pendant ce temps, les vérifier à la main ([pricelabs-ecriture-en-echec.md](pricelabs-ecriture-en-echec.md)).
```sql
select t.name as espace, count(*) as logements_en_retard
from properties p join tenants t on t.id = p.tenant_id
where not p.is_demo and (p.next_prices_at < now() - interval '2 hours' or p.next_reservations_at < now() - interval '2 hours')
group by 1 order by 2 desc;
```

## Post-mortem

[modele-post-mortem.md](modele-post-mortem.md) si une tâche critique est restée en retard plus de 2 h. Propre à cette situation : cause du retard ; temps entre le début réel et l'alerte (la règle des 2 cadences ajoute un délai : 30 min pour `scheduler`, 10 min pour les autres) ; conséquences sur les données et sur la détection d'écritures bloquées.

## Manques constatés

- **Un passage du `scheduler` bloqué est invisible** : `runDue` rend la main immédiatement quand un passage est déjà en cours (verrou local) et ce retour immédiat est enregistré comme un passage **réussi** : un passage vraiment bloqué, après 15 min, n'est pas vu comme un retard. Seul un passage long qui se termine en erreur, ou un redémarrage, le montre.
- **`ops-watch` en retard ne peut pas s'alerter lui-même** : l'alerte `job:ops-watch` n'est levée que par un passage de `ops-watch`. S'il ne tourne plus, seul l'écran Santé (carte « En retard », s'il est consulté) et la sonde extérieure le montrent.
- **Aucun lancement manuel** d'une tâche planifiée (ni commande, ni bouton) : le redémarrage est le seul moyen de les relancer.
- **Un redémarrage remet le décompte du retard à zéro** : une boucle de redémarrage masque les retards (voir [application-indisponible.md](application-indisponible.md)).
