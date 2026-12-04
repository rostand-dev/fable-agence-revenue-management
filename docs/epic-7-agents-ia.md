# Épic 7 — Agents IA

Blueprint E7 : US-070 (passerelle multi-fournisseur à sorties JSON), US-071 (Market Analyst avec preuves référencées), US-072 (Pricing Strategist et Distribution Manager), US-073 (Revenue Auditor indépendant), US-074 (versions de prompts, budget, traces, repli), US-075 (golden cases en CI sans écriture externe). Ce document est le plan d'implémentation et la référence fonctionnelle de l'épic ; chaque US le complète.

**Point de départ (fin d'épic 6).** Le moteur déterministe détecte, diagnostique, simule, audite et ordonne déjà tout (épics 5 et 6). Le modèle de langage n'intervient que pour rédiger la synthèse du dossier (`narrative.ts`) et pour la conversation avec un agent (`chat.ts`), via l'appel direct `callLlm`. Il n'existe ni schéma de sortie imposé, ni second fournisseur, ni version de prompt tracée par tâche, ni budget, ni jeu de cas de référence.

## Principes de l'épic

1. **Un modèle rédige, classe et commente ; il ne calcule aucun montant et n'écrit nulle part** (ADR-005). Les montants, les planchers, les vetos et la sélection de l'option restent ceux du moteur. Un agent IA ajoute un *avis* au dossier, jamais une valeur.
2. **Toute sortie est une donnée validée** : objet JSON conforme à un schéma, avec des références de preuves vérifiées une à une ; sinon l'avis est écarté et le dossier garde sa version déterministe.
3. **Repli permanent** : sans clé, sans budget, en cas de panne ou de sortie invalide, la revue et les garde-fous fonctionnent à l'identique (comportement des épics 5 et 6, protégé par le test golden `review-golden.test.ts`).
4. **Aucune écriture externe** : les modules d'agents n'importent aucun adaptateur d'écriture ; un test de CI le vérifie (US-075).

## Ordre d'implémentation et dépendances

| Ordre | US | Pourquoi à cette place |
|---|---|---|
| 1 | **US-070** Passerelle multi-fournisseur à sorties JSON | Socle : tout agent passe par elle (schéma, repli, masquage). |
| 2 | **US-074** Versions de prompts, budget, traces, repli | Cadre commun des agents : sans lui, chaque agent réinventerait versions, budget et traces. Il précède les agents pour qu'ils naissent déjà tracés et bornés. |
| 3 | **US-071** Market Analyst | Premier agent : il définit la notion de *preuve référencée*, réutilisée par les suivants. |
| 4 | **US-072** Pricing Strategist et Distribution Manager | Lisent les preuves et les options du moteur ; réutilisent le même contrat de validation. |
| 5 | **US-073** Revenue Auditor indépendant | Relit les avis précédents sans les connaître ; il ne peut qu'alerter, jamais lever un veto. |
| 6 | **US-075** Golden cases en CI | Dernier : fige le comportement de tous les agents et prouve l'absence d'écriture externe. |

**Garde-fou de non-régression** : `review-golden.test.ts` (sortie de `reviewProperty` sur les logements de démo) reste inchangé tout au long de l'épic, ainsi que la suite E2E complète sur trois largeurs (bureau, 390 et 360 px).

## Décisions prises pendant l'épic (à relire)

- **« Multi-fournisseur »** : Anthropic reste le fournisseur du propriétaire (clé saisie dans Intégrations, décision du 17/11). Un **repli OpenAI du serveur** est ajouté, désactivé par défaut : il n'est actif que si `OPENAI_API_KEY` et `OPENAI_MODEL` sont tous deux renseignés (aucun nom de modèle n'est deviné). Il ne remplace jamais la clé d'un propriétaire.
- **Les agents ajoutent des avis, ils ne changent pas la décision** : montants, option retenue et vetos restent déterministes. Aucune sortie de modèle ne peut modifier le champ `selected` d'un dossier.
- **L'auditeur LLM est une seconde lecture** : il peut ajouter une alerte (validation humaine), jamais lever un veto ni approuver une option rejetée (US-073).

## US-070 — Passerelle multi-fournisseur à sorties JSON

