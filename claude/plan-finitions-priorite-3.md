# Plan : finitions de priorité 3 (20/12)

Demande de Rosy : traiter les finitions listées au bilan du 20/12, hors vérification du prix publié SuperHote (pas de cas réel pour valider le format).

## Lots (une PR chacun, mergée après relecture par un agent et CI verte)

| Lot | Contenu | Risque |
|---|---|---|
| 1 | Textes périmés (« US-003 pas encore implémentée »), schéma d'architecture (chiffres, version de Next.js), migrations retentées au démarrage, limite mémoire du conteneur | faible |
| 2 | Épinglage par SHA des actions GitHub et par digest des images Docker (Dependabot continue de les mettre à jour) | faible, vérifié par la CI |
| 3 | TypeScript 7 (PR Dependabot #184) | moyen : erreurs de types possibles |
| 4 | CSP à nonce : `script-src` restreint, nonce par requête posé par le proxy | élevé : peut casser l'hydratation ; vérifié en navigateur bureau et mobile |

## Lot 1 en détail
- `dictionary.ts`, `render.ts`, `docs/dictionnaire-montants.md` : US-003 (règles de cumul) est faite. Ce qui n'existe pas, c'est autre chose : une inclusion de montant inconnue ne produit pas encore `NEEDS_HUMAN`. Le texte est corrigé pour dire cela sans citer la mauvaise US.
- `docs/architecture/index.html` : chiffres relevés dans le code (tables, migrations, playbooks, agents, Next.js 16) ; `apercu.jpg` régénéré par capture.
- `src/db/index.ts` : une migration échouée n'est plus gardée en cache (aujourd'hui la promesse rejetée reste en mémoire jusqu'au redémarrage). `instrumentation-node.ts` retente avec attente croissante au lieu d'abandonner le démarrage des tâches planifiées.
- `docker-compose.yml` : `mem_limit` réglable par `APP_MEMORY_LIMIT` (2g par défaut), variable décrite au plus près et dans `.env.example` et le guide technique.
- Tests : unitaires pour la reprise de migration ; E2E inchangés (aucun écran modifié) ; rendu du schéma d'architecture vérifié en navigateur, bureau et mobile.

## Règles du projet appliquées
Plan avant code, migrations idempotentes (aucune ici), variable d'environnement décrite, relecture par un agent avant push, tests en navigateur bureau et mobile pour tout rendu, CI verte avant merge.

## Lot 2 : épinglage (fait)
- Actions : `actions/<nom>@<SHA du commit> # <étiquette>` (SHA lus par `git ls-remote` sur les étiquettes v6, v7, v8). Images : `image:tag@sha256:<digest de l'index multi-architecture>`, lus au registre.
- Dependabot : ajout de `docker-compose` et du dossier `/landing`. Limite connue : les images déclarées dans les workflows (`postgres` des jobs CI) ne sont pas suivies par Dependabot ; elles restent à relever à la main avec celles du compose.

## Lot 3 : TypeScript 7 (fait)
- `typescript` passe en 7.x (compilateur natif) : `tsc --noEmit` et `next build` passent sans autre changement.
- TypeScript 7 n'expose plus l'API JavaScript du compilateur (`createSourceFile`...). Un seul test la lit (`no-external-write.test.ts`, analyse des imports) : il utilise désormais `ts-compiler-api`, alias npm de `typescript@5`, réservé à ce test. À retirer le jour où l'API JS de TypeScript 7 sera disponible.
