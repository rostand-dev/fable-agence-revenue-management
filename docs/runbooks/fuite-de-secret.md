# Fuite ou compromission de secret, et rotation

> **Gravité par défaut : G1** (un secret exposé s'exploite dès qu'il est lu). Aucune alerte ne détecte une fuite : c'est une personne qui la constate (alerte d'un fournisseur, secret collé dans une capture, un chat, un ticket, un journal, un téléphone ou un poste perdu, une personne qui quitte le projet).
> Si des **données personnelles** ont pu être lues ou copiées (base ou sauvegardes accessibles, accès au VPS), c'est aussi une **violation de données** : ouvrir en parallèle [violation-donnees-personnelles.md](violation-donnees-personnelles.md) (l'horloge de 72 h part à la prise de connaissance).
> Le dépôt est public : aucun secret n'y figure ; seuls les **noms** des variables y sont (`.env.example`, `docker-compose.yml`).

## Symptômes et détection

| Indice | Que vérifier |
|---|---|
| Un fournisseur signale un usage inhabituel d'une clé (PriceLabs, SuperHote, Resend, fournisseur de modèle) | la clé concernée : section « Clés API des propriétaires » ci-dessous |
| Prix modifiés chez PriceLabs sans action approuvée ; alerte d'exécution `DRIFT` inexpliquée | [pricelabs-ecriture-en-echec.md](pricelabs-ecriture-en-echec.md) en parallèle ; clé PriceLabs du propriétaire à révoquer |
| Réservations qui apparaissent ou changent sans événement chez SuperHote | secret de webhook (voir « Jetons de webhook ») |
| Connexions inconnues, mot de passe changé | journal d'audit (catégorie **Accès**) : `account.login`, `account.login_remembered`, `account.password_changed`, `account.logout_everywhere`, `access.denied` |
| Un secret (valeur, ou `.env`) est apparu dans un dépôt, une capture, un journal | traiter comme exposé : les journaux de l'application masquent les secrets (`LOG_PII_MASKING`, défaut `on`), mais jamais ceux d'un outil tiers |
| Une sauvegarde `.dump.enc` ou la copie externe est lisible par un tiers | `BACKUP_ENCRYPTION_KEY` + risque de violation de données |

Traces à examiner (lecture seule) :
```sql
select created_at, actor, type, left(summary, 120) as resume from audit_events
where type like 'account.%' or type like 'integration.%' or type = 'access.denied' or type = 'flag.changed'
order by created_at desc limit 50;
select created_at, left(id, 6) as debut, user_id, expires_at from sessions order by created_at desc limit 20;
```
**Ne jamais copier `sessions.id`** : c'est la valeur du cookie de session, en clair ; quiconque la lit peut se faire passer pour la personne. Ne jamais l'afficher en entier, ni la coller dans un message, un ticket ou le journal d'incident (6 caractères suffisent à repérer une ligne).

## Diagnostic pas à pas

