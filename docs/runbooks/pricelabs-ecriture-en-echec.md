# Écriture PriceLabs en échec ou en dérive

> **Gravité par défaut : G1** dès qu'un prix erroné a pu partir (`WRITE_UNCONFIRMED`, `DRIFT`, `STUCK`, `STUCK_WRITE`, `ROLLBACK_FAILED`) ; **G2** pour un refus certain où rien n'a été modifié (`WRITE_FAILED`, `PRECONDITION_FAILED`).
> Alertes d'exécution liées (écran **Alertes**, US-094) : `WRITE_FAILED`, `WRITE_UNCONFIRMED`, `ROLLBACK_FAILED`, `PRECONDITION_FAILED`, `DRIFT`, `STUCK`, `STUCK_WRITE`, `PROMO_MISMATCH`. Le type `UNREADABLE` relève de la lecture : [pricelabs-lecture-degradee.md](pricelabs-lecture-degradee.md).
> Référence fonctionnelle : `docs/epic-9-execution-pricelabs.md` (US-090 à US-094). Principe qui gouverne tout ce qui suit : **aucune action externe si l'état courant ne peut être relu** ; on relit avant d'écrire, on relit après, et au moindre doute l'écriture est refusée ou laissée « non vérifiée » avec une alerte.

## Symptômes et détection

Les alertes d'exécution partent **au moment de l'échec** (délai nul), ou de la surveillance planifiée (cadence `EXECUTION_WATCH_MINUTES`, 5 minutes par défaut : actions bloquées en 8 + 5 = 13 minutes au pire ; dérive à la relecture, toutes les 6 h au plus). E-mail (Resend) aux rôles qui peuvent annuler une action (propriétaire du compte, administrateur, revenue manager), sinon visible seulement dans l'écran **Alertes** et sur la pastille du menu.

