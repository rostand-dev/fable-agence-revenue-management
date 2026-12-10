# SuperHote dégradé : API en panne, webhook muet, données incohérentes

> **Gravité par défaut : G2** (lectures et webhooks), **G3** pour la seule file d'ingestion qui grossit. SuperHote est en **lecture seule** pour NuitSignal : aucune écriture vers SuperHote, donc aucun risque de prix ou de réservation erronés envoyés à l'extérieur ; le risque est de **décider sur des réservations périmées**.
> Alertes liées : `integration:superhote` (critique : SuperHote en échec répété sur plusieurs logements) et `ingestion-queue` (à surveiller : la file des livraisons en échec grossit).
> Voir aussi : [fuite-de-secret.md](fuite-de-secret.md) si un jeton SuperHote ou un secret de webhook est exposé.

## Symptômes et détection

| Ce qu'on voit | Où |
|---|---|
| Alerte d'exploitation **« SuperHote en échec répété sur plusieurs logements »** (clé `integration:superhote`) | e-mail à l'exploitante, écran **Paramètres › Santé de la plateforme**. Ouverte quand **2 logements ou plus** ont **3 lectures consécutives en échec** (délais de 15 min, 30 min, 1 h : environ 1 h 45 d'échec) ; les logements de démonstration ne comptent pas. Résumé : ligne « Intégrations en échec répété ». |
| Alerte **« La file des erreurs d'ingestion grossit »** (clé `ingestion-queue`) | idem ; ouverte à **20 livraisons** en échec ou interrompues (tous propriétaires), résolue à 10 ou moins ; le détail donne aussi le nombre d'abandonnées |
| `/api/health` : `summary.level` à `critical` (alerte `integration:*`) ou `warning` (file) | santé publique, sans détail |
| Un seul logement en échec | pas d'alerte d'exploitation (relève de son propriétaire) : écran **Intégrations › Erreurs d'ingestion**, section « Lectures planifiées en échec » (propriétaire concerné) et onglet SuperHote du logement |
| Un webhook qui ne reçoit plus rien | onglet **SuperHote** du logement (« Dernière livraison ») ; en base, `superhote_webhooks.last_received_at` ; aucune alerte dédiée |
| Réservation absente, en double, ou annulée à tort | écran **Écarts de réservations** du logement (« Réservations : SuperHote face à PriceLabs »), écran **Qualité** ; journal d'audit |
| Journal : `"msg":"requête"` avec `"path":"/api/webhooks/superhote/…"` et `status` 401, 404, 500, 503 | réception des webhooks ; un 5xx répété compte dans l'alerte `http-5xx` |
| Journal : `[superhote-webhook] secret de webhook illisible (APP_SECRET modifié ?)` | `APP_SECRET` a changé : tous les webhooks répondent 500 |
| Message d'une lecture en échec | « Jeton refusé par SuperHote… » (401), « Accès refusé… droits de lecture » (403), « SuperHote ne trouve pas cette ressource » (404), « Trop de requêtes vers SuperHote (limite de 120 par minute) » (429), « SuperHote est injoignable depuis le serveur », « SuperHote n'a pas répondu à temps » (30 s), « Lecture SuperHote incomplète : plus de N pages. Rien n'a été modifié. » |

## Diagnostic pas à pas

Toutes les requêtes ci-dessous sont en lecture seule (`docker exec -i "$DB" psql -U nuitsignal -d nuitsignal` ; voir le README des runbooks).

1. **Combien de logements, quelle erreur, depuis quand ?**
   ```sql
   select t.name as espace, p.name as logement,
          p.superhote->'lastSync'->>'at' as derniere_lecture,
          coalesce((p.cadence->'failures'->'sh'->>'n')::int, 0) as echecs_consecutifs,
          left(p.superhote->'lastSync'->>'error', 140) as erreur,
          p.next_reservations_at as prochaine_lecture
   from properties p join tenants t on t.id = p.tenant_id
   where not p.is_demo and p.superhote->'lastSync'->>'ok' = 'false'
   order by echecs_consecutifs desc;
   ```
   Même message partout = cause commune (service SuperHote, changement d'API, limite de requêtes) ; messages variés ou un seul espace = jetons propres aux propriétaires (révoqués, droits retirés).
2. **Une lecture « suspecte » ignorée** (SuperHote n'a rien renvoyé alors que le logement a des réservations ; rien n'a été annulé) :
   ```sql
   select p.name, p.superhote->'lastReconcile' as derniere_reconciliation from properties p where p.superhote->'lastReconcile'->>'suspicious' = 'true';
   ```
3. **File d'ingestion (dead-letter)** :
   ```sql
   select status, attempts, count(*), min(received_at) as plus_ancienne
   from webhook_deliveries
   where status = 'FAILED' or (status in ('PROCESSING','RECEIVED') and coalesce(claimed_at, received_at) < now() - interval '60 seconds')
   group by 1, 2 order by 3 desc;
   select left(error, 110) as raison, count(*) from webhook_deliveries where status = 'FAILED' group by 1 order by 2 desc limit 10;
   ```
   `FAILED` avec `attempts` ≥ 3 : **abandonnée** (tentatives automatiques épuisées). `PROCESSING` ou `RECEIVED` depuis plus d'une minute : traitement interrompu (redémarrage du serveur).
4. **Webhook muet** : un point de réception par jeton SuperHote ; le silence se juge à `last_received_at`.
   ```sql
   select t.name as espace, w.url, w.last_received_at, now() - w.last_received_at as silence, w.created_at
   from superhote_webhooks w join tenants t on t.id = w.tenant_id order by w.last_received_at nulls first;
   select date_trunc('hour', received_at) as heure, status, count(*) from webhook_deliveries where received_at > now() - interval '48 hours' group by 1, 2 order by 1 desc, 2;
   ```
   Un silence sur un compte qui reçoit des réservations est anormal. Les livraisons rejetées avant inscription (signature invalide 401, point inconnu 404, corps invalide 400, 413) n'apparaissent pas dans `webhook_deliveries` : les chercher dans le journal :
   ```sh
   docker logs --since 6h "$APP" 2>&1 | jq -c 'select(.path != null and (.path | startswith("/api/webhooks/superhote/"))) | {time,status,durationMs}' | sort | uniq -c | sort -rn | head
   ```
   Causes : l'adresse publique n'est plus joignable (`APP_URL`, `SUPERHOTE_WEBHOOK_BASE_URL` : https public exigé), `APP_SECRET` changé (secret illisible, réponse 500), webhook supprimé ou jeton révoqué chez SuperHote, ou application indisponible (SuperHote réessaie à 1 puis 5 minutes, puis abandonne).
5. **Le service SuperHote lui-même** : depuis le VPS, `curl -s -o /dev/null -w '%{http_code}\n' https://connect.superhote.com/api/v2/public/rentals` répond par un code HTTP (401 attendu sans jeton) si le service est vivant ; une coupure ou un 5xx prouve qu'il ne l'est pas. Consulter aussi la page d'état de SuperHote et son support.
6. **Données incohérentes** : choisir le logement et regarder son historique de changements (ce qui a été créé, modifié ou annulé, par webhook ou par réconciliation) :
   ```sql
   select created_at, kind, source, external_id, delivery_id from reservation_changes where property_id = '<id du logement>' order by created_at desc limit 30;
   select status, count(*) from reservations where property_id = '<id du logement>' group by 1;
   ```
   L'identifiant du logement se lit dans l'adresse de sa page (`/logements/<id>`). Un événement plus ancien que `source_updated_at` est ignoré (« STALE »), exprès : ce n'est pas une perte.

## Mitigation

Du plus léger au plus fort. **Ne jamais annuler ou supprimer des réservations à la main dans la base** : la réconciliation les rapprochera à la lecture suivante.

1. **Attendre le backoff** si la cause est un incident chez SuperHote : la lecture est retentée seule (15 min, 30 min, 1 h… jusqu'à 6 h entre deux essais). Rien n'est perdu : les données précédentes sont conservées, datées, et la lecture suivante réconcilie tout.
2. **Relancer une lecture** une fois la cause levée : onglet **SuperHote** du logement → **Relire SuperHote maintenant** (propriétaire, ou exploitante dans l'espace concerné).
3. **Rejouer la file d'ingestion** : écran **Intégrations › Erreurs d'ingestion** (`/integrations/erreurs`) : **Rejouer** une livraison, **Tout rejouer** (20 au plus à la fois ; relancer pour la suite), ou **Écarter** celle qui n'a plus d'objet (webhook supprimé : elle ne peut plus être rejouée). Rejouer est sans risque de doublon (idempotence par identifiant de livraison). Rejouer une livraison dont la cause n'est pas levée la laisse en échec.
4. **Jeton refusé (401) ou droits insuffisants (403, 404)** : seul le propriétaire du logement peut corriger : onglet SuperHote → **Supprimer le jeton** puis **Vérifier et connecter** avec un jeton valide (droits `rentals.read`, `calendar.read`, `reservations.read`, et `public-api:webhooks.manage` pour les webhooks).
5. **Webhook muet ou secret illisible** : sur l'onglet SuperHote du logement, **Désactiver les webhooks** (supprime le webhook chez SuperHote et le point de réception), puis **Activer les webhooks** (nouveau point de réception, nouveau secret chiffré). Concerne tous les logements du même compte SuperHote. La lecture planifiée continue en attendant. Une adresse non publique est refusée à l'activation (message explicite).
6. **Couper les lectures d'une intégration** qui boucle ou qui sature (limite de 120 requêtes par minute) : **Paramètres › Compte & sécurité › Fonctions activées**, drapeau **« Lectures planifiées des intégrations »** (`sync.scheduled`), niveau **intégration** SuperHote : **Désactiver**. Le planificateur ne relit plus SuperHote ; les données restent telles qu'à la dernière lecture et l'échéance reste due. Les webhooks continuent d'arriver. **Réactiver** une fois la cause levée. Chaque changement est journalisé (`flag.changed`).
7. **Il n'y a pas de coupe-circuit SuperHote** dans l'écran Intégrations : ce coupe-circuit ne concerne que les fournisseurs qui ont une écriture automatique (PriceLabs). Pour SuperHote, c'est le drapeau ci-dessus.
8. **Lecture suspecte répétée** : ne rien forcer. Vérifier côté SuperHote que les réservations existent bien (jeton du bon compte, bon logement rattaché : onglet SuperHote → **Changer de logement** si le rattachement est faux).
9. **Revue en attente** : tant que les réservations sont périmées, les décisions du jour reposent sur des données datées ; ne pas approuver d'action sensible au calendrier avant la relecture (l'écran dit la fraîcheur des données).

## Retour à la normale et vérification

1. Les lectures réussissent : la requête du § 1 ne renvoie plus de ligne (ou moins de 2 logements : l'alerte `integration:superhote` se résout seule au passage suivant de la surveillance, toutes les 5 minutes).
2. La file redescend : `select count(*) from webhook_deliveries where status = 'FAILED';` ; l'alerte `ingestion-queue` se résout à 10 ou moins. Des livraisons abandonnées restent : les rejouer ou les écarter depuis `/integrations/erreurs` (écran sans « abandonnée »).
3. Webhook : `last_received_at` récent après une réservation de test (ou la prochaine réelle) ; les livraisons du jour sont `PROCESSED`.
4. Cohérence : l'écran **Écarts de réservations** du logement ne montre plus d'écart inexpliqué ; la dernière réconciliation (`properties.superhote->'lastReconcile'`) n'est plus `suspicious`.
5. Si un drapeau `sync.scheduled` a été coupé : le **réactiver**, vérifier qu'une lecture part (`next_reservations_at` repasse dans le futur après la lecture).

## Communication

- **Cause chez SuperHote, plusieurs espaces touchés** : prévenir les propriétaires concernés (ceux dont des logements sont en échec) : leurs réservations sont à jour de la dernière lecture réussie (donner l'heure), les lectures reprennent d'elles-mêmes.
  ```sql
  select t.name as espace, count(*) as logements_en_echec
  from properties p join tenants t on t.id = p.tenant_id
  where not p.is_demo and p.superhote->'lastSync'->>'ok' = 'false' group by 1 order by 2 desc;
  ```
  (adresses : `select u.email from users u join tenants t on t.id = u.tenant_id where t.name = '<espace>' and u.role = 'OWNER';`)
- **Jeton révoqué ou droits retirés** : seul le propriétaire du compte SuperHote peut en créer un nouveau ; lui indiquer l'écran (onglet SuperHote du logement) et les droits à cocher.
- **Réservations absentes ou fausses constatées** : le dire avec l'étendue exacte (logements, période) et ce qui est rattrapé par la réconciliation.

## Post-mortem

[modele-post-mortem.md](modele-post-mortem.md). Propre à cette situation : durée de péremption des données (de la dernière lecture réussie au retour) ; combien de livraisons abandonnées, rejouées, écartées ; une décision ou une action a-t-elle été prise sur des réservations périmées ; le seuil de 20 de la file et les 3 échecs consécutifs étaient-ils adaptés.

## Manques constatés

- **Pas de disjoncteur automatique** : un SuperHote en panne est retenté à chaque échéance du backoff (jusqu'à toutes les 6 h) ; rien ne coupe la lecture de lui-même. Le drapeau `sync.scheduled` est manuel.
- **Pas d'alerte sur un webhook muet** : un webhook qui cesse de recevoir n'est vu que par la lecture planifiée (réconciliation, 1 à 6 h) qui rattrape les réservations ; seul l'onglet SuperHote montre la dernière réception.
- **Pas de réconciliation nocturne dédiée** : la réconciliation est faite à chaque lecture planifiée (1, 2, 4 ou 6 h selon le rythme du logement), pas une fois par nuit.
- **Pas de limiteur de débit** vers SuperHote (limite de 120 requêtes par minute) ; un seul essai après un 429 dont `Retry-After` ≤ 20 s.
- **Les livraisons rejetées avant inscription** (signature invalide, point inconnu, corps invalide) ne laissent qu'une ligne du journal d'accès : pas de file ni d'écran.
