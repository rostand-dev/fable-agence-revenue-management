# PriceLabs dégradé en lecture : quota, clé révoquée, panne

> **Gravité par défaut : G2.** NuitSignal lit PriceLabs (annonces, grille de prix, marché, réservations) ; une lecture en échec laisse les **données précédentes, datées**, en place : les décisions reposent alors sur une grille ou un marché périmés. Aucune écriture n'est tentée sans pouvoir relire l'état courant (échec fermé) : le risque est de **ne plus pouvoir agir**, pas d'écrire de travers.
> Alertes liées : `integration:pricelabs` (critique : PriceLabs en échec répété sur plusieurs logements) ; alerte d'exécution `UNREADABLE` (à surveiller : PriceLabs n'a pas pu être relu pour contrôler une écriture déjà faite).
> Voir aussi : [pricelabs-ecriture-en-echec.md](pricelabs-ecriture-en-echec.md) pour les écritures, [fuite-de-secret.md](fuite-de-secret.md) si une clé PriceLabs est exposée.

## Symptômes et détection

| Ce qu'on voit | Où |
|---|---|
| Alerte d'exploitation **« PriceLabs en échec répété sur plusieurs logements »** (clé `integration:pricelabs`) | e-mail à l'exploitante, écran **Paramètres › Santé de la plateforme**. Ouverte quand **2 logements ou plus** ont **3 lectures consécutives en échec** ; résolue sous 2 logements. Ligne « Intégrations en échec répété » du résumé. |
| `/api/health` : `summary.level` à `critical` | santé publique, sans détail |
| Alerte d'exécution **« PriceLabs n'a pas pu être relu »** (type `UNREADABLE`) | écran **Alertes** ; la relecture de dérive est retentée 1 h plus tard |
| Un seul logement en échec | pas d'alerte d'exploitation : onglet **PriceLabs** du logement (bandeau « Dernière lecture en échec », avec le message) |
| Message d'erreur d'une lecture | « Clé API refusée par PriceLabs… » (401), « Accès refusé par PriceLabs : l'API n'est pas activée sur ce compte, ou la clé est celle d'un sous-utilisateur » (403), « Trop de requêtes vers PriceLabs. Réessayez dans quelques minutes. » (429), « PriceLabs a répondu par une erreur (HTTP 5xx) », « PriceLabs est injoignable depuis le serveur », « PriceLabs n'a pas répondu à temps. », « La synchronisation de ce logement est désactivée dans PriceLabs : aucun prix n'est disponible par l'API. », « La clé enregistrée est illisible (APP_SECRET a changé ?). Saisissez-la de nouveau. » |
| Journal | lignes `"msg":"[planificateur] …"` (niveau `error`) ou `"job":"scheduler"` ; battement `scheduler` en erreur (écran Santé, « Dernier passage terminé : en erreur ») |
| Marché indisponible | section « Contrôle du marché » de l'onglet PriceLabs : « illisible » et « Les signaux de marché restent inconnus » (droits, quota ou panne) ; les données précédentes sont conservées et datées |

## Diagnostic pas à pas

1. **Quels logements, quelle erreur, depuis quand ?**
   ```sql
   select t.name as espace, p.name as logement,
          p.pricelabs->'lastSync'->>'at' as derniere_lecture,
          coalesce((p.cadence->'failures'->'pl'->>'n')::int, 0) as echecs_consecutifs,
          left(p.pricelabs->'lastSync'->>'error', 160) as erreur,
          p.next_prices_at as prochaine_lecture
   from properties p join tenants t on t.id = p.tenant_id
   where not p.is_demo and p.pricelabs->'lastSync'->>'ok' = 'false'
   order by echecs_consecutifs desc;
   ```
   Délais entre deux essais : 15 min après le 1er échec, 30 min après le 2e, 1 h, 2 h, 4 h, puis 6 h au plus (`backoffMinutes`).
