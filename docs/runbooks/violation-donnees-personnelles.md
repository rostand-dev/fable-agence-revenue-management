# Violation de données personnelles

> **Gravité par défaut : G1.** L'horloge de **72 heures** (notification à la CNIL, art. 33 RGPD) part au moment où l'on **prend connaissance** de la violation, pas à celui de son début.
> **La procédure de référence, les rôles, les délais et les points à valider juridiquement sont dans `docs/rgpd/incident-violation-de-donnees.md`** (ajoutée par la PR RGPD #161, pas encore fusionnée dans `main` quand ce runbook est écrit ; les fichiers `docs/rgpd/*.md` cités ici viennent de la même PR). Ce runbook **ne la recopie pas** : il donne, pour chacune de ses six étapes, **les gestes concrets sur NuitSignal** (commandes, requêtes, écrans) et remplace les « runbooks prévus » qu'elle annonce.
> Les décisions juridiques (notifier ou non, qui signe, qualification du risque) ne sont **pas** prises ici : la procédure RGPD dit qu'elle est à valider juridiquement et à jouer à blanc.

## Symptômes et détection

Il n'existe **aucune alerte de sécurité dédiée** (échecs de connexion en rafale, export massif : à définir, voir la procédure RGPD). Une violation se découvre par :

| Ce qu'on voit | Où |
|---|---|
| Un secret exposé, un accès au VPS, à Coolify, à GitHub ou au stockage des sauvegardes par un tiers | [fuite-de-secret.md](fuite-de-secret.md) (à ouvrir **en même temps**) |
| Une sauvegarde `.dump.enc` ou une copie externe perdue, volée ou lisible, ou la clé `BACKUP_ENCRYPTION_KEY` exposée | [fuite-de-secret.md](fuite-de-secret.md) § `BACKUP_ENCRYPTION_KEY` |
| Connexions ou modifications que l'utilisateur ne reconnaît pas | journal d'audit (catégorie **Accès**) : `account.login`, `account.login_remembered`, `account.password_changed`, `access.denied` |
| Exports de données inhabituels | journal d'audit : `report.exported` (rapport ou historique exporté) |
| Un message d'un sous-traitant (hébergeur, Resend, PriceLabs, SuperHote, fournisseur de modèle) qui signale un incident chez lui | à rattacher à ses données chez NuitSignal (voir étape 3) |
| Un e-mail parti vers le mauvais destinataire, une capture de données diffusée | à qualifier : quelles données ? |
| Un signalement d'un propriétaire d'espace ou d'une personne concernée | boîte de contact |

Requêtes de première vue (lecture seule ; `docker exec -i "$DB" psql -U nuitsignal -d nuitsignal`) :
```sql
select created_at, tenant_id, actor, type, left(summary, 110) as resume from audit_events
where type in ('account.login','account.login_remembered','account.password_changed','access.denied','report.exported')
  and created_at > now() - interval '7 days' order by created_at desc limit 80;
select type, count(*) from audit_events where created_at > now() - interval '24 hours' and type = 'access.denied' group by 1;
```
NuitSignal **n'enregistre pas l'adresse IP** des connexions (les limitations de débit utilisent des empreintes) : une connexion suspecte se juge par son heure, son compte et son type, pas par sa provenance.

## Diagnostic pas à pas

Suivre les six étapes de la procédure RGPD. **Noter T0** (heure de prise de connaissance) avant toute chose.

### 1. Détection et qualification (immédiat)

1. Écrire T0, qui a découvert quoi, comment (journal d'incident : [modele-post-mortem.md](modele-post-mortem.md), qui contient aussi le **modèle de registre des violations** que la procédure RGPD annonce).
2. **Geler les preuves** avant tout redéploiement :
   ```sh
   docker logs --since 168h "$APP" > /tmp/incident-app.log 2>&1
   docker exec -i "$DB" psql -U nuitsignal -d nuitsignal -c "\copy (select * from audit_events where created_at > now() - interval '30 days' order by created_at) to '/tmp/incident-audit.csv' csv header"
   docker exec -i "$DB" psql -U nuitsignal -d nuitsignal -c "\copy (select id, tenant_id, endpoint_id, delivery_id, event, status, outcome, attempts, received_at, processed_at from webhook_deliveries where received_at > now() - interval '30 days') to '/tmp/incident-livraisons.csv' csv header"
   docker cp "$DB":/tmp/incident-audit.csv . ; docker cp "$DB":/tmp/incident-livraisons.csv .
   docker exec "$DB" rm /tmp/incident-audit.csv /tmp/incident-livraisons.csv
   ```
   Le journal d'audit est en ajout seul (déclencheurs PostgreSQL) : il ne peut pas être altéré par l'application. Une fois la PR RGPD fusionnée, ajouter `retention_runs` (journal de la tâche de conservation) à l'extraction. Ces fichiers contiennent des **données personnelles** (noms dans les résumés d'audit) : les garder chiffrés, hors du VPS, et les supprimer à la clôture.
3. **Qualifier** : est-ce bien une atteinte à des données personnelles (destruction, perte, altération, divulgation, accès non autorisé) ? Concernent-elles des **utilisateurs** (nom, e-mail, hash de mot de passe), des **propriétaires de biens** saisis par eux, des **voyageurs** (jamais identifiés : aucune identité n'est stockée, voir l'inventaire) ?

### 2. Confinement (< 4 h)

| Geste | Comment | Détail |
|---|---|---|
| **Fermer tous les accès** | `delete from sessions; delete from remember_tokens;` | [fuite-de-secret.md](fuite-de-secret.md) § Sessions |
| **Couper les intégrations** | coupe-circuit PriceLabs (écran **Intégrations**), drapeaux `write.api` et `sync.scheduled` (**Paramètres › Compte & sécurité › Fonctions activées**), `PRICELABS_WRITE_ENABLED=false` + Redeploy | [pricelabs-ecriture-en-echec.md](pricelabs-ecriture-en-echec.md), [superhote-degrade.md](superhote-degrade.md) |
| **Renouveler les secrets exposés** | selon le secret | [fuite-de-secret.md](fuite-de-secret.md) |
| **Rotation de `APP_SECRET`** | **attention : elle ne « recrée » pas les clés API.** Elle les rend **illisibles** ; chaque propriétaire doit les **ressaisir** (nouvelles clés, après révocation chez le fournisseur). | [fuite-de-secret.md](fuite-de-secret.md) § `APP_SECRET` |
| **Révoquer les clés SuperHote et PriceLabs** | par l'utilisateur chez le fournisseur, puis **Supprimer la clé** / **Supprimer le jeton** dans NuitSignal | [fuite-de-secret.md](fuite-de-secret.md) § Clés API des propriétaires |
| **Isoler le serveur** si l'intrusion est sur le VPS | arrêter le service `app` (Coolify → Stop) ; ne **pas** supprimer volumes ni conteneurs (preuves) ; refaire un VPS sain à partir d'une sauvegarde ([restauration-sauvegarde.md](restauration-sauvegarde.md)) | |
| **Bloquer un compte** | `delete from sessions where user_id = '<id>'` puis changement de mot de passe imposé ; il n'y a pas de désactivation de compte dans l'application | |

### 3. Évaluation du risque (< 24 h)

Inventaire des données exposées : `docs/rgpd/inventaire-donnees.md` (PR RGPD) donne table par table ce que NuitSignal stocke. Combien de personnes, de quelle nature :
```sql
select count(*) as comptes, count(distinct tenant_id) as espaces from users;
select t.name as espace, count(*) as utilisateurs from users u join tenants t on t.id = u.tenant_id group by 1 order by 2 desc;
select tenant_id, count(*) as proprietaires_de_biens from owners where email is not null group by 1 order by 2 desc;
select count(*) as livraisons_30j from webhook_deliveries where received_at > now() - interval '30 days';
```
Ce qu'il faut garder en tête (inventaire) : aucune identité de voyageur n'est collectée volontairement (liste blanche à l'ingestion, masquage des journaux et des envois aux modèles) ; mots de passe en scrypt ; jetons hachés ; clés API chiffrées (AES-256-GCM) ; en revanche `chat_messages.content`, `owners.notes` et les libellés de relevés sont du **texte libre** qui peut contenir n'importe quoi. Évaluer : nature, volume, sensibilité, chiffrement effectif (la clé a-t-elle été exposée aussi ?), réversibilité. Décision de notifier : **à la responsable de traitement**, avec un juriste (point « à valider juridiquement » de la procédure RGPD).

### 4. Notification CNIL (< 72 h)

Elle se fait sur le téléservice de la CNIL, par la responsable de traitement. Ce que NuitSignal permet de **chiffrer** pour la notification : nombre d'espaces, d'utilisateurs, de propriétaires de biens concernés (requêtes de l'étape 3) ; dates (première exposition possible, prise de connaissance, fin) ; catégories de données ; mesures prises (étape 2) avec leurs heures. Un complément en plusieurs fois est possible. Consigner la notification (date, référence) dans le registre des violations.

### 5. Information des personnes et des clients (sans délai si risque élevé)

Les adresses sont celles de la base :
```sql
select t.name as espace, u.email, u.role from users u join tenants t on t.id = u.tenant_id order by t.name, u.role;
```
Envoi par Resend si disponible ([resend-en-panne.md](resend-en-panne.md) sinon : e-mail depuis la messagerie de l'exploitante). Contenu minimal : nature de la violation, conséquences probables, mesures prises, ce que la personne doit faire (changer son mot de passe, régénérer ses clés API chez PriceLabs / SuperHote / fournisseurs de modèles, et les ressaisir), contact. En tant que **sous-traitant** des données de réservation de ses clients, prévenir chaque client responsable de traitement **sans délai** (proposition : 24 h, à fixer dans le DPA) pour qu'il tienne ses propres délais.

### 6. Correction et retour d'expérience (< 30 jours)

Cause racine, correctif, test de non-régression, mise à jour de l'inventaire et du registre : [modele-post-mortem.md](modele-post-mortem.md).

## Mitigation

Voir étape 2 ci-dessus (confinement). Règles de conduite :
- **Ne pas détruire de preuve** : ni `docker system prune`, ni suppression de volumes, ni redéploiement avant d'avoir copié journaux et extraits d'audit.
- **Ne pas modifier le journal d'audit** (il refuse `UPDATE`, `DELETE` et `TRUNCATE`).
- **Ne pas conclure trop vite à l'absence de données** : « aucune identité de voyageur n'est stockée » est une propriété du produit ; elle ne dispense pas de vérifier ce qui a réellement été accédé.

## Retour à la normale et vérification

1. Accès fermés et secrets renouvelés (cases de [fuite-de-secret.md](fuite-de-secret.md) cochées, anciennes valeurs révoquées).
2. L'application est saine : `/api/health` `"status":"ok"`, écran **Santé de la plateforme** sans alerte ouverte, intégrations rouvertes dans l'ordre (lectures, coupe-circuit, `write.api`, `PRICELABS_WRITE_ENABLED`).
3. Aucune activité inconnue dans le journal d'audit depuis le confinement.
4. Le registre des violations est à jour : date et heure de prise de connaissance, description, données et personnes concernées, conséquences, mesures, décision de notifier et sa justification, date de notification.
5. Si le périmètre des données n'est pas sûr : restaurer depuis une sauvegarde antérieure à l'intrusion ([restauration-sauvegarde.md](restauration-sauvegarde.md)) et traiter les données postérieures comme à vérifier.

## Communication

- **Autorité** : la CNIL, dans les 72 h, par la responsable de traitement (étape 4).
- **Personnes concernées** : si le risque est élevé (étape 5).
- **Clients responsables de traitement** : sans délai (étape 5).
- **Propriétaires d'espace** : message factuel, sans détail technique exploitable ; ne jamais y mettre de secret.
- Garder une trace de chaque message envoyé (heure, destinataires, contenu).

## Post-mortem

[modele-post-mortem.md](modele-post-mortem.md), obligatoire. En plus : le registre des violations ; la violation était-elle détectable plus tôt (alerte de sécurité manquante) ; l'exercice à blanc de la procédure RGPD a-t-il été fait.

## Manques constatés

- **Aucune alerte de sécurité** (connexions en rafale, nouvel appareil, export massif) : détection par un tiers ou par un propriétaire seulement.
- **Aucune adresse IP ni appareil enregistrés** dans le journal d'audit : la provenance d'un accès ne peut pas être établie.
- **Pas de désactivation de compte** ni de déconnexion globale réservée à l'exploitante : le SQL de l'étape 2 est le seul moyen.
- **Pas de modèle de registre des violations dans l'application** : il vit dans [modele-post-mortem.md](modele-post-mortem.md) et doit être tenu hors de l'application.
- **Notification et information** : aucune fonction applicative d'envoi groupé ; messages composés à la main.
- Le texte de `docs/rgpd/incident-violation-de-donnees.md` annonce encore des runbooks `incident-*.md` « à écrire » et dit que la rotation de `APP_SECRET` « recrée » les clés API : à corriger à la fusion de la PR RGPD (ces gestes sont ici et dans [fuite-de-secret.md](fuite-de-secret.md), et la rotation **n'en recrée aucune**).