**Ce qui change**
- **Module `src/lib/agents/gateway.ts`** : une seule fonction, `generateJson(cibles, appel)`, qui renvoie `{ ok: true, data, meta }` ou `{ ok: false, kind, message, meta }` — jamais d'exception. `data` est le seul contenu du modèle qui sorte du module, et il a passé le schéma Zod de l'appelant.
- **Fournisseurs** (`LlmProvider`) : Anthropic (transport existant `callLlm`, mêmes messages d'erreur), OpenAI (mode JSON, repli facultatif du serveur) et un fournisseur **scripté** (aucun réseau) pour les tests et les golden cases.
- **Cibles ordonnées** : Anthropic (clé du propriétaire, sinon clé du serveur) puis le repli OpenAI s'il est configuré. Une panne de fournisseur ou une sortie invalide fait passer à la cible suivante.
- **Sortie JSON** : le schéma attendu est décrit au modèle ; la réponse est lue même entourée de texte ou d'un bloc de code ; une sortie invalide déclenche **une seule** demande de correction, qui donne la raison du refus mais jamais la réponse refusée (elle pourrait reprendre du contenu non fiable) ; une réponse coupée par la limite de longueur n'est pas corrigée. Plafond d'appels par tâche (4 par défaut).
- **Masquage (US-034)** : e-mails, téléphones, IBAN, cartes et secrets sont masqués avant l'appel, quel que soit le fournisseur.
- **Confidentialité du repli** : le repli n'est tenté qu'après une vraie panne (réseau, 5xx, 429) ou une sortie inexploitable. Une clé de propriétaire **refusée** (401/403) n'envoie jamais ses données vers un autre fournisseur. Activer le repli, c'est ajouter OpenAI comme sous-traitant des données (masquées) des dossiers : à décider en connaissance de cause avant de renseigner `OPENAI_API_KEY`.
- **Bornes** : délai total par tâche (45 s), 20 départs d'analyse et 64 Ko lus au plus dans une réponse, correction et messages d'erreur sans contenu venu du modèle.
- **Page Intégrations** : la carte « Modèle de langage » affiche une ligne « Repli en cas de panne » (aucun ou OpenAI et son modèle).
- **Staging (Coolify)** : aucune migration. Deux variables d'environnement facultatives, toutes deux vides par défaut : `OPENAI_API_KEY` et `OPENAI_MODEL` (le repli n'est actif que si les deux sont renseignées). `OPENAI_API_BASE` n'existe que pour les tests. **Sans rien définir, le comportement est identique à aujourd'hui.**

**Limites connues** : la conversation (`chat.ts`) et la synthèse (`narrative.ts`) continuent d'utiliser l'appel direct Anthropic ; elles passeront par la passerelle avec US-074. Le coût en jetons n'est pas encore plafonné (US-074).