1. **Quel secret ?** Les secrets de NuitSignal (aucun n'est dans le dépôt) :

   | Secret | Où il vit | Ce qu'il protège | Section |
   |---|---|---|---|
   | `APP_SECRET` (`SERVICE_PASSWORD_64_APPSECRET`) | Coolify (Environment Variables), gestionnaire de mots de passe | chiffre toutes les clés API enregistrées (AES-256-GCM) et les secrets de webhook ; sert aux empreintes de jetons SuperHote | `APP_SECRET` |
   | Clés API des propriétaires : PriceLabs et SuperHote (par logement), clés de modèles (par propriétaire et fournisseur) | base (chiffrées), chez le propriétaire | l'accès du propriétaire chez ces fournisseurs | Clés API des propriétaires |
   | `BACKUP_ENCRYPTION_KEY` (`SERVICE_PASSWORD_64_BACKUPKEY`) | Coolify, gestionnaire de mots de passe **hors du VPS** | lecture (et fabrication) des sauvegardes | `BACKUP_ENCRYPTION_KEY` |
   | Mot de passe PostgreSQL (`SERVICE_PASSWORD_POSTGRES`) | Coolify (`DATABASE_URL` de `app`, `POSTGRES_PASSWORD` de `db`) | accès à la base | Mot de passe Postgres |
   | Secret de webhook SuperHote (`whsec_…`) et jeton du compte SuperHote | base (chiffrés), SuperHote | authenticité des livraisons ; lecture du compte | Jetons de webhook |
   | `RESEND_API_KEY`, `PREVIEW_BASIC_AUTH_PASSWORD`, `DEMO_ACCOUNT_PASSWORD`, accès Coolify, SSH, GitHub | Coolify, chez leurs services | envoi d'e-mails, accès aux previews et à la démo, administration | Autres secrets |

2. **Portée** : qui a pu le voir, depuis quand (dater la première exposition possible), et ce qu'il donne **sans autre chose** : `APP_SECRET` seul est inutile sans copie de la base ; la base seule est inutilisable pour les clés API sans `APP_SECRET` ; les deux ensemble donnent **toutes les clés API en clair**.
3. **Preuves** : copier les journaux et un extrait du journal d'audit **avant** de redéployer (`docker logs --since 72h "$APP" > /tmp/incident-app.log 2>&1`).
4. **Le service est-il exposé ?** Le port de la base ne doit pas être publié :
   ```sh
   docker ps --format '{{.Names}}  {{.Ports}}' | grep -E 'app-|db-'      # db : « 5432/tcp » sans « 0.0.0.0: » devant
   ```

## Mitigation

**Principe** : d'abord **couper** (empêcher l'usage du secret), ensuite **remplacer** (rotation), enfin **révoquer à la source** (le secret exposé ne vaut plus rien). Journaliser chaque geste avec l'heure dans le journal d'incident.

### Sessions : fermer tous les accès ouverts

Si un accès au compte ou au serveur est en cause :
```sql
delete from sessions;           -- toutes les connexions ouvertes : tout le monde doit se reconnecter
delete from remember_tokens;    -- tous les appareils « Rester connecté »
```
Pour un seul utilisateur : `delete from sessions where user_id = (select id from users where email = '<adresse>'); delete from remember_tokens where user_id = (select id from users where email = '<adresse>');`. Un propriétaire peut le faire lui-même : **Paramètres › Compte & sécurité › Se déconnecter partout** (`account.logout_everywhere`). Puis faire **changer les mots de passe** exposés (écran Compte & sécurité, ou « Mot de passe oublié » : nécessite Resend, sinon [resend-en-panne.md](resend-en-panne.md)).

### Couper l'écriture et les lectures le temps de la rotation

- **PriceLabs** : écran **Intégrations → Activer le coupe-circuit** (immédiat) ; pour toute la plateforme, `PRICELABS_WRITE_ENABLED=false` + Redeploy ([pricelabs-ecriture-en-echec.md](pricelabs-ecriture-en-echec.md), § Mitigation).
- **Lectures** : **Paramètres › Compte & sécurité › Fonctions activées** → « Lectures planifiées des intégrations » (`sync.scheduled`) coupée au niveau de l'intégration concernée.

### `APP_SECRET`

`APP_SECRET` n'a **pas de rotation transparente** : le code n'embarque aucun outil de rechiffrement. La changer rend **illisibles** toutes les clés API et tous les secrets de webhook enregistrés ; chaque propriétaire doit les **ressaisir**. À décider en connaissance de cause :

| Cas | Décision |
|---|---|
| `APP_SECRET` exposée, **base et sauvegardes non exposées** | Rotation à planifier **le jour même** (la valeur seule ne déchiffre rien) ; les propriétaires ressaisissent leurs clés à leur rythme. |
| `APP_SECRET` **et** accès à la base ou à une sauvegarde (copie possible) | Rotation **immédiate**, et **toutes les clés API sont à révoquer chez leurs fournisseurs** : la copie chiffrée existe et l'ancienne `APP_SECRET` la déchiffre pour toujours. |

