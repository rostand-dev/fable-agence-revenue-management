# Fournisseur de modèle de langage en panne (repli déterministe)

> **Gravité par défaut : G3.** Le service continue : quand un modèle est indisponible, refusé, hors budget ou répond n'importe quoi, **chaque agent retombe sur sa version déterministe** (calculs et règles, sans modèle). La revue, les simulations, les décisions et les écritures fonctionnent à l'identique ; ce qui se perd, c'est la rédaction assistée par modèle (constats de marché rédigés, seconde lecture, avis des stratèges, chat).
> Aucune alerte d'exploitation n'existe pour cette situation. Le serveur ne détient **aucune** clé de modèle : chaque propriétaire saisit les siennes (Anthropic, OpenAI, Mistral, Agnes AI, 1min.AI) ; une panne n'atteint que les propriétaires qui utilisent le fournisseur touché.
> Voir aussi : [fuite-de-secret.md](fuite-de-secret.md) si une clé de modèle est exposée.

## Symptômes et détection

| Ce qu'on voit | Où |
|---|---|
| Dans le fil d'un dossier ou le journal des agents, un résumé « … composés par règles (repli : <cause>) » ou « … non effectuée (repli : <cause>) » | écran du dossier, **Équipe**, historique |
| `agent_runs.mode = 'DETERMINISTIC'` avec `fallback_reason` renseigné | base (requêtes ci-dessous) |
| Causes (`fallback_reason`, libellés affichés) | `NO_PROVIDER` aucune clé de modèle ; `BUDGET_CAP` plafond mensuel de dépense atteint ; `BUDGET_CALLS` plafond d'appels de la revue atteint ; `BUDGET_TOKENS` budget quotidien de jetons atteint ; `BUDGET` délai ou plafond d'appels de la tâche atteint ; **`PROVIDER_ERROR` fournisseur indisponible** ; **`INVALID_OUTPUT` sortie du modèle inexploitable** |
| Messages d'erreur côté fournisseur | « Clé API refusée par … » (401), « Solde ou quota épuisé chez … », « Trop de requêtes vers … », « Accès refusé par … » (403), « Réponse … illisible ou trop lente », « Délai total dépassé » |
| Revues plus longues que d'habitude | un appel de modèle peut attendre jusqu'à 25 s (45 s au total par tâche) avant le repli ; avec beaucoup d'appels, une revue s'allonge (et `JOBS_TIMEOUT_SECONDS` peut la déclarer en échec) |
| Tâche planifiée `llm-sync` en retard (registre des modèles : prix et disponibilité), alerte `job:llm-sync` | écran Santé ; [tache-planifiee-en-retard.md](tache-planifiee-en-retard.md) |
| Modèle « suspendu » | **IA & modèles › Catalogue** : un modèle sous 95 % de réussite observée sur 30 jours passe en « suspendu » (les pannes du fournisseur ne comptent pas) |

## Diagnostic pas à pas

1. **Quelle ampleur ?** Depuis quand, quelles causes, quels agents :
   ```sql
   select date_trunc('hour', created_at) as heure, mode, coalesce(fallback_reason, '-') as repli, count(*) as appels
   from agent_runs where created_at > now() - interval '24 hours' group by 1, 2, 3 order by 1 desc, 4 desc;
   ```
2. **Quel fournisseur, quel message ?**
   ```sql
   select provider, model, fallback_reason, left(error, 140) as erreur, count(*) as n, max(created_at) as derniere
   from agent_runs where fallback_reason in ('PROVIDER_ERROR', 'INVALID_OUTPUT') and created_at > now() - interval '24 hours'
   group by 1, 2, 3, 4 order by n desc limit 10;
   ```
   Un seul fournisseur, un seul message (« Clé API refusée ») : clé du propriétaire. Un fournisseur entier en erreur chez tous les propriétaires : panne chez lui. `INVALID_OUTPUT` sans erreur HTTP : le modèle répond, mais pas au format (changement de modèle ?) ; le banc de qualification le suspend à terme.
3. **Quels propriétaires ?**
   ```sql
   select t.name as espace, r.provider, count(*) as echecs
   from agent_runs r join tenants t on t.id = r.tenant_id
   where r.fallback_reason = 'PROVIDER_ERROR' and r.created_at > now() - interval '24 hours' group by 1, 2 order by 3 desc;
   ```
4. **Les clés sont-elles lisibles ?** (`APP_SECRET` changé = toutes illisibles, repli `NO_PROVIDER`) :
   ```sql
   select t.name as espace, c.provider, c.verified_at, c.updated_at from llm_credentials c join tenants t on t.id = c.tenant_id order by 1, 2;
   ```
   écran **IA & modèles › Clés fournisseurs** du propriétaire (état de chaque clé, test de connexion).
