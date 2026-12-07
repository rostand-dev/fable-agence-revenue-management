# Routeur LLM « le moins cher adapté » (PR 1 : registres et coût ; PR 2 : routeur, clés par fournisseur, aptitude)

Plan de référence : `plan-routeur-llm.md` (version 5, document du projet Claude « Fable-Agence-RM », absent du dépôt). Cette PR pose les **registres** et la **trace du coût** ; elle ne change **aucun comportement des agents** (le choix du modèle vient avec la PR 2).

## Ce que contient la PR 1

| Brique | Où | Rôle |
|---|---|---|
| Catalogue des 5 modèles | `src/lib/llm-registry/catalog.ts` | Identifiants API figés, gamme (éco, intermédiaire, premium), table de correspondance vers le fichier de prix LiteLLM. Les alias mouvants (`-latest`) ne sont jamais routés. |
| Prix | `prices.ts`, `sync.ts` | Lecture du fichier open source LiteLLM, surcharges `LLM_PRICE_OVERRIDES`, palier de prompt long. Première observation : enregistrée. Prix modifié : **signalé « à vérifier »**, appliqué après validation (`price-validation.ts`). Surcharge de l'exploitant : appliquée directement. |
| Disponibilité | `availability.ts`, `sync.ts` | Listes officielles des fournisseurs (Anthropic : `lifecycle`, `retires_at`, tailles, JSON structuré ; Mistral ; OpenAI). Modèle retiré ou absent : exclu immédiatement ; déprécié : exclu 7 jours avant son retrait. Une liste en erreur ne fait jamais conclure qu'un modèle a disparu. |
| Coût réel | `pricebook.ts`, `agents/runner.ts`, `agents/gateway.ts` | Chaque appel d'agent enregistre `cost_usd` (tous les essais, chacun au prix de son modèle) et `price_snapshot_id`. **Prix inconnu : null, jamais un chiffre inventé.** |
| Plafond mensuel | `cap.ts` | Réglage en euros par propriétaire (`tenants.settings.llmMonthlyCapEur`), **vide par défaut = aucun plafond**. Son application (alerte à 80 %, arrêt à 100 %) vient avec le routeur. |
| Job | `job.ts`, `src/instrumentation-node.ts` | Au démarrage puis contrôle horaire ; ne synchronise que si la dernière passe a plus de `LLM_SYNC_INTERVAL_HOURS`. Relecture de la disponibilité aussi à chaque enregistrement de clé. |

## Tables (migration `0034_llm_registres.sql`, idempotente)

- `llm_models` : un modèle, son fournisseur, sa gamme, son état (`UNKNOWN`, `ACTIVE`, `DEPRECATED`, `RETIRED`, `ABSENT`), ses tailles, le support du JSON structuré.
- `llm_price_snapshots` : historique des prix (USD par million de jetons). Prix en vigueur = dernier `VALIDATED`. Au plus un changement `PENDING` par modèle.
- `llm_sync_runs` : journal des synchronisations.
- `agent_runs` : colonnes `cost_usd`, `cost_estimated_usd` (renseignée à partir de la PR 2), `price_snapshot_id`.

## Variables d'environnement ajoutées

Décrites une à une dans `.env.example` et `docker-compose.yml` : `MISTRAL_API_BASE`, `AGNES_API_BASE` (ajoutée avec Agnes AI, voir plus bas), `ONEMINAI_API_BASE`, `LLM_PRICES_URL`, `LLM_PRICE_OVERRIDES`, `LLM_SYNC_INTERVAL_HOURS` (0 = job coupé, utilisé en CI), `LLM_USD_EUR_RATE`.

## Limites connues de cette PR

