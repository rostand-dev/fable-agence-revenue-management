# Étude : rendre les conversations avec les agents conscientes du contexte (12/12/2026)

## 1. Diagnostic : pourquoi Lina ne connaît pas Châtillon

Code concerné : `src/lib/services/chat.ts` (`prepareChat`), appelé par `src/app/api/chat/route.ts`.

- Hors dossier, le prompt système ne contient que : la fiche du poste (mission, responsabilités, droits, limites) et les 6 derniers résumés de `agent_runs` de cet agent (phrases du type « Réponse à une question du propriétaire. »). Aucune donnée métier : ni logements, ni réservations, ni KPI, ni opportunités.
- Seule la conversation attachée à un dossier (`opportunityId`) reçoit des faits : le dossier, ses preuves, ses options. Ailleurs, le contexte est vide.
- Les règles maison (`HOUSE_RULES`) imposent « aucun chiffre ni date absents des faits fournis » et « une donnée absente est inconnue ». Le modèle applique donc fidèlement la consigne : il répond « aucun logement dans les faits fournis ». Ce n'est pas une hallucination, c'est un contexte vide.
- La route ne transmet pas le rôle de l'utilisateur (`user.role`) : aucun filtrage par droits n'existe, puisqu'il n'y a rien à filtrer.
- Les agents n'ont pas d'outils : `llm.ts` et la passerelle multi-fournisseurs (Anthropic, OpenAI, Mistral, Agnes, 1min.ai) n'exposent que du texte. Le tool use n'est pas disponible de façon homogène.

## 2. Principe commun aux options

Deux règles de conception, quelle que soit l'option :
1. **Périmètre par agent** : chaque poste a une liste de « domaines de données » lisibles (déclarée dans `registry.ts`, à côté de `inputs`).
2. **Héritage hiérarchique** : le périmètre effectif d'un agent = ses domaines + ceux de tous les agents qui lui reportent (`reportsTo`). Lina (direction) voit l'union ; Noor, Elias, Hugo, Maya, Inès, Théo ne voient que le leur ; Victor (audit, indépendant) voit ce qui concerne les options à contrôler, pas les avis des autres. L'inverse n'est donc jamais vrai, par construction.

À cela s'ajoute le **filtre RBAC de l'espace** : les données sont lues pour l'utilisateur connecté, avec ses droits (rôle, logements accessibles pour un propriétaire en lecture, `account.data` pour les données personnelles). Les montants de voyageur identifiants restent masqués (`maskPii`, US-034).

Domaines proposés : `portefeuille` (logements, statut, ville, pilote), `donnees` (qualité, fraîcheur, rapprochements), `marche` (signaux, écarts), `tarif` (stratégie, planchers, prix, actions), `distribution` (promotions, commissions), `annonce` (audit d'annonce), `controle` (verdicts), `mesure` (KPI certifiés, bilans, playbooks), `dossiers` (file d'opportunités).

## 3. Options comparées

### A. Contexte injecté par périmètre (« context pack »)
Un module `buildAgentContext(user, agentId, opportunityId?)` assemble, avant chaque échange, un bloc de faits court et sourcé (inventaire des logements, KPI du mois, file ouverte, alertes, actions en observation…), limité aux domaines de l'agent et aux droits de l'utilisateur. Le bloc est ajouté au prompt système.
- Pour : marche avec tous les fournisseurs (Anthropic, OpenAI, Mistral, Agnes, 1min.ai) ; coût et latence prévisibles (un seul appel) ; testable de façon déterministe (golden) ; le filtrage se fait en code, pas par la bonne volonté du modèle ; aucun changement de la route de flux.
- Contre : le contexte est fixe, donc il faut le tenir court (budget ~1 500 jetons) ; une question pointue (« les réservations du 14 au 18 mars à Évry ») n'y est pas forcément ; coût en jetons à chaque message.

### B. Outils de lecture (tool use) filtrés
L'agent reçoit des outils (`liste_logements`, `kpi_logement`, `reservations`, `dossiers_ouverts`…) qu'il appelle lui-même ; chaque outil vérifie périmètre et RBAC côté serveur.
- Pour : réponses précises sur n'importe quelle donnée ; contexte minimal tant qu'on ne pose pas de question de données.
- Contre : le tool use n'existe aujourd'hui que pour Anthropic dans le code ; il faudrait étendre la passerelle à 4 autres fournisseurs aux formats différents ; boucle d'appels (latence, coût, risque de boucle) ; le flux NDJSON actuel est à repenser ; modèles économiques moins fiables sur les outils ; plus difficile à tester.

### C. RAG (index vectoriel des données)
Rejeté : données structurées et chiffrées, pas de texte libre à retrouver ; ajoute une base vectorielle, des risques de fuite entre espaces et aucune garantie de chiffres exacts.

### D. Hybride : A maintenant, B ensuite, sur le même socle
Même couche de périmètre et de droits, deux « adaptateurs » : le context pack pour tous, et des outils pour les modèles qui les gèrent bien (Anthropic d'abord), appelés seulement quand la question dépasse le pack.

## 4. Recommandation : option D, en commençant par A

1. **Lot 1 (recommandé tout de suite)** : context pack par périmètre + RBAC + test d'étanchéité. Corrige la capture (Lina cite Châtillon et Évry) et rend tous les agents conscients de leur domaine, sans toucher à la passerelle. Ne touche pas aux fichiers d'authentification (US-010) : on lit seulement `user.role` déjà exposé par `getUser()`.
2. **Lot 2 (optionnel, après usage réel)** : outils de lecture pour Anthropic, réutilisant les mêmes fonctions de périmètre, si les questions pointues sont fréquentes.

Pourquoi ce choix : la cause du problème est un contexte vide, et A le résout pour tous les fournisseurs avec un risque minimal. B apporte de la précision mais coûte une refonte de la passerelle ; mieux vaut le décider sur des conversations réelles.

## 5. Plan du lot 1 (à valider)

- `registry.ts` : champ `scope: Domain[]` par agent ; fonction `effectiveScope(agentId)` (union avec les agents qui reportent ; audit : périmètre propre).
- Nouveau `src/lib/agents/context-pack.ts` : un fournisseur de faits par domaine (requêtes existantes : `listProperties`, `portfolio-summary`, `quality`, `listOpportunities`, KPI certifiés), chacun renvoie des lignes courtes datées et sourcées ; filtre par `role` et logements accessibles ; masquage PII ; plafond de taille avec priorisation.
- `chat.ts` : `prepareChat` reçoit l'utilisateur, ajoute le pack (avec ou sans dossier) ; `HOUSE_RULES` complétée : « ce bloc est ta seule source ; si hors périmètre, nomme le collègue compétent ». Repli déterministe : réponses sur la liste des logements sans modèle.
- Tests : unitaires (étanchéité : Noor ne voit pas les coûts ni le registre promos, Lina voit tout ; analyste/propriétaire en lecture filtrés), golden du pack, E2E bureau et mobile (360/390) de la question « quels logements ? » posée à Lina et à un spécialiste, avec modèle simulé.
- Variable d'environnement éventuelle `AGENT_CONTEXT_MAX_CHARS` (budget du pack), documentée à côté de sa définition.
- Relecture par un agent, CI verte avant merge.

## 6. Questions pour Rosy
1. Valides-tu l'option D (lot 1 maintenant, outils plus tard) ?
2. Victor (audit) : périmètre limité aux options et règles (recommandé, pour garder son indépendance) ?
3. Les données de réservation avec identité du voyageur doivent-elles rester exclues des conversations (recommandé : agrégats seulement) ?