Procédure, **dans cet ordre** :
1. **Sauvegarde fraîche** : `docker exec "$DB" sh /backup/backup.sh`. **Garder l'ancienne valeur** de `APP_SECRET`, étiquetée « ancienne, exposée le <date> », dans le gestionnaire de mots de passe : toute sauvegarde antérieure ne se relit (clés API incluses) qu'avec elle ([restauration-sauvegarde.md](restauration-sauvegarde.md)).
2. **Retirer les webhooks SuperHote tant que l'ancienne valeur est en place** : pour chaque compte SuperHote, onglet SuperHote d'un de ses logements → **Désactiver les webhooks** (supprime le webhook chez SuperHote **et** le point de réception). Après la rotation, ce geste ne retrouverait plus le webhook (l'empreinte du jeton dépend d'`APP_SECRET`) : l'ancien webhook continuerait de livrer vers une adresse qui répond 500 (« secret de webhook illisible »), ce qui nourrirait l'alerte `http-5xx`. Liste des webhooks à retirer :
   ```sql
   select t.name as espace, w.url, w.created_at from superhote_webhooks w join tenants t on t.id = w.tenant_id order by t.name;
   ```
3. **Fermer les sessions** (§ ci-dessus) si l'exposition le justifie.
4. **Nouvelle valeur** : `openssl rand -hex 32` (64 caractères ; 16 au minimum sont exigés). Dans Coolify → **Environment Variables** du service, remplacer `SERVICE_PASSWORD_64_APPSECRET` (la valeur lue par `docker-compose.yml` pour `APP_SECRET`), puis **Redeploy**. Ne jamais la coller dans un message, un ticket ou le dépôt.
5. **Constater l'effet** : les lectures échouent avec « La clé enregistrée est illisible (APP_SECRET a changé ?). Saisissez-la de nouveau. » (alerte `integration:*` possible), et l'écran **IA & modèles** ne trouve plus de clé utilisable : les agents passent en repli déterministe ([fournisseur-llm-en-panne.md](fournisseur-llm-en-panne.md)). La connexion, les mots de passe (scrypt) et les sessions ne dépendent pas d'`APP_SECRET`.
6. **Qui doit ressaisir quoi** : noter l'**heure de la rotation** (le Redeploy de l'étape 4) puis lister les clés **pas encore ressaisies**, c'est-à-dire dont la date d'enregistrement est antérieure à cette heure (`connectedAt` est écrit à chaque « Vérifier et connecter » ; `llm_credentials.updated_at` à chaque enregistrement de clé de modèle) :
   ```sql
   -- remplacer '<date de rotation>' par l'heure du Redeploy, au format 2026-12-10 14:30+00
   select t.name as espace, p.name as logement, 'PriceLabs' as cle, p.pricelabs->>'connectedAt' as saisie_le
   from properties p join tenants t on t.id = p.tenant_id
   where not p.is_demo and p.pricelabs->>'apiKeyEnc' is not null
     and (p.pricelabs->>'connectedAt')::timestamptz < '<date de rotation>'
   union all
   select t.name, p.name, 'SuperHote', p.superhote->>'connectedAt'
   from properties p join tenants t on t.id = p.tenant_id
   where not p.is_demo and p.superhote->>'apiKeyEnc' is not null
     and (p.superhote->>'connectedAt')::timestamptz < '<date de rotation>'
   union all
   select t.name, l.provider, 'Modèle de langage', l.updated_at::text
   from llm_credentials l join tenants t on t.id = l.tenant_id
   where l.updated_at < '<date de rotation>'
   order by 1, 2;
   ```
   Chaque ligne est une clé à ressaisir ; les espaces listés sont ceux à prévenir (adresses : § Communication). Une clé enregistrée avant l'introduction de `connectedAt` n'a pas cette date (`saisie_le` vide, la comparaison l'exclut) : la contrôler à la main. Si la requête échoue sur une date mal formée, vérifier le format de `<date de rotation>`.
   Chaque propriétaire : onglet PriceLabs et onglet SuperHote de chaque logement (**Supprimer la clé** / **Supprimer le jeton** puis **Vérifier et connecter**), puis **IA & modèles › Clés fournisseurs**, puis **Activer les webhooks**.
7. **Révoquer à la source** (cas « copie chiffrée exposée ») : chaque propriétaire régénère sa clé chez PriceLabs, son jeton chez SuperHote (Plateformes → API), ses clés chez les fournisseurs de modèles ; la ressaisie se fait avec les **nouvelles** valeurs.
8. Rouvrir (drapeau, coupe-circuit) lorsque chaque lecture réussit.

### Clés API des propriétaires (PriceLabs, SuperHote, modèles)

La clé appartient au **propriétaire** : lui seul la régénère chez le fournisseur.
1. **Couper** (ci-dessus) l'écriture PriceLabs et les lectures de l'intégration concernée.
2. **Retirer la copie stockée** : onglet PriceLabs du logement → **Supprimer la clé** ; onglet SuperHote → **Supprimer le jeton** (retire aussi le webhook si aucun autre logement du compte n'utilise ce jeton) ; **IA & modèles › Clés fournisseurs** → **Supprimer ma clé**. Une session rétablie par « Rester connecté » doit d'abord confirmer le mot de passe pour toucher à une clé API.
3. **Régénérer chez le fournisseur** (PriceLabs : compte principal, API activée ; SuperHote : Plateformes → API, droits `rentals.read`, `calendar.read`, `reservations.read`, `public-api:webhooks.manage` ; fournisseur de modèle : console du fournisseur) ; l'ancienne clé est ainsi **révoquée**.
4. **Ressaisir** la nouvelle (**Vérifier et connecter**), **relire** (**Relire PriceLabs maintenant** / **Relire SuperHote maintenant**), réactiver les webhooks.
5. **Vérifier l'usage de l'ancienne clé** chez le fournisseur (journal d'accès de PriceLabs / SuperHote) et, pour PriceLabs, les modifications faites : `DRIFT` et audit des écritures ([pricelabs-ecriture-en-echec.md](pricelabs-ecriture-en-echec.md)).
6. Aucune clé de modèle n'est détenue par le serveur : une fuite de clé de modèle ne touche que le propriétaire concerné (et son plafond de dépense).

### `BACKUP_ENCRYPTION_KEY`

Exposée, elle permet de **lire** toute sauvegarde dont on a le fichier **et d'en fabriquer une valide** (`docs/sauvegardes.md` : à garder hors du VPS). Il n'existe pas de rechiffrement : une nouvelle clé ne protège que les **nouvelles** sauvegardes.
1. **Nouvelle clé** : `openssl rand -hex 32` (32 caractères au moins sinon `backup.sh` refuse). Coolify → Environment Variables → `SERVICE_PASSWORD_64_BACKUPKEY` → **Redeploy**. La copier **tout de suite** dans le gestionnaire de mots de passe, **hors du VPS**, étiquetée avec la date.
2. **Nouvelle sauvegarde** puis test : `docker exec "$DB" sh /backup/backup.sh` ; `docker exec "$DB" sh /backup/verify-latest.sh` (doit finir par « Test de restauration réussi »).
3. **Anciennes sauvegardes** : toutes celles faites avec l'ancienne clé restent lisibles par qui a la clé **et** les fichiers. Si les fichiers (VPS, copie externe) ont pu être pris : les considérer comme **exposées** (violation de données possible : [violation-donnees-personnelles.md](violation-donnees-personnelles.md)). Une fois une sauvegarde saine faite avec la nouvelle clé : **supprimer les anciens fichiers** du volume et de la copie externe (`rm /backups/nuitsignal-<horodatage>.*` dans le conteneur `db`, `rclone delete` côté stockage) ; garder l'ancienne clé dans le gestionnaire seulement tant qu'on garde un fichier chiffré avec elle. Pour relire une ancienne sauvegarde : `docker exec -e BACKUP_ENCRYPTION_KEY='<ancienne clé>' "$DB" sh /backup/restore.sh …` (variable d'environnement de la seule commande).
4. **Contrôler l'accès au stockage externe** (rclone : identifiants du bucket) ; les régénérer s'ils ont fuité avec la clé.
5. La rotation consomme la profondeur de l'historique de restauration : noter dans le journal d'incident la date de la première sauvegarde saine.

### Mot de passe Postgres

La base n'est pas publiée sur Internet (service `db` du `docker-compose.yml` sans `ports`) : le risque réel est l'accès au VPS ou à Coolify. Le mot de passe stocké **dans la base** est celui du **premier démarrage** : changer `SERVICE_PASSWORD_POSTGRES` dans Coolify ne le change pas dans PostgreSQL ; il faut changer les **deux**.
1. Nouvelle valeur **sûre pour une URL** (elle entre dans `DATABASE_URL`) : `openssl rand -hex 24`.
2. Préparer l'étape 3 (Coolify ouvert sur la variable, valeur prête dans le presse-papiers) **avant** de commencer, puis enchaîner les étapes 2 et 3 **sans pause** : le pool de connexions de l'application (`pg`) ferme ses connexions inactives après 10 s par défaut ; dès qu'il en rouvre une avec l'ancien mot de passe, il est refusé tant que `DATABASE_URL` n'a pas changé. Dans la base : `docker exec -it "$DB" psql -U nuitsignal -d nuitsignal` puis, dans la session, `\password nuitsignal` (saisie masquée, jamais dans la ligne de commande ni l'historique du shell).
3. Immédiatement après : dans Coolify → Environment Variables → `SERVICE_PASSWORD_POSTGRES` = la même valeur, puis **Redeploy** (`app` reprend `DATABASE_URL`, `db` reçoit `POSTGRES_PASSWORD`, sans effet sur une base déjà initialisée). Coupure de l'ordre d'une minute.
4. Vérifier : `curl -s https://<domaine>/api/health` (`"database":"ok"`), `docker logs --since 5m "$APP" 2>&1 | grep -c 'password authentication failed'` (0).
5. Chercher les connexions étrangères pendant l'exposition :
   ```sql
   select usename, client_addr, application_name, backend_start, state from pg_stat_activity where datname = 'nuitsignal' order by backend_start;
   ```
   (les connexions légitimes viennent du réseau Docker interne). Le rôle `nuitsignal_app` (RLS) n'a pas de mot de passe et ne peut pas se connecter (`NOLOGIN`).
6. Les scripts de sauvegarde, dans le conteneur `db`, passent par le socket local et n'utilisent pas ce mot de passe.

### Jetons de webhook SuperHote

Le **secret de webhook** (`whsec_…`) sert à vérifier la signature HMAC-SHA256 de chaque livraison ; connu d'un tiers, il permet de **fabriquer des livraisons** acceptées (réservations créées, modifiées, annulées à tort). L'**identifiant** dans l'URL (`/api/webhooks/superhote/whk_…`) n'est pas un secret d'authentification (la signature l'est). SuperHote ne renvoie le secret **qu'une fois**, à la création : il n'y a pas de rotation en place.
1. **Rotation** : onglet SuperHote du logement → **Désactiver les webhooks** (supprime le webhook chez SuperHote et le point de réception, **donc l'ancien secret**), puis **Activer les webhooks** (nouveau webhook, nouvelle adresse, nouveau secret chiffré). Concerne tous les logements du compte SuperHote.
2. **Retrouver les livraisons suspectes** depuis la date d'exposition :
   ```sql
   select received_at, event, status, outcome, external_id, left(error, 80) as erreur from webhook_deliveries
   where received_at > '<date d''exposition>' order by received_at;
   select created_at, kind, source, external_id from reservation_changes where source = 'WEBHOOK' and created_at > '<date d''exposition>' order by created_at;
   ```
3. **Rétablir la vérité** : onglet SuperHote → **Relire SuperHote maintenant** (la réconciliation rapproche NuitSignal de SuperHote). Une livraison fabriquée ne peut pas être distinguée d'une vraie par la seule signature une fois le secret connu : la relecture est la référence.
4. **Jeton API du compte SuperHote** : voir « Clés API des propriétaires ».

### Autres secrets

- **`RESEND_API_KEY`** : régénérer dans le tableau de bord Resend (révoque l'ancienne), la remplacer dans Coolify, **Redeploy**. Pendant le trou, aucun e-mail ne part ([resend-en-panne.md](resend-en-panne.md)).
- **`PREVIEW_BASIC_AUTH_PASSWORD`**, **`DEMO_ACCOUNT_PASSWORD`** : environnements de test et de démonstration seulement ; les changer dans Coolify et redéployer ; ne jamais les réutiliser en production.
- **Accès Coolify, SSH du VPS, GitHub** : changer les mots de passe, **révoquer les jetons d'API et les clés SSH** des appareils perdus, activer la double authentification. Un accès à Coolify donne accès à **toutes** les variables ci-dessus : après une compromission de Coolify ou du VPS, **tous** les secrets sont à renouveler (dans l'ordre : `BACKUP_ENCRYPTION_KEY`, mot de passe Postgres, `APP_SECRET`, `RESEND_API_KEY`, clés API des propriétaires).

## Retour à la normale et vérification

1. Chaque secret exposé a été **remplacé** et son ancienne valeur **révoquée à la source** (fournisseur, Resend, stockage). Ne cocher « fait » qu'après avoir vérifié que l'ancienne valeur ne fonctionne plus.
2. `curl -s https://<domaine>/api/health` : `"status":"ok"` ; écran **Santé de la plateforme** : tâches « À l'heure », pas d'alerte `integration:*` ouverte.
3. Chaque propriétaire a ressaisi ses clés : la requête de § `APP_SECRET`, point 6, ne renvoie plus aucune ligne (aucune clé enregistrée avant la rotation) ; une lecture réussit (**Relire … maintenant**).
4. Une sauvegarde saine existe avec la nouvelle clé (`LAST_SUCCESS`) et `verify-latest.sh` a réussi.
5. Rouvrir dans l'ordre : lectures (`sync.scheduled`), coupe-circuit, drapeau `write.api`, puis `PRICELABS_WRITE_ENABLED=true` s'il avait été fermé.
6. Consulter le journal d'audit (catégorie **Accès** et **Intégrations**) sur la période d'exposition : rien d'anormal, ou documenter ce qui l'est.

## Communication

- **Propriétaires concernés** : ceux dont les clés sont à ressaisir ou ont été exposées (voir la requête du § `APP_SECRET`, point 6, qui liste les clés non ressaisies), avec ce qu'ils doivent faire (régénérer, ressaisir, changer leur mot de passe) et ce qui a été fait (accès fermés, clés révoquées, écriture coupée jusqu'à vérification).
  ```sql
  select t.name as espace, u.email from users u join tenants t on t.id = u.tenant_id where u.role = 'OWNER' order by t.name;
  ```