| Type | Gravité | Sens | Ce qui a pu se passer chez PriceLabs |
|---|---|---|---|
| `WRITE_FAILED` | à surveiller | Écriture refusée, **rien n'a été modifié** (refus certain, ou refus interne avant tout envoi : coupe-circuit, drapeau, verrou) | rien |
| `PRECONDITION_FAILED` | à surveiller | Avant l'envoi, PriceLabs ne correspond plus à ce qui avait été simulé (minimum, base, prix daté, variation, synchronisation coupée) ; l'action reste **approuvée** | rien |
| `WRITE_UNCONFIRMED` | critique | L'issue est **incertaine** (envoi sans réponse, réponse illisible, confirmation par relecture impossible) | **peut-être modifié** |
| `STUCK` | critique | Action restée « en exécution » plus de 8 minutes (arrêt brutal du serveur, par exemple) | **peut-être modifié** |
| `STUCK_WRITE` | critique | Ligne du journal d'écriture restée « en préparation » plus de 8 minutes : appel consigné, issue inconnue | **peut-être modifié** |
| `DRIFT` | critique | La relecture de vérification, ou la relecture périodique, montre un écart avec ce qui a été écrit (quelqu'un a modifié la grille dans PriceLabs, ou l'écriture a été défaite) | modifié, **différent** de l'écrit |
| `ROLLBACK_FAILED` | critique, ou à surveiller si le retour arrière est seulement refusé (état qui a bougé, coupe-circuit actif : valeurs d'avant à remettre à la main) | Le retour arrière n'a pas abouti | état intermédiaire possible |
| `PROMO_MISMATCH` | à surveiller | Écart signalé par une personne sur une **procédure manuelle** (l'extranet ne correspond pas à l'action approuvée) ; rien n'a été appliqué ni inscrit au registre | rien (procédure manuelle) |

Autres signaux :
- Fiche du dossier : panneau **« Preuve d'écriture chez PriceLabs »** (état de l'écriture, reçu, empreintes, tableau avant/après), et rappel des alertes de l'action.
- Journal d'audit : `alert.raised`, `action.failed`, `action.precondition_failed`, `action.rollback_failed`, `action.rolled_back`, `action.verification_failed`.
- Journal du serveur : `"msg":"[alertes] …"` (niveau `error`) si une alerte n'a pas pu s'écrire.
- Battements : `execution-watch` (détection rapide), `execution-notify` (relances d'e-mail), `execution-drift` (relecture) dans l'écran **Santé de la plateforme** ; leur retard : [tache-planifiee-en-retard.md](tache-planifiee-en-retard.md).

## Diagnostic pas à pas

Lecture seule (`docker exec -i "$DB" psql -U nuitsignal -d nuitsignal`).

1. **Les alertes ouvertes** (critiques d'abord) :
   ```sql
   select a.created_at, a.kind, a.severity, a.status, left(a.title, 110) as titre, a.notified_at is not null as email_envoye, a.action_id
   from execution_alerts a where a.status <> 'RESOLVED' order by a.severity, a.created_at desc;
   ```
   Le détail complet de chaque alerte est sur l'écran **Alertes** (carte) ; il dit toujours ce qu'il faut vérifier chez PriceLabs.
2. **Le journal d'écriture** (une ligne par tentative, écrite **avant** l'envoi) :
   ```sql
   select w.created_at, w.phase, w.kind, w.status, w.adapter, left(w.error, 140) as erreur, a.status as action, left(a.label, 60) as action_label
   from external_writes w join revenue_actions a on a.id = w.action_id
   where w.created_at > now() - interval '7 days' and w.status <> 'CONFIRMED'
   order by w.created_at desc limit 20;
   ```
   `status` : `PENDING` (créée, rien d'envoyé de sûr), `SENT` (acceptée par PriceLabs, pas relue), `CONFIRMED` (relue et conforme), `FAILED`. `adapter` vaut `HTTP` pour une vraie écriture, `FAKE` pour une simulation : jamais d'ambiguïté.
3. **Actions bloquées** :
   ```sql
   select id, left(label, 60) as action, status, updated_at, now() - updated_at as depuis from revenue_actions where status = 'EXECUTING' order by updated_at;
   ```
4. **Quels garde-fous sont posés ?** (état avant toute décision) :
   ```sql
   select t.name as espace, i.provider, i.kill_switch, i.status from integrations i join tenants t on t.id = i.tenant_id where i.provider = 'pricelabs';
   select t.name as espace, f.flag, f.scope, f.scope_id, f.updated_at from feature_flags f join tenants t on t.id = f.tenant_id where not f.enabled order by f.updated_at desc;
   ```
   et le verrou d'environnement : `docker exec "$APP" printenv PRICELABS_WRITE_ENABLED` (vide ou absent = fermé ; seule la valeur `true` ouvre l'écriture vers un vrai compte).
5. **Ce qui s'est passé, dans l'ordre** :
   ```sql
   select created_at, type, left(summary, 140) as resume from audit_events
   where created_at > now() - interval '24 hours'
     and type in ('action.executed','action.failed','action.precondition_failed','action.verification_failed','action.rolled_back','action.rollback_failed','alert.raised','alert.acknowledged','integration.kill_switch_on','integration.kill_switch_off','flag.changed')
   order by created_at desc limit 40;
   ```
6. **L'état réel chez PriceLabs** : c'est la seule vérité. Ouvrir le logement dans PriceLabs (prix minimum, prix de base, prix datés / « date-specific overrides » sur les dates de l'action) et comparer avec le panneau « Preuve d'écriture » de la fiche (valeurs avant / après, empreintes). Dans NuitSignal, **Relire chez PriceLabs** (bouton de la fiche d'une action exécutée) fait la relecture de confirmation sans rien écrire.
7. **Cause probable de la dérive** : une personne a modifié la grille dans PriceLabs ; une règle de PriceLabs a recalculé ; l'écriture a été défaite ; une autre application utilise la même clé. L'alerte `DRIFT` ne dit pas qui : seule la comparaison avec l'historique de PriceLabs le dit.

## Mitigation

Ordre : **empêcher toute nouvelle écriture d'abord**, puis traiter l'écart, puis rouvrir. Aucune de ces actions ne modifie PriceLabs.

1. **Coupe-circuit (immédiat, par propriétaire et par fournisseur)** : écran **Intégrations** → PriceLabs → **Activer le coupe-circuit** (aussi disponible, en tête de page, en mode poche : « Coupe-circuit des écritures »). Il bloque l'écriture par API **tout de suite** et est relu **avant chaque envoi**, y compris à l'intérieur d'une exécution ou d'un retour arrière en cours. Les lectures et les procédures manuelles guidées continuent. Journal d'audit : `integration.kill_switch_on`. Se défait avec **Lever le coupe-circuit** (`integration.kill_switch_off`). Droit requis : `property.manage`.
2. **Drapeau « Écriture automatique par API »** (`write.api`, US-013) : **Paramètres › Compte & sécurité › Fonctions activées** : couper pour **tout l'espace**, **un logement** ou **l'intégration** PriceLabs. Plus fin que le coupe-circuit (un seul logement), même effet : l'action approuvée ne peut plus s'exécuter par API, la procédure manuelle guidée reste possible et l'auditeur n'en propose plus. Un drapeau ne fait que restreindre : aucun niveau plus fin ne peut rouvrir ce qu'un niveau coupe.
3. **Verrou d'environnement `PRICELABS_WRITE_ENABLED`** (le plus fort, pour toute la plateforme) : dans Coolify → **Environment Variables**, la passer à `false` explicitement (si la variable est absente, elle vaut `false` : `docker-compose.yml` lui donne ce défaut), puis **Redeploy**. Sans `true` exact, **aucune** écriture vers un vrai compte PriceLabs n'est possible ; les logements de démonstration restent simulés. À utiliser si plusieurs espaces sont touchés ou si le coupe-circuit ne suffit pas. Elle ne s'applique qu'au redémarrage du conteneur.
4. **Par type d'alerte** :
   - **`WRITE_FAILED` / `PRECONDITION_FAILED`** : rien n'a bougé. Lire la raison sur la carte ; la corriger (clé, synchronisation désactivée chez PriceLabs, grille modifiée depuis la simulation), puis **Prendre en compte** (ces deux types, sans effet à vérifier, se referment à la prise en compte). Pour une précondition, **relancer la revue** du logement : elle relit PriceLabs et propose une action sur l'état réel. Ne pas contourner la précondition à la main.
   - **`STUCK`** (`EXECUTING` depuis plus de 8 minutes) : **d'abord** regarder la grille dans PriceLabs (l'écriture a pu partir), **puis** sur la carte **Marquer comme interrompue** (l'action passe en échec et le **retour arrière devient possible** ; l'appel resté en préparation est noté « issue inconnue : à vérifier dans PriceLabs »). Un battement arrivé entre-temps (exécution vivante) fait refuser le geste.
   - **`STUCK_WRITE`** : l'appel est consigné sans issue connue. Vérifier la grille dans PriceLabs **avant toute nouvelle tentative** ; ne jamais relancer l'exécution tant que l'état n'est pas connu.
   - **`WRITE_UNCONFIRMED`** : comparer PriceLabs avec les valeurs de la fiche. Si PriceLabs est conforme à ce qui devait être écrit : **Relire chez PriceLabs** (confirme et clôt). Sinon, ou si c'est autre chose : **Annuler l'action** (retour arrière, voir ci-dessous) ou remettre les valeurs d'avant à la main dans PriceLabs.
   - **`DRIFT`** : si l'écart est voulu (quelqu'un a corrigé dans PriceLabs) : **Prendre en compte** (l'alerte reste affichée tant que l'écart dure, puis se résout si la relecture redevient conforme). Sinon : **Annuler l'action** (retour arrière) pour remettre les valeurs d'avant, ce qui n'a lieu **que si PriceLabs contient encore la valeur écrite par NuitSignal ou celle d'avant**.
   - **`ROLLBACK_FAILED`** : le message donne les **valeurs d'avant à remettre à la main** dans PriceLabs. Les poser, puis **Relire chez PriceLabs** ; **Prendre en compte** classe l'alerte dans « Prises en compte » (elle reste visible), et elle ne se résout que quand la situation revient à la normale.
   - **`PROMO_MISMATCH`** : procédure manuelle ; corriger le registre ou relancer la revue, puis confirmer ou rejeter l'action (rien n'est écrit chez PriceLabs).