**Tests** : unitaires (`gateway.test.ts` : lecture JSON, schéma, correction unique, repli entre cibles, plafond d'appels, masquage, aucune fuite de clé), **fonctionnels sur de vraies requêtes HTTP** contre un faux serveur local imitant Anthropic et OpenAI (`fake-llm-server.ts` : clés et modèles transmis, bascule sur panne 529, clé refusée 401, réponse coupée), non-régression (suites complètes, golden inchangé), E2E navigateur (`e2e/passerelle-llm.spec.ts` : carte de la page Intégrations, bureau, mobile 390 et 360 px, sans débordement).

## US-074 — Versions de prompts, budget, traces et repli

**Ce qui change**
- **Registre de prompts versionnés `src/lib/agents/prompts.ts`** : chaque tâche de modèle a un identifiant (`direction.explain_action`), une version et une empreinte SHA-256 du texte. Un test **verrouille** les empreintes : modifier un prompt sans changer sa version fait échouer la CI.
- **Exécuteur d'agent `src/lib/agents/runner.ts`** : prompt versionné → budget → passerelle (US-070) → trace → repli déterministe. Toute tâche d'agent qui interroge un modèle passe par lui. La synthèse de dossier de la direction (`narrative.ts`) est la première à l'utiliser ; la conversation en flux (`chat.ts`) garde son appel direct.
- **Budget** (`budget.ts`) : plafond d'appels de modèle par revue (`AGENT_MAX_CALLS_PER_REVIEW`, défaut 80 depuis l'US-072 (40 depuis l'US-071 (chaque dossier demande plusieurs appels) ; avant : 10 fixé dans le code) et budget de jetons par propriétaire et par jour UTC (`AGENT_DAILY_TOKEN_BUDGET`, défaut 300 000, calculé sur les traces du jour). Atteint, l'agent passe en repli déterministe pour le reste de la revue ; `0` désactive les appels. La revue n'est jamais bloquée.
- **Traces enrichies** (table `agent_runs`) : fournisseur, identifiant, version et empreinte du prompt, nombre d'appels, correction éventuelle, **cause du repli** (`NO_PROVIDER`, `BUDGET_CALLS`, `BUDGET_TOKENS`, `PROVIDER_ERROR`, `INVALID_OUTPUT`, `BUDGET`) et cibles essayées. Sans clé de modèle, aucune ligne n'est ajoutée (comportement inchangé).
- **Fiche agent, onglet Activité** : budget de jetons du jour (utilisés sur plafond), fournisseur, prompt et version, nombre d'appels, cause du repli en français.
- **Staging (Coolify)** : migration **0024** (7 colonnes de trace sur `agent_runs`, toutes `ADD COLUMN IF NOT EXISTS`, rejouable, appliquée au démarrage). Deux variables facultatives, documentées dans `docker-compose.yml` et `.env.example` : `AGENT_MAX_CALLS_PER_REVIEW` (80) et `AGENT_DAILY_TOKEN_BUDGET` (300000). **Sans rien définir, les valeurs par défaut s'appliquent.**

**Précisions** : le plafond compte les appels HTTP réels (correction et repli compris) ; chaque trace est enregistrée dès son retour et le budget du jour est relu avant chaque appel (deux revues parallèles d'un même propriétaire ne le dépassent donc pas de beaucoup). La revue utilise aussi le repli OpenAI du serveur s'il est configuré (voir US-070, confidentialité).

**Limites connues** : le budget de jetons est vérifié avant chaque appel (le dernier appel peut le dépasser) ; la conversation n'est pas encore comptée dans les plafonds d'appels (ses jetons comptent dans le budget du jour si elle est tracée comme `LLM`).

**Tests** : unitaires (`prompts.test.ts` verrou, `budget.test.ts` valeurs et plafonds), base avec faux serveur de modèle (`runner.db.test.ts` : trace complète, sans clé, plafond d'appels, budget de jetons y compris la veille, panne 529, sortie inexploitable sans fuite, **revue complète** avec modèle puis sans clé), migrations rejouées deux fois (test existant), non-régression (golden inchangé, suites complètes), E2E (`e2e/budget-agents.spec.ts` : onglet Activité des 8 agents, bureau, mobile 390 et 360 px).

## US-071 — Analyste de marché avec preuves référencées

**Ce qui change.** Noor (agent `marche`) rédige les constats de marché d'un dossier à partir de pièces numérotées E1…En (faits du moteur déterministe). Prompt `marche.market_analysis` (version 2026-11-v1, hash verrouillé dans `prompts.test.ts`).

**Garde-fous (validés après la réponse du modèle).**
- Chaque constat cite au moins une pièce existante, sans doublon ; une pièce nommée dans le texte doit être citée ;
- Les chiffres d'un constat viennent des pièces qu'il cite (ou de la période et du signal), pas d'une autre pièce ; verbes d'action et liens refusés ;
- Les hypothèses sont celles du moteur ; la confiance du modèle est plafonnée à celle du moteur ;
- Après un échec du modèle, pas de nouvel essai pour les mêmes faits avant 6 h ; la synthèse du propriétaire passe avant l'analyse quand le plafond est serré ;
- Chaque constat cite au moins une pièce existante : une pièce inconnue invalide la sortie.
- Tout chiffre cité doit figurer dans les faits fournis ; aucun verbe prescriptif (« baissez », « augmentez »…).
- Échec, sortie invalide après une réparation, ou budget épuisé : repli sur l'analyse déterministe (`mode: "DETERMINISTIC"`).
- L'analyse est réutilisée tant que le `evidenceHash` est inchangé : pas de nouvel appel inutile.
- L'analyse ne modifie jamais l'option retenue, les montants ou les vetos (test golden inchangé).

**Interface.** Le dossier affiche « Noor a rédigé ces constats à partir des pièces numérotées » avec les pièces citées ; l'onglet Activité de l'agent montre le prompt et le repli éventuel de chaque appel.

**Déploiement.** Aucune migration. Seule nouvelle variable : `FAKE_LLM_PORT` (tests et CI uniquement, documentée dans `.env.example`). Le budget par défaut passait à 40 appels par revue (`AGENT_MAX_CALLS_PER_REVIEW`, porté à 80 par l'US-072), car chaque dossier peut désormais consommer une analyse et une narration.

**Tests.** Unitaires (validation des pièces/chiffres/verbes), base de données (analyste avec faux serveur de modèle, réutilisation, repli), E2E sur les 3 formats d'écran (bureau, mobile 390 et 360). La CI lance désormais un faux serveur de modèle (`scripts/fake-llm-server.ts`, variables `ANTHROPIC_API_BASE`/`ANTHROPIC_API_KEY` factices, CI uniquement).

## US-072 — Stratège tarifaire (Elias) et responsable distribution (Hugo)

**Plan.**
1. *Avis structurés, jamais de décision.* Pour chaque dossier, Elias (agent `pricing`) et Hugo (agent `distribution`) donnent un avis sur les options que le moteur leur a attribuées (`candidate.agent`) : position (FAVORABLE / AVEC RESERVES / DEFAVORABLE), justification, points de surveillance. Un appel par stratège et par dossier, via l'exécuteur d'agent (prompt versionné, budget, trace, repli).
2. *Contrat validé (Zod + contrôles)* : l'option est désignée par un identifiant O1…On pris dans la liste fournie (sans doublon) ; les chiffres d'une justification viennent des faits de l'option citée, de la période ou du signal ; aucun verbe d'action ni lien ; aucune option rejetée par l'auditeur (ou sous veto) ne peut être jugée FAVORABLE. L'avis ne modifie ni `selected`, ni les montants, ni l'audit.
3. *Repli par règles* : position tirée du verdict de l'auditeur (APPROUVÉ → favorable, à valider → avec réserves, rejeté → défavorable), justification = hypothèse de simulation du moteur, surveillance = plan de retour arrière.
4. *Stockage* dans `signals.agentOpinions` du dossier (aucune migration). Réutilisation si les faits des options et la version du prompt n'ont pas changé ; après un échec du modèle, pas de nouvel essai pendant 6 h.
5. *Interface* : sous chaque option concernée, un bloc « Avis d'Elias / de Hugo » responsive ; la fiche équipe affiche le prompt et le repli dans l'onglet Activité (existant).
6. *Budget* : chaque dossier peut maintenant consommer au moins 4 appels (corrections et replis en plus) (synthèse, analyse, deux avis) ; le plafond par défaut passe de 40 à 80 appels par revue (`AGENT_MAX_CALLS_PER_REVIEW`).
7. *Tests* : unitaires (contrôles), base de données (faux modèle : avis valides, réutilisation, sortie refusée, sans clé), E2E sur 3 largeurs.

**Livré.** Prompts `pricing.option_opinion` et `distribution.option_opinion` (version 2026-11-v1, hash verrouillés). Une position ne dépasse jamais le verdict de l'auditeur (rejet → défavorable ; validation humaine → au mieux avec réserves). Les dossiers ouverts avant cette version affichent l'avis par règles, calculé à la volée.

**Déploiement.** Aucune migration, aucune nouvelle variable. Un seul changement de valeur par défaut : `AGENT_MAX_CALLS_PER_REVIEW` passe de 40 à 80 (chaque dossier peut consommer synthèse + analyse + deux avis). Sans clé de modèle, rien ne change : avis par règles et aucun appel.

**Tests.** Unitaires (`strategist-opinions.test.ts`), base de données avec faux modèle (`strategist.db.test.ts` : avis valides, options/montants/audits strictement inchangés, sorties refusées, réutilisation, pas de nouvel essai après échec), E2E bureau/390/360 (`e2e/avis-strateges.spec.ts`).

**Après relecture.** Chaque option du stratège doit être commentée (sinon sortie refusée) ; l'empreinte couvre la position des options dans le dossier ; les chiffres écrits en lettres et les dates ISO ne servent pas de caution ; les montants en centimes des paramètres sont acceptés en euros ; un repli dû au budget ne bloque pas le prochain essai.

## US-073 — Auditeur de revenu indépendant (seconde lecture)

**Plan.**
1. *Le contrôle par règles ne change pas* : `auditCandidate` reste déterministe et produit seul le verdict (veto compris). L'US ajoute une **seconde lecture par modèle** de l'option retenue, faite après l'audit.
2. *Indépendance* : Victor (agent `audit`) ne reçoit que les faits du dossier (période, signal, preuves numérotées E1…En) et l'option retenue (libellé, détail, simulation, paramètres, plan de retour arrière). Il ne voit ni la synthèse de Lina, ni l'analyse de Noor, ni les avis d'Elias et de Hugo, ni le verdict des règles.
3. *Il ne peut qu'alerter* : sortie `{ concern, reason, evidence }`. Aucun champ ne permet d'approuver ni de lever un veto. Une réserve valide (preuves citées existantes, chiffres issus des faits, aucune proposition d'action) ajoute à l'option retenue la règle **INDEPENDENT_REVIEW** (alerte, effet « validation humaine ») : un verdict APPROUVE devient À VALIDER. Un REJETÉ reste rejeté ; l'option retenue (`selected`) et les montants ne changent pas. Sans réserve, ou sans modèle, rien ne change.
4. *Registre des codes* : INDEPENDENT_REVIEW est déclaré dans `POLICY_RULES` (alerte seulement, jamais veto) ; les tests de cohérence du registre le couvrent. Le texte du poste (« Aucun LLM n'intervient dans son contrôle ») est corrigé : le contrôle par règles reste sans modèle, la seconde lecture est un ajout.
5. *Stockage* : `signals.independentReview` (aucune migration). Réutilisation si faits et version du prompt inchangés ; pas de nouvel essai pendant 6 h après un échec du modèle ; la réserve est ré-appliquée à chaque rafraîchissement du dossier.
6. *Interface* : bloc « Seconde lecture de Victor » sur l'option retenue (responsive), et la règle apparaît dans l'audit de l'option.
7. *Tests* : unitaires (contrôles, application de la réserve, jamais de levée de veto), base de données avec faux modèle (réserve appliquée, rejet intact, sortie invalide, réutilisation), E2E bureau/390/360.

**Livré.** Prompt `audit.independent_review` (version 2026-11-v1, hash verrouillé) ; règle `INDEPENDENT_REVIEW` au registre des codes (13 règles désormais ; alerte seulement, jamais de veto) ; poste de Victor, page Méthode et fiche équipe (Elias, Hugo, Victor : « Règles + raisonnement LLM ») mis à jour.

**Déploiement.** Aucune migration, aucune nouvelle variable. Sans clé de modèle : aucune seconde lecture, verdicts identiques. Chaque dossier avec une option exécutable non rejetée consomme au plus un appel de plus (budget `AGENT_MAX_CALLS_PER_REVIEW`).

**Tests.** Unitaires (`independent-review.test.ts` : invite sans verdict ni avis, contrôles, jamais de levée de veto, effet limité à l'option relue), base de données avec faux modèle (`auditor.db.test.ts` : réserve appliquée, rejets/montants/option retenue intacts, réutilisation, sortie refusée, invite sans verdict), E2E bureau/390/360 (`e2e/seconde-lecture.spec.ts`), non-régression (suites complètes, golden inchangé).

## US-075 — Golden cases des agents en CI, sans écriture externe

**Ce qui change.** Trois garde-fous de non-régression, exécutés à chaque PR (dans `npm test` et dans une étape dédiée « `npm run test:golden` » du job *Typecheck et tests*) :
1. **Golden cases** (`agents-golden.test.ts`, résultats figés dans `src/lib/agents/__golden__/agents-chatillon.json` et `agents-evry.json`). Les logements de démonstration passent dans le moteur, puis chaque agent (analyste, stratèges, seconde lecture) répond par un **fournisseur scripté** : aucun appel HTTP (`fetch` est piégé et le test vérifie qu'il n'a jamais été appelé), aucune clé. On fige ce que produit chaque agent et l'effet d'une réserve sur les verdicts. Des invariants sont vérifiés pour chaque dossier : ni l'option retenue ni un montant ne changent ; un veto n'est jamais levé.
2. **Sorties fautives refusées** (14 cas, chacun avec le motif de refus attendu et 5 témoins valides sur les mêmes fixtures) : chiffre inventé, action proposée, preuve ou option inexistante, texte non JSON, option rejetée jugée favorable, réserve sans preuve… chacune est refusée après une seule correction (2 appels au plus).
3. **Aucune écriture externe** (`no-external-write.test.ts`, contrôle statique) : les modules d'agents n'importent aucun adaptateur d'intégration ni service (liste blanche d'imports), n'écrivent pas en base (les traces sont insérées par l'appelant), n'appellent le réseau que depuis la passerelle et le transport Anthropic vers les seules API de modèles, et le port PriceLabs n'a aucune méthode d'écriture. Le contrôle lit le code avec le compilateur TypeScript (imports, ré-exports, `import()`, `require`), applique une liste d'imports **par fichier**, vérifie que les dépendances partagées autorisées n'importent elles-mêmes aucune intégration, et embarque un test de mutation (un import interdit, une écriture en base ou un `fetch` injectés sont bien détectés).

**Mise à jour d'un golden voulue** : `npx vitest run -u src/lib/agents/agents-golden.test.ts`, puis relire le diff du fichier JSON en PR.

**Déploiement.** Aucun impact : tests et CI seulement, aucune migration, aucune variable.

> **Mise à jour (routeur LLM, PR 2)** : les passages ci-dessus sur la clé du serveur et le repli OpenAI du serveur sont **remplacés**. Le serveur ne détient plus aucune clé de modèle (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENAI_MODEL` supprimées) ; chaque propriétaire saisit ses clés Anthropic, OpenAI, Mistral et Agnes AI, et ses données ne partent que vers ces fournisseurs. Voir `docs/routeur-llm.md`.
