# Resend en panne : e-mails et alertes non envoyés

> **Gravité par défaut : G2** si les alertes critiques ne peuvent plus joindre l'exploitante (elle devient aveugle), **G3** sinon. Resend envoie **tous** les e-mails de NuitSignal : alertes d'exploitation (à l'exploitante), alertes d'exécution PriceLabs (aux rôles décisionnaires), lien « Mot de passe oublié », confirmation d'inscription.
> Aucune alerte ne signale la panne de Resend elle-même : les alertes sont simplement **visibles dans l'application mais non envoyées**.
> Voir aussi : [fuite-de-secret.md](fuite-de-secret.md) si `RESEND_API_KEY` est exposée.

## Symptômes et détection

| Ce qu'on voit | Où |
|---|---|
| Plus aucun e-mail d'alerte alors que des alertes sont ouvertes | écran **Paramètres › Santé de la plateforme** : carte d'alerte « **Aucun e-mail envoyé** » (au lieu de « E-mail envoyé le … ») ; écran **Alertes** : « e-mail non envoyé » |
| Bandeau « **E-mail d'alerte inactif** (Resend non configuré : `RESEND_API_KEY` ou `EMAIL_FROM` absent, ou `LLM_ADMIN_EMAILS` vide) : les alertes ne sont visibles qu'ici » | écran Santé : c'est le cas de la **configuration** absente, pas d'une panne chez Resend |
| Journal `[e-mail] Resend a refusé l'envoi (HTTP <code>)` (niveau `error`) | refus par Resend : 401 clé invalide ou révoquée, 403 domaine non vérifié ou expéditeur refusé, 422 adresse ou contenu invalide, 429 quota ou débit, 5xx panne |
| Journal `[e-mail] envoi en échec <message>` | réseau, délai dépassé (10 s par envoi) |
| Journal `[e-mail] RESEND_API_KEY ou EMAIL_FROM manquant : message non envoyé` | variable absente (en production) |
| « Mot de passe oublié » : l'utilisateur ne reçoit rien ; inscription qui n'aboutit pas (la confirmation par e-mail est exigée : `SIGNUP_EMAIL_CONFIRMATION=true` par défaut) | retour d'un propriétaire |

```sh
docker logs --since 6h "$APP" 2>&1 | jq -c 'select(.msg|tostring|startswith("[e-mail]")) | {time,level,msg}' | tail -20
```

## Diagnostic pas à pas

1. **Les alertes sont-elles bien en attente d'envoi ?**
   ```sql
   -- alertes d'exploitation (à l'exploitante)
   select dedupe_key, severity, opened_at, notified_at, notify_count, notify_attempts, notify_attempted_at
   from platform_alerts where status <> 'RESOLVED' order by opened_at;
   -- alertes d'exécution ouvertes jamais notifiées
   select kind, severity, created_at, notify_attempts, notify_attempted_at
   from execution_alerts where status = 'OPEN' and notified_at is null order by created_at desc limit 20;
   ```
   `notify_attempts` à 5 : plafond atteint pour la fenêtre en cours (voir « Comportement de l'application »).
2. **La configuration est-elle en place ?** `docker exec "$APP" sh -c 'test -n "$RESEND_API_KEY" && echo clé-présente; test -n "$EMAIL_FROM" && echo expéditeur-présent; test -n "$LLM_ADMIN_EMAILS" && echo exploitante-présente'` (ne jamais afficher la valeur de la clé).
3. **Resend répond-il à cette clé ?** Envoyer un message de test **réel** avec la configuration du serveur (remplacer l'adresse ; un seul message) :
   ```sh
   docker exec "$APP" node -e "fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer '+process.env.RESEND_API_KEY,'Content-Type':'application/json'},body:JSON.stringify({from:process.env.EMAIL_FROM,to:[process.argv[1]],subject:'Test NuitSignal',text:'Test d envoi'})}).then(async r=>console.log(r.status, await r.text()))" adresse@exemple.fr
   ```
   200 : Resend accepte, le problème est ailleurs (boîte de réception, spam). 401 : clé invalide ou révoquée. 403 : domaine ou expéditeur non vérifié. 429 : quota. 5xx ou coupure : panne chez Resend.
4. **Côté Resend** : la page d'état de Resend, et son tableau de bord (domaine toujours « Verified », SPF et DKIM en place ; quota d'envoi du plan ; journal des e-mails de la veille).
5. **Délivrabilité** : e-mails acceptés mais non reçus = spam ou domaine : en-têtes SPF/DKIM de l'expéditeur `EMAIL_FROM`.

### Comportement de l'application (pour comprendre ce qui partira tout seul)

- **Alertes d'exploitation** (`platform_alerts`) : un e-mail par exploitant à l'ouverture, un rappel par jour au plus (3 rappels), 6 e-mails par heure au plus toutes clés confondues ; **5 tentatives au plus** par fenêtre de 24 h si Resend refuse, au moins 4 minutes entre deux ; le compteur repart à 0 24 h après la dernière tentative : **une alerte encore ouverte est de nouveau tentée le lendemain**. Au retour de Resend, les alertes ouvertes sont envoyées au passage suivant de `ops-watch` (5 minutes) dans la limite du plafond horaire.
- **Alertes d'exécution** (`execution_alerts`) : 5 envois au plus par alerte, 50 secondes minimum entre deux, relancés à chaque passage de la surveillance **mais seulement pour les alertes créées, ou tentées, depuis moins d'une heure**. Une alerte plus ancienne que cela quand Resend revient **ne sera plus envoyée** : elle reste visible dans l'écran **Alertes** et la pastille du menu.
- Sans Resend (variable absente), **aucune tentative** n'est faite ni comptée.

## Mitigation

1. **Surveiller à la main pendant la panne** : ouvrir l'écran **Santé de la plateforme** et l'écran **Alertes** (et la pastille du menu) au moins deux fois par jour (matin et soir). Les alertes y sont toutes, avec leur gravité.
2. **Clé invalide ou révoquée (401)** : régénérer une clé d'envoi dans Resend, la remplacer dans Coolify (Environment Variables, `RESEND_API_KEY`), **Redeploy**. Ne pas vider la variable (sans clé, aucun e-mail ne part).
3. **Domaine non vérifié (403)** : rétablir les enregistrements DNS (SPF, DKIM) demandés par Resend pour le domaine de `EMAIL_FROM` ; `EMAIL_FROM` doit être de la forme `NuitSignal <no-reply@votre-domaine.fr>`.
4. **Quota (429)** : attendre la fenêtre, ou changer de plan chez Resend. Le plafond de 6 alertes d'exploitation par heure protège déjà le quota.
5. **Panne chez Resend** : attendre ; rien à couper côté NuitSignal. Les envois qui échouent sont retentés par l'application comme décrit plus haut.
6. **Mot de passe oublié sans e-mail** : aucune commande applicative ne remplace le lien. En dernier recours, l'exploitante peut **fixer elle-même un nouveau mot de passe** sur demande **vérifiée** de la personne (identité confirmée par un autre canal), puis lui demander de le changer à sa connexion. Sur le VPS (le mot de passe n'apparaît ni dans la ligne de commande ni dans l'historique) :
   ```sh
   read -rsp 'Nouveau mot de passe provisoire (10 caractères au moins) : ' PW; echo
   HASH=$(printf '%s' "$PW" | docker exec -i "$APP" node -e "const c=require('node:crypto');const pw=require('node:fs').readFileSync(0,'utf8');const s=c.randomBytes(16);process.stdout.write('scrypt\$'+s.toString('hex')+'\$'+c.scryptSync(pw,s,64).toString('hex'))")
   unset PW
   echo "update users set password_hash = :'h' where email = :'e' returning email;" | docker exec -i "$DB" psql -U nuitsignal -d nuitsignal -v h="$HASH" -v e='adresse@exemple.fr'
   echo "delete from sessions where user_id = (select id from users where email = :'e'); delete from remember_tokens where user_id = (select id from users where email = :'e');" | docker exec -i "$DB" psql -U nuitsignal -d nuitsignal -v e='adresse@exemple.fr'
   ```
   Les sessions et les appareils « Rester connecté » (`remember_tokens`) de la personne sont fermés : un accès déjà ouvert n'est pas conservé. La première commande `psql` doit répondre une ligne (`returning email`) : zéro ligne = adresse inconnue. Le format `scrypt$<sel>$<empreinte>` est celui de `hashPassword` (`src/lib/auth.ts`). **Ce geste contourne le parcours normal et n'est pas journalisé dans le journal d'audit** (voir « Manques constatés ») : le noter dans le journal d'incident. Ne jamais envoyer le mot de passe provisoire par e-mail ni dans un message écrit.
7. **Inscription impossible** (confirmation par e-mail) : attendre le retour de Resend. `SIGNUP_EMAIL_CONFIRMATION=false` **ne doit pas** être mis en production : il crée le compte sans e-mail et rend repérables les adresses déjà inscrites (il est prévu pour les previews).
8. **Une alerte critique est restée sans e-mail** : la relayer à la main (prévenir les rôles décisionnaires de l'espace concerné : l'adresse du propriétaire d'espace est dans `users`).

## Retour à la normale et vérification

1. Le test de l'étape 3 du diagnostic répond 200 et le message arrive.
2. Les alertes d'exploitation ouvertes reçoivent leur e-mail dans les 5 à 10 minutes (`notified_at` renseigné) ; la requête du § 1 montre `notify_attempts` redescendu à 0 après un envoi réussi.
3. **Ce qui ne partira plus** : les alertes d'exécution de plus d'une heure non notifiées. Les lister et les traiter depuis l'écran **Alertes** (carte, bouton **Prendre en compte** ou action propre à chaque type) :
   ```sql
   select kind, severity, created_at, left(title, 90) as titre from execution_alerts where status = 'OPEN' and notified_at is null order by severity, created_at;
   ```
4. Les alertes ouvertes pendant la panne ont toutes été vues et traitées (écran Santé, écran Alertes) ; celles qui se sont résolues d'elles-mêmes sont dans « Dernières alertes résolues ».
5. Tester le lien « Mot de passe oublié » avec un compte de test.

## Communication

- **Propriétaires d'espace** : si le lien « Mot de passe oublié » ou la confirmation d'inscription a été indisponible plus de quelques heures, ou si des alertes d'exécution n'ont pas été envoyées : leur dire que les alertes restent visibles dans **Alertes** et que l'envoi est rétabli (ou que l'exploitante a traité les alertes critiques à la main).
  ```sql
  select t.name as espace, u.email from users u join tenants t on t.id = u.tenant_id where u.role = 'OWNER' order by t.name;
  ```
- Envoyer ce message **hors de Resend** (messagerie de l'exploitante) tant que Resend est en panne.

## Post-mortem

[modele-post-mortem.md](modele-post-mortem.md) si des alertes critiques sont restées sans envoi plus de 4 h. Propre à cette situation : combien d'alertes ont été manquées, combien de temps l'exploitante a été sans nouvelles ; faut-il un second canal (SMS, messagerie), une sonde extérieure indépendante de Resend, une seconde adresse dans `LLM_ADMIN_EMAILS` hébergée ailleurs.

## Manques constatés

- **Une seule voie d'alerte** : si Resend tombe, aucune alerte (d'exploitation comme d'exécution) n'atteint l'exploitante ; il n'y a ni SMS, ni messagerie, ni second prestataire. Les notifications de Coolify sur l'état du conteneur sont un canal **indépendant**, mais elles ne couvrent pas les alertes applicatives.
- **Aucune alerte « Resend ne répond plus »** : seul le texte de la carte d'alerte (« Aucun e-mail envoyé ») le dit.
- **Les alertes d'exécution de plus d'une heure ne sont plus relancées** au retour de Resend (par conception, pour éviter une salve d'anciennes alertes) : il faut les relire à l'écran.
- **Pas de réinitialisation de mot de passe par l'exploitante** dans l'application : la procédure d'urgence ci-dessus est manuelle et non journalisée.