5. **Retour arrière (US-093)** : fiche du dossier → **Retour arrière** → **Annuler l'action** (raison à saisir ; droit `action.rollback`). Il lit d'abord l'état réel : si la valeur n'est ni celle écrite par NuitSignal ni celle d'avant, **rien n'est écrasé** et le message donne les valeurs à remettre à la main. Chaque appel est journalisé (phase `ROLLBACK`) avant l'envoi ; un échec certain autorise un nouvel essai ; un envoi ambigu bloque tout nouvel essai tant que PriceLabs n'a pas été vérifié ; relancer est sûr (le calcul repart de l'état lu). Le coupe-circuit, le drapeau et le verrou d'environnement sont contrôlés **avant et pendant** : **si l'un est actif, le retour arrière automatique est refusé** (levez-le, ou remettez les valeurs à la main). **Attention : le retour arrière écrit chez PriceLabs** (il remet les valeurs d'avant), et lever le coupe-circuit pour le permettre **rouvre toutes les écritures API de l'espace**, pas seulement celle-ci : lever, lancer le retour arrière, puis **réactiver le coupe-circuit aussitôt** (ou couper le drapeau `write.api` du seul logement concerné pour ne rouvrir que lui).
6. **Ne jamais** : relancer une écriture sans connaître l'état chez PriceLabs ; modifier `external_writes` ou `revenue_actions` à la main ; marquer une alerte comme résolue pour la faire disparaître. Les valeurs étant absolues (jamais de delta), rejouer la **même** écriture ne change pas l'état final, mais l'idempotence (clé `<action>:APPLY`) refuse déjà un second envoi.