5. **Budgets** : écran **IA & modèles › Budget** (plafond mensuel et coût par agent) ; variables `AGENT_MAX_CALLS_PER_REVIEW` (80 par défaut ; 0 désactive les appels) et `AGENT_DAILY_TOKEN_BUDGET` (300000 par jour et par propriétaire, UTC ; 0 désactive) : un repli `BUDGET_*` n'est pas une panne.
6. **Le registre des modèles** (prix et disponibilité) : `select started_at, ok, left(stats::text, 200) from llm_sync_runs order by started_at desc limit 5;` ; fichier de prix : `LLM_PRICES_URL`.
7. **Le service du fournisseur** : sa page d'état, et le test depuis le VPS (toute réponse HTTP, même 401, prouve qu'il répond) :
   ```sh
   for u in https://api.anthropic.com https://api.openai.com https://api.mistral.ai; do printf '%s ' "$u"; curl -s -o /dev/null -w '%{http_code}\n' "$u"; done
   ```

## Mitigation

Rien n'est obligatoire : le repli déterministe est le comportement prévu. Les gestes ci-dessous réduisent la gêne.

1. **Laisser faire** si la panne est chez le fournisseur : les agents se rebranchent seuls à la revue suivante (un repli dû à une erreur du fournisseur est retenté ; un repli dû au budget ou à l'absence de clé ne l'est pas tant que la cause demeure).
2. **Clé refusée ou solde épuisé** : le propriétaire corrige chez le fournisseur et ressaisit sa clé : **IA & modèles › Clés fournisseurs**.
3. **Basculer de fournisseur** : le propriétaire peut choisir un autre modèle pour un agent (**IA & modèles › Agents**) parmi ceux de ses fournisseurs disposant d'une clé ; plusieurs cibles sont essayées dans l'ordre avant le repli.
4. **Panne longue qui ralentit les revues** : couper les appels de modèle pour toute la plateforme le temps de la panne : Coolify → **Environment Variables**, `AGENT_MAX_CALLS_PER_REVIEW=0`, **Redeploy**. Les agents restent en mode déterministe sans attendre le délai du fournisseur. **Remettre la valeur par défaut (80)** ensuite.
5. **`llm-sync` en échec** (registre des prix) : sans effet sur les décisions ; pour le taire, `LLM_SYNC_INTERVAL_HOURS=0` (tâche désactivée, jamais en retard). Un prix modifié dans le fichier public n'est de toute façon appliqué qu'après validation par l'exploitante.
6. **Modèle suspendu à tort** : relancer son banc de qualification (**IA & modèles › Catalogue**, réservé à l'exploitante : adresses de `LLM_ADMIN_EMAILS`).
7. **Ne pas** mettre de clé de modèle dans l'environnement du serveur : l'application n'en lit aucune (`ANTHROPIC_MODEL` ne choisit qu'un modèle de démarrage, avec la clé du propriétaire).

## Retour à la normale et vérification

1. `agent_runs` : la requête du § 1 montre `mode = 'LLM'` de nouveau sur les revues récentes, et plus de `PROVIDER_ERROR`.
2. Un dossier relancé (revue du logement) porte à nouveau « rédigés avec preuves numérotées » / « effectuée » au lieu de « repli ».
3. Si `AGENT_MAX_CALLS_PER_REVIEW` a été mis à 0 : **le remettre** (valeur par défaut 80, ou celle qui était posée) puis Redeploy ; vérifier qu'une revue refait des appels.
4. Si `LLM_SYNC_INTERVAL_HOURS` a été mis à 0 : le remettre (24 par défaut).
5. Écran **Catalogue** : aucun modèle « suspendu » à tort ; écran **Budget** : plafond mensuel non atteint.

## Communication

- Pas de message systématique : le service fonctionne. Informer seulement les propriétaires **concernés** (leur fournisseur ou leur clé) que les analyses rédigées sont momentanément remplacées par les versions calculées par règles, avec les mêmes chiffres.
  ```sql
  select t.name as espace, u.email from users u join tenants t on t.id = u.tenant_id
  where u.role = 'OWNER' and t.id in (select tenant_id from agent_runs where fallback_reason = 'PROVIDER_ERROR' and created_at > now() - interval '24 hours');
  ```
- Si la cause est un solde ou une clé épuisée : leur dire de vérifier leur offre chez le fournisseur (les plafonds de NuitSignal sont en euros par propriétaire et par mois).

## Post-mortem

Normalement non nécessaire (G3). Seulement si une revue a échoué ou si une décision a été prise sur un texte de repli non repéré. Utiliser [modele-post-mortem.md](modele-post-mortem.md) en version courte.

## Manques constatés

- **Aucune alerte** quand un fournisseur de modèle est en panne ou quand le taux de repli monte : détection par les requêtes ci-dessus ou par un propriétaire. Les replis ne passent ni par les alertes d'exploitation ni par les alertes d'exécution.
- **Pas de coupe-circuit par fournisseur de modèle** ni de drapeau dédié (les drapeaux US-013 ne couvrent que PriceLabs et SuperHote) : seule `AGENT_MAX_CALLS_PER_REVIEW=0` coupe tous les appels de modèle de la plateforme, avec redéploiement.
- **Pas de disjoncteur automatique** : un fournisseur en panne est rappelé à chaque appel (jusqu'à 25 s avant repli, 45 s au total par tâche).
- **Aucune clé de modèle de secours côté serveur** : par conception (confidentialité), un propriétaire sans clé utilisable n'a pas de modèle.