- La disponibilité n'est lue qu'avec les clés **enregistrées par les propriétaires** (jamais une clé du serveur). OpenAI et Mistral restent `UNKNOWN` tant que le propriétaire n'a pas saisi la clé correspondante.
- L'identifiant figé `mistral-small-2603` est celui du fichier LiteLLM ; il n'est routable qu'une fois listé par Mistral avec une clé de propriétaire.
- La disponibilité d'un modèle est **globale** (déduite de toutes les clés enregistrées, 3 par fournisseur au plus) : un modèle n'est déclaré absent que si aucune clé ne le voit. L'accès propre à chaque propriétaire se vérifie, en PR 2, avec la liste personnelle de sa clé.
- Aucune redirection HTTP n'est suivie vers les fournisseurs ni vers le fichier de prix. `LLM_PRICES_URL` et les `*_API_BASE` sont fournis par l'exploitant : ils ne doivent pointer que vers des adresses de confiance.
- Après un échec de synchronisation, nouvel essai au bout d'une heure ; le droit de lancer une passe est pris par une insertion conditionnelle atomique (deux instances ne la lancent jamais en double).

---

## PR 2 : routeur, clés par fournisseur, aptitude

### Ce que fait le routeur
- **Plus aucune clé de modèle sur le serveur** : `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` et `OPENAI_MODEL` sont supprimées (code, `.env.example`, `docker-compose.yml`, CI). Chaque propriétaire saisit **sa** clé par fournisseur (Anthropic, OpenAI, Mistral, Agnes AI, 1min.AI ; chiffrées avec `APP_SECRET`). Ses données ne partent que vers un fournisseur pour lequel il a saisi sa clé ; sans clé : mode déterministe, message clair (Intégrations).
- **Choix de la cible** (fonction pure `route()`) : choix manuel de l'agent (prioritaire, une cible) → candidats = modèles routables (ni alias, ni retiré, ni sans prix), listés par la clé du propriétaire, du niveau de la tâche et **qualifiés** → coût estimé (jetons typiques × prix validé) → coût effectif (+ risque d'échec × coût de la montée de niveau) → tri (égalité : le plus fiable, puis le plus rapide) → au plus 3 cibles de niveaux croissants → plafond mensuel.
- **Profils** : Lina, Elias, Hugo, Noor et Théo (bilan mensuel, lecture des mesures) = économique d'abord avec montée de niveau ; Victor (audit) = premium, jamais rétrogradé ; chat = économique, sans montée, Anthropic seulement (flux).
- **Démarrage sans régression** : aucun modèle qualifié pour la tâche → `ANTHROPIC_MODEL` avec la clé Anthropic du propriétaire. Sans clé Anthropic : mode déterministe (jamais un autre fournisseur à l'insu du propriétaire).
- **Trace** : chaque exécution écrit `trace.route` (raison, modèles retenus), le coût estimé avant l'appel et le coût réel ; le chat trace aussi son coût.
- **Plafond mensuel (€)** : vide par défaut. À 100 %, plus aucun appel de modèle jusqu'au 1er du mois suivant (repli déterministe tracé `BUDGET_CAP`, sans erreur). L'alerte à 80 % est calculée (`capState`) et s'affiche en PR 3. Conversion au taux `LLM_USD_EUR_RATE`.

### Aptitude (qualification)
- Statuts par (modèle, tâche) : non évalué (pas de ligne) → qualifié → suspendu. Table `llm_qualifications` (migration `0035`, idempotente ; la clé de `llm_credentials` devient `(tenant_id, provider)`).
- **Banc d'évaluation** (`bench.ts`) : lancé **à la demande uniquement** (bouton « Tester ce modèle », PR 3), jamais en CI ; cas **synthétiques** (logements de démonstration), clé de la personne qui clique, coût estimé affiché avant. Qualifié à partir de 95 % de cas valides (schéma + garde-fous). Une panne du fournisseur interrompt le banc sans rien écrire. Résultat partagé par tous les comptes. **Limite de débit (HTTP 429)** (`bench-pace.ts`) : le banc ne s'arrête pas au premier refus, il patiente (délai `Retry-After` du fournisseur, sinon 15 s, 30 s, 60 s), reprend le même appel et espace ensuite ses appels (4 s, doublé à chaque refus, 30 s au plus) ; 3 reprises par appel, 5 minutes d'attente après refus et 10 minutes en tout (attentes et espacements) au plus, puis le test s'arrête sans rien enregistrer ; l'intervalle est divisé par deux après 3 réussites de suite. Un 429 « quota épuisé » (OpenAI, Mistral, Agnes) est un solde épuisé : jamais repris. `Retry-After` n'est lu que chez Agnes ; ailleurs, le repli 15/30/60 s s'applique. Un appel refusé n'est pas facturé. Le banc enregistre aussi, par tâche, la cause des cas échoués (JSON invalide, schéma ou garde-fou, réponse coupée, délai) ; la carte du modèle l'affiche (« Pourquoi N tâches sont suspendues »). Constaté chez Agnes AI : une dizaine d'appels d'affilée suffisent à atteindre la limite de certaines offres.
- **Suspension automatique** : un modèle qualifié passe suspendu si sa réussite observée (réponses valides / invalides ; les pannes ne comptent pas) tombe sous 95 % sur 30 jours avec au moins 20 appels, comptés depuis sa dernière évaluation. Passe horaire, coupée avec `LLM_SYNC_INTERVAL_HOURS=0`.

### Variables d'environnement
- Supprimées : `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENAI_MODEL` (à retirer dans Coolify).
- `ANTHROPIC_MODEL` : modèle de démarrage (défaut `claude-sonnet-5-5`). `OPENAI_API_BASE`, `ANTHROPIC_API_BASE`, `MISTRAL_API_BASE`, `ONEMINAI_API_BASE` : adresses des API (tests).
- `DEMO_ACCOUNT_LLM_KEY` (tests/CI uniquement) : clé factice enregistrée pour le compte de démo, acceptée seulement si `ANTHROPIC_API_BASE` est local.

### Avant déploiement
Saisir sa propre clé Anthropic sur chaque compte (staging, production), sinon ses agents passent en mode déterministe ; retirer les variables supprimées dans Coolify.

### Limites
- Le chat répond avec tous les fournisseurs : Anthropic d'abord (clé du propriétaire), repli sur les autres fournisseurs s'il n'a pas de modèle Anthropic qualifié ; un choix manuel (modèle testé) est honoré quel que soit le fournisseur. Les réponses arrivent en flux pour Anthropic, OpenAI, Mistral et Agnes AI (texte libre, jamais de mode JSON) ; un fournisseur sans flux répond d'un bloc. Une coupure en cours de flux garde le texte déjà reçu. Sans aucune clé, le chat répond par règles.
- L'alerte à 80 %, l'écran des modèles, le bouton « Tester ce modèle » et le réglage du plafond arrivent en PR 3.
- Plafond : un modèle sans prix connu compte pour 0 (jamais une valeur inventée) et n'est donc pas plafonné ; deux revues ou chats simultanés peuvent dépasser le plafond d'un appel (dépassement borné, pas de verrou). La remise à zéro se fait le 1er du mois à 00h00 UTC (01h ou 02h à Paris).
- Une clé refusée (401) chez un fournisseur laisse la passerelle essayer les autres clés du même propriétaire : ses données ne vont jamais qu'à ses propres fournisseurs.
- Tant qu'aucun modèle n'est qualifié (le bouton « Tester ce modèle » arrive en PR 3), OpenAI et Mistral ne sont pas utilisés en automatique : seul le démarrage sans régression (Anthropic) s'applique, ou un choix manuel.
- Le banc écrit un verdict partagé par tous les comptes : son déclenchement sera réservé et son coût tracé en PR 3.

## PR 3 : écran « Modèles », plafond, coûts

Depuis la restructuration de la navigation, l'écran unique est devenu le hub « IA & modèles » (`/modeles`) et quatre pages : Clés fournisseurs (`/modeles/cles`, auparavant dans Intégrations), Agents (`/modeles/agents`, auparavant dans les Réglages), Budget (`/modeles/budget`) et Catalogue (`/modeles/catalogue`).

Rubriques (menu Paramètres, IA & modèles) :

- **Plafond mensuel en euros** : saisie vide = aucun plafond. Le taux appliqué (`LLM_USD_EUR_RATE`, défaut 0,92) est affiché à côté. Alerte à 80 % (aussi sur le hub IA & modèles, Clés fournisseurs, Agents, Catalogue et la fiche agent) ; à 100 % les agents passent en mode déterministe jusqu'au 1er du mois suivant (UTC).
- **Coût du mois par agent** : mois en cours et mois précédent, en euros, avec la tendance nommée (croissante, stable, décroissante) : rythme journalier du mois comparé à celui du mois précédent, écart de moins de 15 % = stable. Les appels sans prix connu sont comptés à part, jamais chiffrés. Les tests de modèles ont leur propre ligne.
- **Modèles du catalogue** : état (qualifié, disponible, prix à vérifier, déprécié ou retiré, non disponible avec vos clés), prix validé, qualification par tâche. Un changement de prix détecté reste « à vérifier » : validation ou refus en un clic, sans effet sur les coûts avant validation.
- **« Tester ce modèle »** : banc sur cas synthétiques avec la clé du propriétaire. Le coût estimé est affiché avant le clic. Refusé si le prix est inconnu, si le plafond est atteint ou serait dépassé, au-delà d'un test par modèle toutes les 15 minutes ou de 6 tests par heure et par espace. Le coût réel est tracé dans `agent_runs` (agent `banc`) et compte dans le plafond.
- « Automatique » est le choix par défaut de chaque liste de modèle (IA & modèles › Agents et fiche agent) ; un choix manuel prime toujours.
- **Seuls les modèles testés sont proposés** (`src/lib/llm-registry/selectable.ts`, fonction pure ; chargement dans `loadTestedModels`) : un modèle figure dans la liste d'un agent s'il est qualifié (statut `QUALIFIED`) pour **toutes** les tâches de cet agent, conversation comprise (`requiredTasks` : Théo en a deux ; les agents sans tâche propre n'exigent que la conversation), au catalogue, routable (actif, prix validé), servi par une clé du propriétaire et présent dans la liste de cette clé. Chaque option porte un « ✓ » et la liste affiche le badge « Qualifié » pour le modèle choisi. Un modèle suspendu disparaît des listes. La conversation ne s'appuie que sur Anthropic (profil `chat`) : le badge atteste la qualification, pas ce choix de fournisseur pour le chat. Tant qu'aucun test n'a été lancé (bouton « Tester ce modèle » du Catalogue, réservé à l'exploitant), les listes ne proposent que « Automatique ».
- **Validation serveur** : enregistrer un modèle non testé pour l'agent est refusé (page Agents et fiche agent).
- **Choix manuel devenu non testé** (modèle suspendu, ou jamais testé) : le routeur l'ignore et l'agent repasse en automatique (lecture seule : un agent n'écrit jamais en base) ; les pages l'expliquent, et la prochaine sauvegarde des modèles retire le choix.

**Réservé à l'exploitant** : valider un prix et lancer un test modifient des données partagées par tous les comptes ; seules les adresses de `LLM_ADMIN_EMAILS` (nouvelle variable, vide par défaut = personne) peuvent le faire. Le plafond est réservé aux rôles propriétaire et administrateur, avec mot de passe redemandé après « Rester connecté ». Un test en cours ou interrompu compte dans le plafond pour son estimation maximale (corrections comprises) ; contrôles et pose de la trace sont atomiques par espace. Un prix refusé n'est pas re-signalé tant que le fichier de prix ne change pas.

**Avant déploiement** : renseigner `LLM_ADMIN_EMAILS` dans Coolify (sinon aucun prix ne peut être validé ni aucun modèle testé). Aucune migration. Limites : la qualification issue d'un test est partagée par tous les espaces ; le test est synchrone (quelques minutes avec de vrais modèles) ; le plafond est contrôlé avant le lancement au pire cas, pas pendant ; la colonne « Appels » de la ligne « Tests de modèles » compte un test pour un appel et ses jetons n'entrent pas dans le budget journalier.

## Agnes AI, 4e fournisseur (décembre 2026)

Plan de référence : `plan-provider-agnes.md` (document du projet Claude). Agnes AI (Sapiens AI, Singapour) expose une API **compatible OpenAI** (`https://apihub.agnes-ai.com/v1/chat/completions`, `Authorization: Bearer`).

- **Catalogue** : `agnes-3.0-flash` (0,05 / 0,15 $ par million de jetons), `agnes-3.0-pro` (0,10 / 0,30), `agnes-2.5-pro` (0,45 / 0,90), gamme économique. `agnes-2.5-flash` (retiré le 30/11/2026), `agnes-2.0-flash` et `agnes-1.5-flash` (sans prix publié) n'y sont pas.
- **Prix** : Agnes n'est pas dans le fichier LiteLLM ; les prix officiels sont relevés dans le catalogue (`officialPrice`, daté et sourcé), enregistrés avec la source `OFFICIEL`. Ordre : `LLM_PRICE_OVERRIDES`, puis fichier LiteLLM, puis prix officiel. Un prix officiel ne remplace directement qu'un prix officiel ; face à un prix venu d'ailleurs, il est **signalé et attend une validation**.
- **Disponibilité** : la liste des modèles n'est pas documentée, mais elle existe (relevé du 03/12/2026 : 13 modèles, texte, images, vidéo et le modèle de décision `agnes-sys1`). Si `GET /v1/models` répond avec des modèles de texte Agnes, elle fait foi : seuls ceux-ci sont gardés (`isAgnesTextModel` écarte `image`, `video`, `sys…` et tout type d'appel autre que « openai »), pour qu'un choix manuel ne propose jamais un modèle d'images ou de vidéo. Sinon, chaque modèle du catalogue est **sondé** par un appel minimal synthétique (`AGNES_PROBE` : « ping », 16 jetons au plus, aucune donnée de logement), en parallèle, sous un délai global de 20 s. Absent seulement sur signal explicite (404, code `model_not_found`) ; un 403 isolé n'exclut le modèle que pour cette clé ; aucune réponse positive = erreur, jamais « tous les modèles ont disparu ».
- **Coût du sondage** (quelques jetons, facturés au propriétaire) : une seule clé Agnes sondée par le job quotidien ; à l'enregistrement d'une clé, la liste vérifiée est réutilisée (pas de second sondage) ; « Actualiser les modèles » ne relance pas de sondage avant 10 minutes. L'aide de la carte le signale.
- **Mode JSON** : non documenté, mais accepté par `agnes-3.0-flash` (vérifié le 03/12/2026 : JSON valide). La passerelle le demande ; sur un refus (400 ou 422), un seul nouvel essai sans lui. Il n'est désactivé pour la suite (jusqu'au redémarrage) que si le refus cite `response_format` ; la consigne JSON du prompt et la validation par schéma restent la garantie.
- **Liste et solde** : la liste officielle donne les modèles connus de la clé, payants compris ; avec une clé gratuite, un modèle payant choisi à la main répond « solde épuisé » à l'appel (le routeur automatique, lui, n'utilise qu'un modèle qualifié par « Tester ce modèle »). Les variantes listées par Agnes (`-alpha`, `-beta`, `-theta`) et `agnes-2.5-flash` (encore listé malgré son retrait annoncé) restent proposées au choix manuel : c'est la liste d'Agnes qui fait foi.
- **Solde épuisé** : Agnes répond 403 avec le code `insufficient_user_quota` (cas des modèles payants avec une clé gratuite) ; la passerelle l'affiche comme un solde épuisé, pas comme un refus d'accès.
- **Confidentialité** : avertissement affiché avant la saisie de la clé (offre gratuite : échanges pouvant servir à l'entraînement ; données traitées hors UE, notamment Singapour et États-Unis). Le masquage des données personnelles s'applique comme pour les autres fournisseurs.
- **Variable** : `AGNES_API_BASE` (défaut `https://apihub.agnes-ai.com`), pour les tests avec le faux serveur (sous `/agnes`, sans liste des modèles pour exercer le sondage). Aucune clé Agnes côté serveur. Aucune migration : la colonne `provider` est du texte.
- **Limites** : le chat fonctionne avec Agnes (en flux). Un modèle Agnes n'est routé qu'avec la clé Agnes du propriétaire, un prix connu et une qualification (« Tester ce modèle »).

## Catalogue des modèles : recherche, filtres, tri et pagination

La page `/modeles/catalogue` est rendue côté serveur ; tout est piloté par l'adresse (`src/lib/llm-registry/catalogue-view.ts`, fonctions pures testées), donc partageable, sans JavaScript requis :

- `q` : recherche (nom, identifiant, fournisseur ; sans tenir compte de la casse ni des accents) ;
- `fournisseur`, `etat`, `niveau` : pastilles filtrantes avec compteurs (chaque compteur applique les autres filtres, pas le sien) ; cliquer la pastille active retire le filtre ; sur téléphone, chaque rangée défile dans sa zone ;
- `tri` : `etat` (défaut : ce qui demande une action d'abord), `fournisseur`, `prix`, `evaluation` ;
- `taille` (6, 12 par défaut, 24) et `page` (une page hors limites est ramenée à la dernière) ;
- un paramètre inconnu retombe sur sa valeur par défaut, jamais d'erreur.

La recherche exige tous les mots saisis, dans n'importe quel ordre. Les liens de pagination ramènent au début de la liste (compteur de résultats). Les cartes sont compactes (qualification et prix visibles, détails repliés) ; un modèle qualifié affiche « ✓ Qualifié ». Après « Valider le prix » ou « Refuser », la page revient sur les mêmes filtres et sur la bonne carte (`retour` est relu et revalidé par `returnHref`, jamais une adresse arbitraire). Limite connue : si le nouvel état fait sortir la carte de la liste filtrée (ex. filtre « Prix à vérifier » après une validation), la page reste en haut et la bannière de confirmation s'affiche seule. Le message « Aucun modèle testé » des listes d'agents renvoie vers `?etat=disponible` (modèles utilisables avec vos clés et à tester).

## 1min.AI (5e fournisseur, choix manuel)

- **Agrégateur** (≈ 60 modèles texte : OpenAI, Mistral, Qwen, DeepSeek, GLM, Kimi…), API compatible OpenAI : `ONEMINAI_API_BASE` (défaut `https://api.1min.ai/openai`), `GET /v1/models` pour la liste de la clé, `POST /v1/chat/completions` pour les appels, authentification `Bearer`.
- **Choix manuel seulement.** Facturation en crédits, aucun prix par jeton publié : un modèle 1min.AI n'est jamais routé automatiquement (règle « sans prix connu = jamais routé »), son coût estimé reste inconnu, jamais inventé. Les modèles de la liste de la clé sont sélectionnables agent par agent (Paramètres › IA & modèles › Agents). Le catalogue et le bouton « Tester ce modèle » ne les couvrent pas (ils exigent un prix).
- **Identifiants préfixés `1min:`** (`1min:gpt-6.1-terra`) : un même identifiant existe chez OpenAI ou Mistral ; le préfixe lève l'ambiguïté et est retiré avant l'appel API.
- **Pas de nouvel essai sur panne** : aucun nouvel essai sur le même modèle après un délai dépassé ou une panne (chaque POST renvoyé est une nouvelle génération facturée). Restent possibles, comme pour les autres fournisseurs : une unique correction d'une sortie JSON invalide (2e génération facturée) et, après un refus 400/422 citant `response_format`, un unique nouvel essai sans mode JSON.
- **Plafond mensuel non appliqué** : le coût d'un appel 1min.AI est inconnu (crédits, pas de prix par jeton), donc il n'entre pas dans la dépense du mois ni ne déclenche le plafond. Le suivi se fait sur app.1min.ai (page Members).
- **Erreurs distinguées** : 401 clé refusée, 403 accès refusé, 429 `insufficient_quota` = crédits épuisés, autre 429 = limite de débit (60 requêtes par minute et par utilisateur).
- **Confidentialité** : avertissement affiché avant la saisie de la clé (données relayées vers le fournisseur du modèle, parfois via un autre intermédiaire).
- Vérifié en réel le 04/12/2026 avec une clé jetable : liste de 61 modèles, appels JSON réussis sur `gpt-5.4-nano`, `qwen3.8-flash`, `mistral-small-2603` et `deepseek-flash`.
- **Chat** : réponse en flux si 1min.AI l'accepte (`stream: true`), sinon d'un bloc ; texte libre, jamais de mode JSON.