## Retour à la normale et vérification

1. Pour chaque action touchée : l'état chez PriceLabs est **connu et conforme** (voulu : valeurs de l'action, ou valeurs d'avant après retour arrière). Le panneau « Preuve d'écriture » montre l'écriture ou le retour arrière « confirmé(e) » avec empreintes avant et après.
2. Les alertes concernées sont **résolues** ou prises en compte :
   ```sql
   select kind, status, count(*) from execution_alerts where created_at > now() - interval '24 hours' group by 1, 2 order by 1;
   ```
   Résolution automatique : retour arrière réussi, vérification conforme, relecture conforme, action sortie de l'exécution.
3. Plus aucune action bloquée : la requête du § 3 ne renvoie rien.
4. **Rouvrir les écritures dans l'ordre inverse de la fermeture** : lever le verrou d'abord (`PRICELABS_WRITE_ENABLED=true` + Redeploy) seulement si c'est lui qui a été fermé, puis réactiver le drapeau `write.api`, puis **Lever le coupe-circuit**. Garder le coupe-circuit actif tant qu'une alerte critique reste ouverte sur le logement.
5. Écran **Santé de la plateforme** : `execution-watch`, `execution-notify`, `execution-drift` « À l'heure » (une relecture de dérive en échec n'est pas un retard de tâche).
6. Première nouvelle écriture sur un logement : la faire sur **un seul logement**, relire immédiatement dans PriceLabs. La procédure de première écriture est dans `docs/epic-9-execution-pricelabs.md`.

## Communication

- **Prix erroné ayant pu être publié** (G1) : prévenir sans attendre le propriétaire du logement, avec les dates concernées, les valeurs avant / après, l'heure de l'écriture et de la correction, et l'état de PriceLabs constaté.
  ```sql
  select t.name as espace, left(a.label, 70) as action, a.status, a.executed_at
  from revenue_actions a join tenants t on t.id = a.tenant_id
  where a.id in (select action_id from execution_alerts where status <> 'RESOLVED' and severity = 'CRITICAL');
  ```
  Adresses du propriétaire : `select u.email from users u join tenants t on t.id = u.tenant_id where t.name = '<espace>' and u.role = 'OWNER';`
- **Refus sans effet** (`WRITE_FAILED`, `PRECONDITION_FAILED`) : pas de message systématique ; l'alerte et son e-mail ont déjà prévenu les rôles décisionnaires de l'espace.
- Plusieurs espaces touchés (cause plateforme) : message commun, avec ce qui est fermé (écriture) et pour combien de temps.

## Post-mortem

[modele-post-mortem.md](modele-post-mortem.md), pour tout incident critique de ce runbook. Propre à cette situation : combien de temps un prix erroné a-t-il été publié (écriture → correction) ; l'alerte est-elle arrivée dans les 15 minutes de l'événement (exigence du blueprint) ; quelle précondition aurait dû refuser ; la relecture de dérive (6 h) est-elle assez rapprochée.

## Manques constatés

- **Dérive : délai de constat jusqu'à 6 h** (`DRIFT_EVERY_MS`) : l'alerte part dans les 15 minutes du **constat**, pas de la modification chez PriceLabs. Le raccourcir est une décision de charge d'appels (PriceLabs : 60 par minute).
- **Aucune relecture ni alerte si le serveur est arrêté** : la première passe a lieu 10 s après le redémarrage ; l'alerte part alors avec le retard de l'arrêt.
- **Pas de disjoncteur automatique** : une série d'échecs d'écriture n'active pas le coupe-circuit d'elle-même ; il est manuel.
- **Un champ imbriqué d'un prix daté n'est pas conservé** dans l'instantané d'avant : le retour arrière est alors refusé, valeurs à remettre à la main (`docs/epic-9-execution-pricelabs.md`, US-093).
- **Aucun e-mail si Resend est indisponible ou non configuré** : l'alerte reste visible dans l'écran **Alertes** ([resend-en-panne.md](resend-en-panne.md)).
- **Coupe-circuit par fournisseur seulement** pour PriceLabs ; pas de coupe-circuit global automatique de toutes les intégrations.