- **Fournisseurs** (PriceLabs, SuperHote, Resend) : si leur clé de l'exploitante est en cause, les prévenir et demander le journal d'accès.
- **Violation de données personnelles** : si des données ont pu être lues, suivre [violation-donnees-personnelles.md](violation-donnees-personnelles.md) (notification CNIL sous 72 h, information des clients responsables de traitement).
- Ne jamais citer le secret dans le message.

## Post-mortem

[modele-post-mortem.md](modele-post-mortem.md), toujours (G1). Propre à cette situation : comment le secret a fuité (cause racine, pas la personne) ; entre la fuite et la détection, combien de temps ; usages constatés ; ce qui empêche la récidive (le gestionnaire de mots de passe, des captures sans secret, des journaux masqués) ; inventaire des secrets mis à jour.

## Manques constatés

- **Aucune rotation applicative d'`APP_SECRET`** : pas d'outil de rechiffrement ; chaque clé est à ressaisir. Un mécanisme à deux clés (ancienne et nouvelle) permettrait une rotation sans interruption : non développé.
- **Les sauvegardes ne se rechiffrent pas** avec une nouvelle `BACKUP_ENCRYPTION_KEY` (pas d'outil dans `scripts/backup/`).
- **Aucun secret de webhook en rotation en place** : désactiver puis réactiver crée un nouveau webhook chez SuperHote.
- **Aucune alerte de sécurité** (connexions en rafale, nouvel appareil, export massif) ni détection de secret dans les journaux ; la détection d'une fuite dépend d'un tiers.
- **Pas de commande applicative de révocation globale des sessions** réservée à l'exploitante : le SQL ci-dessus est le seul moyen de fermer tous les accès d'un coup (un utilisateur ne ferme que les siens).