2. **Lire le message pour trouver la cause** :
   - **401 « Clé API refusée »** : clé révoquée, mal copiée, ou régénérée chez PriceLabs. Elle est propre à chaque propriétaire : plusieurs espaces touchés en même temps = autre cause.
   - **403** : API désactivée sur le compte PriceLabs, ou clé d'un sous-utilisateur.
   - **429 « Trop de requêtes »** : quota de PriceLabs (**60 appels par minute**). NuitSignal ne limite pas son débit lui-même ; il retente deux fois (0,4 s, 1,2 s, `Retry-After` respecté jusqu'à 5 s), puis laisse l'échec entrer dans le backoff. Chercher ce qui consomme : plusieurs logements lus en rafale (au démarrage, après une panne), un propriétaire qui clique **Relire PriceLabs maintenant** en boucle, la relecture de dérive (8 relectures au plus par passage), ou une autre application qui partage la même clé PriceLabs.
   - **5xx, injoignable, délai dépassé** : PriceLabs en panne ou réseau du VPS ; un délai dépassé n'est pas retenté dans la même lecture (la lecture du marché peut attendre 60 s).
   - **« synchronisation désactivée dans PriceLabs »** : réglage du logement chez PriceLabs (le propriétaire doit réactiver la synchronisation côté PriceLabs).
   - **« clé illisible (APP_SECRET a changé ?) »** : toutes les clés sont touchées, pas seulement PriceLabs : [fuite-de-secret.md](fuite-de-secret.md), § `APP_SECRET`.
3. **Le service PriceLabs répond-il depuis le VPS ?** Toute réponse HTTP (même 401 sans clé) prouve que le service répond ; une coupure ou un 5xx prouve l'inverse :
   ```sh
   curl -s -o /dev/null -w '%{http_code}\n' https://api.pricelabs.co/v1/listings
   ```
   Consulter aussi la page d'état de PriceLabs et son support.
4. **Les journaux du passage** :
   ```sh
   docker logs --since 2h "$APP" 2>&1 | jq -c 'select(.job=="scheduler" or (.msg|tostring|test("planificateur|pricelabs";"i"))) | {time,level,msg,jobId,durationMs,err:.err.message}' | tail -30
   ```
   et les battements du planificateur :
   ```sql
   select started_at, finished_at, status, result, left(error, 120) as erreur from job_heartbeats where job = 'scheduler' order by started_at desc limit 8;
   ```
5. **Quelles écritures sont concernées ?** Une lecture impossible n'empêche pas une action déjà approuvée de rester en attente, mais l'écriture par API relit l'état avant d'écrire : elle **échoue fermée** (« Précondition non remplie » ou « Écriture refusée », action laissée approuvée). Compter les alertes d'exécution ouvertes sur la période :
   ```sql
   select kind, severity, status, count(*) from execution_alerts where created_at > now() - interval '24 hours' group by 1, 2, 3 order by 4 desc;
   ```

## Mitigation

1. **Quota (429)** : ne rien faire de plus que laisser le backoff jouer (au pire 6 h) ; demander aux propriétaires de ne pas relancer de lectures à la main. Si la cause est interne (rafale après un redémarrage), la réduire : couper temporairement les lectures planifiées de PriceLabs avec le drapeau ci-dessous, attendre une minute, réactiver. Pour étaler la charge au démarrage, il n'y a pas de réglage : la cadence est fixée par le rythme de chaque logement.
2. **Clé révoquée ou refusée (401, 403)** : seul le propriétaire peut régénérer sa clé chez PriceLabs et la ressaisir : onglet **PriceLabs** du logement → **Supprimer la clé**, puis **Vérifier et connecter** (ou **Tester la connexion** pour contrôler avant d'enregistrer). Lui écrire (voir Communication). Tant que la clé est invalide, les lectures échouent à chaque échéance de backoff.
3. **PriceLabs en panne** : attendre. Pour ne pas accumuler d'échecs ni de bruit, **couper les lectures planifiées de PriceLabs** : **Paramètres › Compte & sécurité › Fonctions activées**, drapeau **« Lectures planifiées des intégrations »** (`sync.scheduled`), niveau **intégration** PriceLabs : **Désactiver**. Les données restent telles qu'à la dernière lecture, l'échéance reste due. Chaque changement est journalisé (`flag.changed`). **Réactiver** après le retour du service.
4. **Écriture** : tant que PriceLabs ne peut pas être relu, aucune écriture automatique ne réussira (échec fermé). Pour empêcher aussi les tentatives (et les alertes `WRITE_FAILED` / `PRECONDITION_FAILED` qu'elles ouvrent), **Activer le coupe-circuit** PriceLabs (écran **Intégrations**) : il bloque l'écriture par API immédiatement ; les lectures et les procédures manuelles guidées continuent. Détail : [pricelabs-ecriture-en-echec.md](pricelabs-ecriture-en-echec.md).
5. **Ne pas contourner** : ne pas approuver ni exécuter à la main dans PriceLabs une action dont la précondition n'a pas pu être contrôlée sans relire l'état réel dans PriceLabs lui-même (procédure manuelle guidée : preuve à l'appui).
6. **Rejouer la file d'erreurs** (`/integrations/erreurs`) ne concerne que SuperHote : PriceLabs n'a pas de file de livraisons ; son « rejeu » est la lecture suivante (échéance du backoff) ou **Relire PriceLabs maintenant**.

## Retour à la normale et vérification

1. **Relire à la main** un logement test : onglet PriceLabs → **Relire PriceLabs maintenant** : « Dernière lecture » repasse en « réussie », le bandeau d'échec disparaît.
2. La requête du § 1 ne renvoie plus de ligne ; l'alerte `integration:pricelabs` se résout seule au passage suivant de la surveillance (5 minutes). Écran Santé : « Intégrations en échec répété » à « aucune ».
3. `echecs_consecutifs` repart à zéro à la première lecture réussie ; `prochaine_lecture` (`next_prices_at`) revient dans le futur.
4. Si un drapeau `sync.scheduled` a été coupé : le **réactiver**. Si le coupe-circuit a été activé : **le lever** seulement après qu'une lecture a réussi sur le logement concerné ; `PRICELABS_WRITE_ENABLED` n'a pas été touchée par ce runbook.
5. Les alertes `UNREADABLE` se referment seules à la prochaine relecture de dérive réussie (« Relecture de nouveau possible. »), au plus 1 h après le retour de PriceLabs.
6. Revoir les actions approuvées en attente pendant la panne : leurs conditions ont pu changer ; relancer la revue du logement si besoin (la revue relit d'abord).

## Communication

- **Cause chez PriceLabs, plusieurs espaces** : informer les propriétaires concernés que les prix et le marché affichés datent de la dernière lecture réussie (donner l'heure) et qu'aucune écriture automatique n'est partie.
  ```sql
  select t.name as espace, count(*) as logements_en_echec
  from properties p join tenants t on t.id = p.tenant_id
  where not p.is_demo and p.pricelabs->'lastSync'->>'ok' = 'false' group by 1 order by 2 desc;
  ```
  (adresses : `select u.email from users u join tenants t on t.id = u.tenant_id where t.name = '<espace>' and u.role = 'OWNER';`)
- **Clé révoquée** : écrire au propriétaire concerné : régénérer la clé dans PriceLabs (API activée, clé du compte principal), puis la ressaisir dans l'onglet PriceLabs du logement.
- **Quota** : si c'est une autre application qui sature la clé, le dire au propriétaire.

## Post-mortem

[modele-post-mortem.md](modele-post-mortem.md). Propre à cette situation : combien d'heures les données sont restées périmées ; une décision a-t-elle été prise sur une grille périmée ; le quota de 60 appels par minute a-t-il été atteint par NuitSignal (rafale au démarrage) ; faut-il un limiteur de débit ou un disjoncteur automatique.

## Manques constatés

- **Pas de disjoncteur automatique** : une clé révoquée ou un PriceLabs en panne est retenté à chaque échéance du backoff (jusqu'à toutes les 6 h) ; le coupe-circuit et le drapeau `sync.scheduled` sont manuels.
- **Pas de limiteur de débit** côté NuitSignal : le respect des 60 appels par minute repose sur la cadence, deux reprises sur 429 et le plafond de 8 relectures de dérive par passage.
- **Pas d'alerte quand un seul logement est en échec** (par conception : cela relève de son propriétaire) ; l'exploitante ne le voit qu'avec la requête du § 1.
- **`UNREADABLE` ne distingue pas la cause** (clé, quota, panne) : le message de l'erreur est dans le détail de l'alerte.
