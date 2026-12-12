# NuitSignal — agence de revenue management assistée par IA

Application web responsive pour les propriétaires de locations de courte durée (Airbnb, Booking.com) qui veulent un revenue management d'agence sans la prestation. Une équipe de huit agents IA surveille chaque jour le calendrier, explique ce qui se passe et instruit les décisions ; **PriceLabs reste le moteur de prix, le propriétaire garde la validation**.

Construit à partir du *Blueprint produit et technique V1* et du Design System NuitSignal (`design-system/`).

## Ce que fait cette version

- **Comptes multi-propriétaires** : inscription par e-mail, espace isolé par propriétaire.
- **Revue de chaque logement à son rythme** (J+0 à J+90 ; lectures et revues plus ou moins fréquentes selon la dynamique du logement et de son marché) : signaux → diagnostic causal → options → simulation en revenu net → audit → file priorisée.
- **Playbooks** : PB-01 rythme faible, PB-02 rythme en avance, PB-03 trou de calendrier, PB-04 canal en retrait, PB-05 cumul de remises, PB-06 passage sous le plancher (veto), PB-07 événement, PB-08 dates rouvertes par une annulation, PB-09 séjours longs en basse saison, PB-10 donnée périmée, PB-11 prix de base trop bas, PB-12 prix de base trop haut, PB-13 prix minimum PriceLabs sous le plancher (hors catalogue du blueprint, qui s'arrête à PB-12). Les hausses et baisses du prix de base sont sous verrou structurant, plafond de 7 jours et approbation du propriétaire avec commentaire.
- **Dossier de décision** : preuves sourcées, arbre de diagnostic, hypothèses alternatives, options comparées (dont l'inaction), cascade du prix publié à la contribution, verdict d'audit règle par règle.
- **Cycle d'action tracé** : approuver → exécuter → vérifier → mesurer, avec machine à états, retour arrière et journal d'audit en ajout seul.
- **Équipe IA** : huit postes avec fiche de poste, workflows, activité et conversation.
- **Création d'un logement (funnel guidé)** : six étapes plein écran, sans menu latéral (`/logements/nouveau` puis `/logements/<id>/creation`) — le logement, SuperHote, PriceLabs, règles de vente (séjour minimum, majorations par canal), coûts et seuils, vérification. Chaque passage d'étape enregistre la saisie et l'étape où reprendre ; « Enregistrer et quitter » est toujours disponible, et la liste des logements propose « Reprendre la création ». SuperHote et PriceLabs peuvent être reportés, mais l'observation ne se lance pas sans PriceLabs. Le parcours « Coûts et seuils » pas à pas avec la chargée d'onboarding (commissions relevées sur les réservations, taxe de séjour, ménage, coût d'une nuit, seuil de dérangement, charges fixes, objectif) → planchers par canal et par durée de séjour. Une réponse absente reste *inconnue* ; une estimation peut être marquée *provisoire* et les dossiers la signalent.

### Limites connues, assumées

| Sujet | État |
|---|---|
| Données | Deux logements de **démonstration** (données synthétiques). Un logement réel lit **PriceLabs** dès que sa clé API est renseignée : grille J+0 à J+90, marché, réglages de prix et réservations relayées par le PMS. SuperHote se branche en lecture seule par jeton API (voir plus bas) ; les réservations et les prix restent lus via PriceLabs. |
| Écriture PriceLabs | **Simulée** sur les logements de démonstration ; **lecture seule** sur les logements réels (procédure manuelle guidée pour appliquer une décision). |
| Promotions et événements | Non fournis par PriceLabs : le registre des promotions reste manuel (voir `docs/epic-10-promotion-manager.md` : déclarer, modifier, vérifier, terminer ; cumul inconnu signalé), les événements ne sont pas détectés sur les logements réels. |
| Promotions Airbnb / Booking.com | Procédure manuelle guidée avec preuve. Aucune automatisation de navigateur. |
| Modèle de vente | Heuristique simple et affichée comme telle ; chaque montant est une simulation, pas une prévision. |
| LLM | Facultatif. Le serveur ne détient aucune clé de modèle : chaque propriétaire saisit ses propres clés (Anthropic, OpenAI, Mistral, Agnes AI ; Paramètres › IA & modèles › Clés fournisseurs, chiffrées). Un routeur choisit, parmi ses fournisseurs, le modèle le moins cher qualifié pour chaque tâche (mode « Automatique » par défaut), ou le modèle choisi à la main par agent (IA & modèles › Agents ou fiche agent), qui prime toujours ; un plafond mensuel en euros est possible. Sans aucune clé, synthèses et réponses sont composées par règles (mode déterministe). Voir `docs/routeur-llm.md`. Les calculs et garde-fous n'utilisent jamais de LLM. |

## L'agence

| Agent | Poste | Écriture |
|---|---|---|
| Lina | Directrice du revenue management | aucune |
| Inès | Chargée d'onboarding et des données | aucune |
| Noor | Analyste marché | aucune |
| Elias | Stratège tarifaire | PriceLabs, sur approbation |
| Hugo | Responsable distribution et promotions | manuelle guidée |
| Maya | Responsable qualité d'annonce | aucune |
| Victor | Auditeur des décisions (veto, indépendant) | aucune |
| Théo | Chargé du reporting propriétaire | aucune |

Définitions complètes : `src/lib/agents/registry.ts` (postes, responsabilités, limites, workflows).

## Architecture

Monolithe modulaire TypeScript : Next.js (App Router) + PostgreSQL + Drizzle ORM, un seul conteneur applicatif.

Schéma d'architecture interactif (composants, couches internes, modules et flux, avec un zoom qui révèle le détail) : **[ouvrir le schéma](https://rostand-dev.github.io/fable-agence-revenue-management/architecture/)**, publié par GitHub Pages depuis le dossier `docs/` de `main`. Source : [`docs/architecture/index.html`](docs/architecture/index.html), page autonome sans dépendance ; à mettre à jour quand un composant, une couche ou un flux change, avec l'aperçu `docs/architecture/apercu.jpg`.

[![Vue d'ensemble de l'architecture NuitSignal : 17 composants et leurs flux d'échange](docs/architecture/apercu.jpg)](https://rostand-dev.github.io/fable-agence-revenue-management/architecture/)

```
src/lib/engine/     moteur déterministe, sans E/S : économie, métriques, détection, audit, machine à états
src/lib/agents/     registre des postes, passerelle LLM
src/lib/services/   revue, rythme de suivi et planificateur, décisions, rédaction, conversation, démonstration
src/db/             schéma et accès PostgreSQL ; migrations SQL dans drizzle/
src/app/            écrans et actions serveur
```

Écarts par rapport au blueprint, pour tenir dans un seul service simple à exploiter : pas de NestJS, Redis ni BullMQ (la revue est planifiée dans le processus, toutes les 15 minutes, une fois par jour et par propriétaire après 06:00 Europe/Paris) ; Drizzle à la place de Prisma ; authentification par e-mail et mot de passe, avec double authentification facultative par application (TOTP) ou par passkey (WebAuthn), voir « Double authentification » et « Passkeys », à la place d'OIDC (US-010, en cours) ; isolation par propriétaire appliquée dans le code, sans Row Level Security.

## Connexion PriceLabs

La clé API est rattachée à **un logement**, pas au compte : elle se saisit à la création du logement (étape 3 du parcours de création, confirmation de l'annonce comprise) ou dans sa fiche, onglet *PriceLabs*. Elle est vérifiée auprès de PriceLabs, chiffrée (AES-256-GCM, `APP_SECRET`) et n'est jamais réaffichée. Le rattachement à une annonce PriceLabs (identifiant + PMS) est toujours confirmé par le propriétaire, même s'il n'y en a qu'une, et une annonce ne peut alimenter qu'un seul de ses logements.

Code : `src/lib/integrations/pricelabs.ts` (client), `pricelabs-map.ts` (traduction, testée sur des réponses de forme réelle), `src/lib/services/pricelabs-sync.ts` (lecture avant chaque revue).

## Mot de passe oublié

Parcours : « Mot de passe oublié ? » sur la connexion → `/mot-de-passe-oublie` → e-mail Resend → `/reinitialisation/<jeton>` → nouveau mot de passe → connexion.

**Configuration Resend** (resend.com)

1. Ajoutez et vérifiez votre domaine dans *Domains* (enregistrements SPF, DKIM, et DMARC conseillé). Sans domaine vérifié, Resend n'envoie qu'à l'adresse de votre compte.
2. Créez une clé API (*API Keys*, droit « Sending access »), puis renseignez dans Coolify (*Environment Variables*) `RESEND_API_KEY` et `EMAIL_FROM` (ex. `NuitSignal <no-reply@votre-domaine.fr>`), et redéployez.
3. **Désactivez le suivi des clics** (*Click tracking*) du domaine : il réécrit les liens et ferait transiter le lien de réinitialisation par un tiers.

**Sécurité**

- Jeton de 32 octets aléatoires ; seul son hash SHA-256 est enregistré. Valable 30 min (`PASSWORD_RESET_MINUTES`), usage unique, un seul lien actif par utilisateur, consommé de façon atomique.
- Réponse, message et temps de réponse identiques que le compte existe ou non. Lien construit avec `APP_URL`, jamais avec l'en-tête `Host`.
- Limitation de débit en base : 3 demandes/heure/e-mail, 10/heure/IP, 10 essais de réinitialisation/heure/IP (clés enregistrées sous forme d'empreinte).
- Pages sans cache ni `Referer` (`Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `noindex`). Le jeton n'est jamais journalisé en production.
- Nouveau mot de passe : 10 à 128 caractères, différent de l'ancien et de l'e-mail, refusé s'il figure dans les fuites connues (Have I Been Pwned, par k-anonymité ; sans blocage si le service est indisponible).
- Après changement : toutes les sessions sont fermées et un e-mail de confirmation est envoyé.
- E-mails : `src/lib/email/` (client Resend, gabarits HTML + texte, conçus mobile d'abord aux couleurs du design system).

## Rester connecté

Case décochée par défaut sur la page de connexion. Sans elle, la session se ferme à la fermeture du navigateur et après `SESSION_IDLE_MINUTES` d'inactivité.

- **Cochée** : un second cookie (`ns_remember`, httpOnly, sameSite lax) recrée la session sans mot de passe pendant `REMEMBER_ME_DAYS` jours. Le jeton est stocké haché (SHA-256), change à chaque utilisation, et un jeton déjà utilisé qui revient (copie) révoque toute la famille de jetons.
- **Mot de passe redemandé** pour enregistrer, remplacer ou retirer une clé API (PriceLabs, SuperHote, Anthropic) quand la session vient d'un jeton ; une session ouverte par mot de passe ne le redemande pas.
- **Révocation** : « Se déconnecter » oublie l'appareil ; Paramètres › Compte & sécurité › Sécurité > « Se déconnecter partout » oublie tous les appareils ; la réinitialisation du mot de passe aussi. Une expiration par inactivité garde l'appareil reconnu.
- Code : `src/lib/remember.ts` (jetons), `src/lib/remember-policy.ts` (règles pures), `src/app/api/session/restore/route.ts`, `src/lib/reauth.ts`.

## Double authentification (MFA, US-010)

Facultative, par application d'authentification (TOTP, RFC 6238 : SHA-1, 6 chiffres, pas de 30 s, ±1 pas toléré) ; aucun SMS, aucun numéro de téléphone. Activation dans Paramètres › Compte & sécurité › Sécurité.

- **Activer** : QR code (SVG généré par le serveur, bibliothèque `qrcode`) et clé en clair pour la saisie manuelle ; la MFA n'est active qu'après saisie d'un premier code correct. Dix **codes de secours** sont alors affichés **une seule fois** (copie, téléchargement) ; ils sont enregistrés hachés (HMAC-SHA-256 salé par `APP_SECRET`) et ne servent qu'une fois. Le secret TOTP est chiffré au repos (`src/lib/secret.ts`, AES-256-GCM).
- **Connexion en deux temps** : mot de passe correct, puis `/connexion/verification` (code à 6 chiffres, `autocomplete="one-time-code"`, ou code de secours). Entre les deux, la session est « en attente » (`sessions.mfa_pending`) : `getUser()` renvoie `null`, rien n'est accessible, et elle expire 10 minutes après le mot de passe sans se prolonger. Essais limités (20/heure par compte, 100/heure par IP) ; un code TOTP déjà accepté, ou plus ancien, est refusé (anti-rejeu, mise à jour atomique de `last_used_step`).
- **Rester connecté** : le jeton n'est posé qu'après le second facteur. Un appareil reconnu rouvre sa session sans second facteur pendant `REMEMBER_ME_DAYS` jours ; en revanche les actions sensibles (clés API, export et suppression du compte) redemandent le code quand la session ne l'a pas vérifié dans les 10 dernières minutes (`sessions.mfa_verified_at`). Désactiver la MFA et régénérer les codes exigent toujours le mot de passe **et** un code.
- **Alertes** : e-mail à l'activation et à la désactivation ; événements d'audit `mfa.enabled`, `mfa.disabled`, `mfa.recovery_used`, `mfa.recovery_regenerated`.
- **Compte de démonstration** et démo publique : jamais de MFA.
- **Perte du téléphone et des codes** : un e-mail ne suffit jamais à retirer la MFA (la réinitialisation du mot de passe laisse la MFA en place) ; la réinitialisation est une opération manuelle de l'exploitant (suppression des lignes de l'utilisateur dans `user_mfa_factors` et `mfa_recovery_codes`).
- Variable `MFA_ISSUER_NAME` : nom affiché dans l'application d'authentification (défaut « NuitSignal », jamais vide).
- Code : `src/lib/mfa/` (`totp.ts`, `recovery.ts`, `policy.ts`, `service.ts`, `qr.ts`), `src/app/actions/mfa.ts`, `src/lib/reauth.ts`.

## Passkeys (WebAuthn, US-010)

Une passkey (empreinte, visage ou code de l'appareil, ou clé de sécurité) se gère dans Paramètres › Compte & sécurité › Sécurité › Passkeys : ajouter, renommer, retirer. Bibliothèques `@simplewebauthn/server` et `@simplewebauthn/browser`.

- **Second facteur** : une passkey compte comme second facteur. À la connexion par mot de passe, `/connexion/verification` propose « Utiliser ma passkey » à côté du code (et du code de secours). Ajouter une première passkey à un compte sans second facteur remet **dix codes de secours** (affichés une fois) et révoque les appareils « Rester connecté » mémorisés avant.
- **Connexion sans mot de passe** : bouton « Se connecter avec une passkey » sur `/connexion` (justificatif découvrable : aucune adresse n'est saisie, donc aucune fuite d'existence de compte). `userVerification: required` : présence **et** identité vérifiées par l'appareil, donc pas de second facteur à donner ; la session reçoit `mfa_verified_at`. La suppression de compte en délai de grâce est traitée comme à la connexion par mot de passe.
- **Ajout** : mot de passe exigé à chaque fois, puis le second facteur si la session ne l'a pas vérifié depuis 10 minutes. **Retrait** : mot de passe puis second facteur (code, code de secours ou passkey) à chaque fois ; refusé si la passkey est le dernier moyen de connexion d'un compte sans mot de passe. Au retrait de la dernière passkey d'un compte sans application d'authentification, les codes de secours sont supprimés.
- **Actions sensibles** (clés API, export, suppression du compte, désactivation de la MFA) : une passkey vérifiée dans la session (« Vérifier avec ma passkey ») remplace le code. Pour les actions exigées « à chaque fois », la preuve (`sessions.passkey_verified_at`) vaut deux minutes et un seul usage.
- **Sécurité** : défis (`webauthn_challenges`) à usage unique, 5 minutes, liés au compte ou à la session ; origine et RP ID contrôlés par la bibliothèque ; compteur de signature refusé s'il ne progresse pas, puis enregistré par mise à jour conditionnelle (anti-rejeu) ; limitation de débit par IP (défis 120/h, connexions 60/h) et, pour le second facteur, par compte (même compteur que le code). Un seul message d'échec (justificatif inconnu, faux ou rejoué).
- **Alertes** : e-mail à l'ajout et au retrait ; événements d'audit `passkey.added`, `passkey.removed`, `passkey.login` (la connexion par mot de passe + passkey s'écrit `account.login`, méthode `passkey`).
- **Compte de démonstration** et démo publique : jamais de passkey.
- **Variables** (jamais vides : absentes ou vides, le défaut s'applique) : `WEBAUTHN_RP_ID` (domaine de la partie de confiance ; défaut : l'hôte d'`APP_URL` ; **en production `nuitsignal.rosyops.io`**, qui couvre `connect.` et `staging.` ; ne plus le changer ensuite), `WEBAUTHN_ORIGINS` (origines autorisées, séparées par des virgules ; défaut : l'origine d'`APP_URL`), `WEBAUTHN_RP_NAME` (défaut « NuitSignal »). Quand l'adresse courante n'est pas dans `WEBAUTHN_ORIGINS` ou ne dépend pas du RP ID (previews `nuit-signal.rosyops.io`), les passkeys sont désactivées : boutons masqués, message explicatif dans Sécurité ; le TOTP reste disponible. Une adresse IP n'est pas un RP ID valide : en local, utilisez `localhost`.
- Code : `src/lib/webauthn/` (`config.ts` règles pures, `service.ts` base et vérifications), `src/app/actions/passkeys.ts`, `src/components/PasskeyUi.tsx` et `PasskeyPanel.tsx`, `src/lib/email/templates/passkey-changed.ts`. Migration `0051_passkeys` : `webauthn_credentials`, `webauthn_challenges`, `sessions.passkey_verified_at`.

## Inscription neutre (confirmation par e-mail)

Pour ne pas révéler quelles adresses ont déjà un compte, l'inscription ne crée rien tout de suite : la réponse est la même pour toute adresse (« Un e-mail vient d'être envoyé… », durée de réponse égalisée).

- **Adresse nouvelle** : e-mail avec un lien (1 h, usage unique, hash seul stocké). Le compte est créé au clic sur le bouton « Activer mon espace » de la page `/confirmation/<jeton>` (la simple ouverture du lien ne crée rien, pour résister aux aperçus et antivirus d'e-mail).
- **Adresse déjà inscrite** : e-mail « Vous avez déjà un espace » avec liens de connexion et de réinitialisation. Aucun doublon créé.
- Limitation : 3 inscriptions/heure/e-mail, 10/heure/IP.
- **Preview** : `SIGNUP_EMAIL_CONFIRMATION=false` rétablit la création immédiate du compte, sans e-mail (ce mode révèle les adresses déjà inscrites : à réserver aux environnements de test). En production avec la confirmation activée, Resend doit être configuré, sinon l'inscription affiche « momentanément indisponible ».

## Compte de démo (test/preview)

Pour ne plus recréer un compte à chaque déploiement de preview, l'application peut créer un compte propriétaire prêt à l'emploi (avec les deux logements de démonstration) au démarrage, juste après les migrations. Réservé aux environnements de test : **ne rien définir en production**.

Variables à poser sur le preview Coolify :

- `DEMO_ACCOUNT_ENABLED=true`
- `DEMO_ACCOUNT_ALLOWED_HOST=*.nuit-signal.rosyops.io` : le domaine de `APP_URL` doit correspondre. Le joker de tête exige un sous-domaine, donc il ne couvre pas la production `nuit-signal.rosyops.io`. Un motif exact (`preview.exemple.fr`) est aussi accepté.
- `DEMO_ACCOUNT_EMAIL` et `DEMO_ACCOUNT_PASSWORD` (10 caractères au moins)
- facultatif : `DEMO_ACCOUNT_NAME` (« Compte démo » par défaut)

Garde-fous : sans le drapeau, rien ne se passe et rien n'est consigné. Avec le drapeau mais un domaine non autorisé, un mot de passe trop court ou un e-mail invalide, le compte n'est pas créé et la raison est écrite dans les journaux, sans empêcher le démarrage. Si l'adresse existe déjà, rien n'est modifié : changer le mot de passe dans les variables n'écrase pas celui du compte existant (utiliser « Mot de passe oublié » ou supprimer le compte). Coolify refusant les valeurs vides, on peut simplement ne pas créer ces variables en production, ou mettre `DEMO_ACCOUNT_ENABLED=false` et `DEMO_ACCOUNT_ALLOWED_HOST=disabled`.

## Démo publique (lecture seule)

Pour laisser un visiteur essayer le produit sans compte, on déploie une **seconde application Coolify** depuis ce même dépôt (branche `main`, déploiement automatique, sa propre base, domaine fixe, « Preview Deployments » désactivés). Elle affiche les logements de démonstration en lecture seule.

**Application de la démo** (par exemple `demo.nuit-signal.rosyops.io`) :

- `DEMO_READONLY=true`
- `DEMO_ACCOUNT_ENABLED=true`, `DEMO_ACCOUNT_ALLOWED_HOST=demo.nuit-signal.rosyops.io`, `DEMO_ACCOUNT_EMAIL` et `DEMO_ACCOUNT_PASSWORD` (long et aléatoire : personne ne le saisit, `/demo` ouvre la session)
- `DEMO_SIGNUP_URL=https://nuit-signal.rosyops.io/inscription`
- ne définir ni clé Anthropic, ni Resend, ni PriceLabs, ni SuperHote : les agents restent en mode déterministe et aucun e-mail ne part.

**Production** : `DEMO_URL=https://demo.nuit-signal.rosyops.io` affiche « Voir la démo, sans compte » sur les pages de connexion. Sans cette variable, le bouton n'existe pas. Ne jamais définir `DEMO_READONLY` en production.

Comment ça marche :

- Un verrou central (`src/proxy.ts`) refuse tout ce qui n'est pas une lecture (les actions serveur sont des POST), sauf le suivi d'activité de session. Une action ajoutée plus tard est donc verrouillée d'office.
- `/demo` ouvre la session du compte de démo. Elle n'existe que si `DEMO_READONLY=true` **et** que le compte de démo est autorisé sur ce domaine ; ailleurs elle répond « introuvable ». Limitée à 60 ouvertures par heure et par adresse IP.
- Sur la démo, connexion, inscription et mot de passe oublié redirigent vers `/demo` (ou vers `DEMO_SIGNUP_URL`). Après 15 minutes d'inactivité, la session expire et `/demo` en rouvre une.
- Un bandeau « Démo en lecture seule » propose « Créer mon compte » ; un clic sur un formulaire affiche un message plutôt qu'une erreur.
- Les données persistent entre les redéploiements (le seed ne recrée rien s'il existe). Pour repartir de données neuves, supprimer le volume de la base dans Coolify.

## Prix publié estimé (majorations par canal)

Le prix qui fait foi auprès des voyageurs est celui de SuperHote, après une majoration en pourcentage propre à chaque canal. SuperHote ne l'expose pas : le propriétaire la saisit dans le dossier du logement (« Majorations par canal »), à la création ou ensuite. Une majoration vide est **inconnue**, jamais 0 %.

- `price` (recommandé par PriceLabs) et `user_price` (envoyé à SuperHote) sont conservés séparément ; le moteur de prix n'y touche pas.
- Prix publié estimé = `price × (1 + majoration / 100)` (prix recommandé par PriceLabs), arrondi à l’euro à l’affichage, valeur exacte conservée ; `user_price` n’entre pas dans le calcul, il est affiché et conservé pour la comparaison avec SuperHote (`src/lib/pricing/published.ts`).
- **Commissions et montants** : SuperHote fait foi pour les réservations. `superhote-map.ts` lit `total_price`, `host_payout`, `price_details` (ménage, taxe de séjour) et `host_fees`. Le taux de commission suggéré dans « Coûts et seuils » = frais hôte ÷ montant payé hors taxe de séjour, avec la période des séjours ; une réservation au taux invraisemblable (> 40 %) est écartée et comptée ; le versement n'est pas un contrôle (sur Booking il retire d'autres frais). Les **frais de paiement Booking.com** sont déduits de l'écart de versement (total − taxe de séjour − commission − versement), en médiane des taux par réservation : 1,4 % sur l'API réelle (16/11/2026). PriceLabs ne sert plus que de repli (sa commission Airbnb est souvent à 0) et de contrôle croisé : les écarts de réservations sont signalés dans l'onglet SuperHote, jamais corrigés. Validé sur l'API réelle (16/11/2026) : `host_fees` en montants positifs, TVA hôte en ligne séparée (`value_added_tax_host`), taxe de séjour de type `guest_exclusive_tax_remitted_by_airbnb`. Une **réduction payée par Airbnb** (constatée à l'écran SuperHote le 01/12/2026, forme dans l'API à confirmer) est retirée de `total_price` mais pas du versement : quand versement + frais hôte + taxe de séjour dépassent le total du montant d'une ligne négative de `price_details` (ou de la somme de plusieurs, à 2 centimes près), elle est réintégrée à l'hébergement et à la base du taux de commission ; une remise accordée par l'hôte reste déduite, et rien n'est ajouté si un montant manque ou si la taxe de séjour n'est pas notée reversée par Airbnb. Après la mise à jour, une relecture SuperHote corrige les réservations qu'elle renvoie (sauf lecture plus ancienne que l'état connu). Un remboursement confirmé avant la correction sur une telle réservation garde son montant : s'il avait été réduit d'autant, l'écart réapparaît ; le retirer puis le confirmer à nouveau.
- **Dictionnaire des montants** : `src/lib/money/dictionary.ts` décrit chaque montant (source, taxes, frais, devise, signe, statut) ; `docs/dictionnaire-montants.md` en est généré par `npm run docs:money`. Tout nouvel identifiant `xxxCents`, colonne `xxx_cents` ou constante `XXX_CENTS` doit y être ajouté, sinon le test `src/lib/money/dictionary.test.ts` échoue ; un montant nommé autrement (euros, `cents` seul) n'est pas détecté et doit y être ajouté à la main. Ce qui n'est pas établi y est marqué « inconnu », jamais supposé.
- **Capacités des intégrations** : `src/lib/integrations/capabilities.ts` décrit ce que le code sait réellement faire pour chaque fournisseur (lecture, écriture, état affiché) ; `docs/capacites-integrations.md` en est généré par `npm run docs:capabilities`. Toute écriture passe par `checkWrite` / `executionBlock` : une écriture non développée est refusée côté serveur, rejetée par l'auditeur et grisée dans la fiche du dossier. Ajouter une capacité, c'est l'ajouter au catalogue, sinon le test de synchronisation échoue.
- `src/lib/integrations/superhote-check.ts` prépare la comparaison avec le prix réel SuperHote (tolérance 1 €). Non branchée : le format de l'API SuperHote reste à valider sur un cas réel.

## Connexion SuperHote (lecture seule)

Le jeton API se saisit par logement, à la création du logement (étape 2 du parcours, avant PriceLabs ; facultatif, « Je le ferai plus tard ») ou plus tard dans l'onglet *SuperHote*, avec les seuls droits `rentals.read`, `calendar.read` et `reservations.read`. Il est vérifié, chiffré comme la clé PriceLabs, et le rattachement au logement SuperHote est toujours confirmé par le propriétaire (un logement SuperHote ne peut alimenter qu'un seul logement NuitSignal).

- **Canal des réservations** : celles que PriceLabs transmet sans canal reçoivent celui de SuperHote (rapprochement par identifiant, sinon par dates exactes d'arrivée et de départ si une seule réservation correspond). Une ambiguïté n'est jamais tranchée ; un choix manuel du propriétaire prime.
- **Comparaison des prix** : le prix de calendrier SuperHote est comparé au `user_price` PriceLabs sur les nuits libres (tolérance 1 €). Identiques : le prix du calendrier SuperHote est avant majoration par canal. La documentation SuperHote ne le précise pas, d'où cette vérification sur données réelles.
- SuperHote est relu avec PriceLabs avant chaque revue ; un échec SuperHote n'interrompt jamais la lecture PriceLabs.
- Code : `src/lib/integrations/superhote.ts` (client), `superhote-map.ts` (traduction, testée), `src/lib/services/superhote-read.ts` et `superhote-sync.ts`. Variable facultative `SUPERHOTE_API_BASE`.
- Point à valider sur un compte réel : la documentation ne précise pas la clé du tableau dans `result`, ni de filtre par logement sur `/reservations` ; le client est tolérant sur la forme et filtre côté serveur.

## Isolation entre propriétaires, journal d'audit et fonctions activées

- **Application** : chaque requête filtre par propriétaire (`tenant_id`), et des tests tentent explicitement des accès croisés (`npm run test:db`).
- **Base (RLS)** : la migration `0011` crée le rôle `nuitsignal_app` (sans connexion) et une politique `tenant_isolation` sur toutes les tables portant `tenant_id`. Avec `TENANT_RLS=on`, `withTenant()` (`src/db/tenant.ts`) endosse ce rôle le temps d'une transaction : la base ne montre ni n'accepte que les lignes du propriétaire, même si une requête oublie son filtre (elle ne protège pas d'une injection SQL arbitraire) ; ce rôle ne peut que lire et ajouter au journal d'audit. Aujourd'hui l'API et la page du journal d'audit passent par ce chemin ; les autres lectures s'y raccordent au fil des évolutions. `/api/health` affiche `tenantIsolation` : `unavailable` (rôle ou politiques absents), `available` (en place, non exigée), `enforced` (exigée) ; avec `TENANT_RLS=on` sans isolation, il répond 503. Le statut vient d'une sonde réelle (le rôle est endossé). Une base sans droit `CREATEROLE`, ou dont le propriétaire ne peut pas endosser le rôle, reste en `unavailable`. `TENANT_RLS=on` ne protège aujourd'hui que le chemin du journal d'audit : ce n'est pas encore une isolation globale.
- **Droits d'écriture** (`src/lib/rbac.ts`) : chaque écriture (écran et API) est contrôlée côté serveur. Logements (dossier, annonces, connexions, coûts, stratégie, validations, coupe-circuits) : propriétaire du compte, administrateur, revenue manager (`property.manage`). Réglages de l'espace (nom, clés et modèles d'IA, plafond, priorisation, démonstration) : propriétaire du compte et administrateur (`workspace.manage`). Le circuit de décision, les promotions, les rapports et la suppression d'un logement ont leurs droits propres. Les autres rôles lisent (formulaires verrouillés, écrans de saisie réservés) ; poser une question aux agents reste ouvert à tous. Le marqueur « logement pilote » (page Validations, `properties.reconciliation_required`) est un réglage de l'exploitant de la plateforme (`LLM_ADMIN_EMAILS`), quel que soit le rôle, et seulement pour les logements de son propre espace (autre espace : « Logement introuvable ») : les autres comptes le lisent, leur tentative est refusée et consignée. Un refus répond 403 par l'API et s'inscrit au journal (`access.denied`). Chaque action et route qui écrit est déclarée dans `src/lib/rights-catalog.ts` (les tests échouent sinon).
- **Journal d'audit (US-012)** : ajout seul, garanti par des déclencheurs PostgreSQL ; chaque action serveur est déclarée dans `src/lib/audit/coverage.ts` (un test échoue sinon).
- **Fonctions activées (US-013)** : Paramètres › Compte & sécurité → « Fonctions activées ». Un drapeau ne peut que couper (écriture automatique par API, lectures planifiées, revue automatique), pour tout l'espace, un logement ou une intégration ; chaque changement est journalisé.

## Portefeuille : propriétaires, logements, annonces (US-020)

- **Entités** : un espace (`tenants`) regroupe des **propriétaires** (`owners`, dont un « par défaut », créé automatiquement et jamais supprimable), des **logements** (`properties`, rattachés à un propriétaire) et des **annonces** (`listings`, une par canal Airbnb, Booking.com ou direct). La migration `0014` reprend les espaces existants : propriétaire par défaut créé, logements rattachés.
- **Écrans** : Paramètres › Propriétaires ; fiche d'un logement → onglet Annonces ; fiche → « Supprimer » (le nom du logement est ressaisi) ; Paramètres › Compte & sécurité → nom de l'espace ; étape « Le logement » du parcours (le choix du propriétaire n'apparaît que s'il y en a plusieurs).
- **Règles** : un identifiant d'annonce ne désigne qu'un seul logement de l'espace ; au plus une annonce *active* par canal Airbnb ou Booking ; l'identifiant Airbnb se déduit de l'adresse ; un logement de démonstration ne se modifie ni ne se supprime ; la suppression d'un logement est réservée au propriétaire du compte et à l'administrateur (droit `property.delete`, refus journalisé) et refusée tant qu'une action de revenu est en cours. Tout est journalisé. La suppression d'un espace entier relève de l'US-123 (RGPD).
- **API REST** (session du cockpit, jamais de clé ni de réglage interne dans les réponses ; erreurs `{ error: { code, message } }`) : `GET|POST /api/v1/owners`, `PATCH|DELETE /api/v1/owners/{id}`, `GET|POST /api/v1/properties`, `GET|PATCH|DELETE /api/v1/properties/{id}` (DELETE : `{ "confirmName": "<nom exact>" }`, 403 si le rôle ne le permet pas), `GET|POST /api/v1/properties/{id}/listings`, `PATCH|DELETE /api/v1/properties/{id}/listings/{listingId}` (PATCH : `externalId`, `url`, `title`, `status` ACTIVE|ARCHIVED). Une requête qui modifie depuis une autre origine est refusée.
- Code : règles pures `src/lib/portfolio.ts`, services `src/lib/services/portfolio.ts` (utilisés par les écrans et l'API), actions `src/app/actions/portfolio.ts`, routes `src/app/api/v1/`.

## Mapping des identifiants externes (US-021)

Page `/logements/{id}/mapping` : pour chaque logement, ce que désignent PriceLabs, SuperHote, Airbnb et Booking.com, les écarts détectés (ville, chambres, capacité, incohérence entre outils) et une **confirmation par une personne**, tracée (`mapping.confirmed`). L'annonce PriceLabs est obligatoire pour confirmer ; les autres sont facultatives et restent vides tant qu'elles sont inconnues. La confirmation est **périmée** dès qu'un identifiant change (empreinte des identifiants). Un écart détecté n'interdit pas la confirmation mais exige que la personne déclare l'avoir vérifié ; les écarts sont gardés dans le journal.

API : `GET` et `POST /api/v1/properties/{id}/mapping` (session). Migration `0015_property_mapping` : une colonne `properties.mapping`, idempotente. Aucune nouvelle variable d'environnement.

## Modèle économique versionné (US-022)

Chaque changement de commission, de frais de paiement, de coût, de seuil ou de taxe de séjour crée une **version** (`economic_model_versions`) : numéro, date, auteur, et la liste de ce qui a changé (avant → après, « inconnue » quand la valeur n'est pas renseignée). Écran `/logements/{id}/versions-economie`, API `GET /api/v1/properties/{id}/economics/versions`. Une version n'est jamais modifiée ni supprimée : le rôle applicatif de la base n'a que `SELECT` et `INSERT` sur la table (isolation par tenant également). Pendant la création d'un logement, les sauvegardes d'étape ne sont pas versionnées : la version 1 naît à la validation des coûts. Le numéro de version de la **stratégie** ne bouge plus quand le modèle économique change. Migration `0016_economic_versions` idempotente : elle reprend chaque logement réel déjà renseigné en version 1 (auteur « système »). Aucune nouvelle variable d'environnement.

## Strategy Builder (US-023)

Page `/logements/{id}/strategie` : un **brouillon** (objectif, positionnement, séjour minimum, cumul de remises maximal 0–50 %, variation de prix sans validation renforcée 1–30 %) sans aucun effet, la **comparaison** avec la stratégie en vigueur, la **publication** (nouvelle version, note facultative) et l'**historique** de toutes les versions avec leur origine (Strategy Builder, dossier, relecture PriceLabs, action approuvée ou annulée, restauration). La **restauration** d'une version recrée ses réglages comme nouvelle version ; l'historique n'est jamais réécrit et les prix de base, minimum et maximum (pilotés par PriceLabs et les actions) ne sont pas restaurés. Un brouillon dont la stratégie a changé entre-temps est « périmé » : il ne se publie pas avant d'être enregistré de nouveau. Le Builder est indisponible pour un logement de démonstration ou en création.

Toute écriture de la stratégie passe par un point unique (`commitStrategy`) : verrou du logement, numéro de version incrémenté atomiquement, version enregistrée avec la modification. API : `GET`, `PUT` (brouillon), `DELETE` (abandon) sur `/api/v1/properties/{id}/strategy`, `POST` sur `.../strategy/publish` et `.../strategy/rollback`. Table `strategy_versions` en ajout seul pour le rôle applicatif (SELECT et INSERT), isolée par tenant. Migration `0017_strategy_versions` idempotente : version de départ pour les logements déjà lancés. Aucune nouvelle variable d'environnement.

## Ingestion SuperHote par webhooks (épic 3)

Plan, ordre des US et référence fonctionnelle : [`docs/epic-3-ingestion-superhote.md`](docs/epic-3-ingestion-superhote.md). Pas de Make : NuitSignal s'abonne lui-même aux webhooks sortants de l'API SuperHote.

### Webhooks SuperHote (US-030)

- **Activation** : fiche du logement → onglet SuperHote → « Activer les webhooks ». NuitSignal crée chez SuperHote (`POST /webhooks`) un abonnement aux événements `reservation.created`, `reservation.updated` et `reservation.canceled`. Le jeton doit porter le scope `public-api:webhooks.manage`. Un seul webhook est créé par compte SuperHote (limite de 10 par compte) ; le logement est retrouvé par le `rental_id` de la réservation.
- **Adresse** : `APP_URL` (ou `SUPERHOTE_WEBHOOK_BASE_URL`) + `/api/webhooks/superhote/<identifiant opaque>`. Elle doit être en https et publique : sur un poste local ou une Preview protégée, l'activation est refusée avec un message clair.
- **Sécurité** : signature `X-Superhote-Signature` (HMAC-SHA256 du corps brut, secret `whsec_…` chiffré en base, comparaison à temps constant) vérifiée avant tout traitement ; corps lu en flux et limité à 256 Ko (413 au-delà, même sans `Content-Length`) ; le corps signé fait foi (un en-tête qui le contredit est refusé) ; instance protégée par mot de passe (Preview) : activation refusée ; aucune donnée du voyageur conservée.
- **Idempotence** : chaque livraison est inscrite dans `webhook_deliveries` sous `X-Superhote-Delivery` avant d'être traitée ; une nouvelle tentative de SuperHote ne produit aucun second effet. Une livraison n'est traitée que par celui qui la « réclame » (aucun double traitement). Une panne transitoire est renvoyée à SuperHote (500) : il réessaie à 1 puis 5 minutes et la même livraison est reprise (3 tentatives au plus) ; ensuite elle reste `FAILED`, visible, et la réconciliation (US-032) et le rejeu (US-033) rattrapent l'écart. Supprimer le webhook conserve l'historique des livraisons.
- **Annulations** : une annulation faite par l'API arrive en `reservation.updated` avec `status_label` = `CANCELED` ; elle est traitée comme une annulation.

### Données personnelles (US-034)

Aucune identité de voyageur n'est conservée : l'ingestion ne garde que les champs d'une liste blanche. Les envois aux modèles de langage, les journaux du serveur et le journal d'audit masquent en plus e-mails, téléphones, IBAN, cartes et secrets (`src/lib/privacy/pii.ts`). `LOG_PII_MASKING=off` désactive le seul masquage des journaux, pour le débogage local.

## Observabilité (US-120)

Tout reste sur le VPS, sans service tiers. Journaux **JSON sur la sortie standard** (`level`, `time`, `msg`, `requestId`, `job`/`jobId`, `tenantId`, `durationMs`), données personnelles masquées, lisibles dans Coolify (onglet *Logs*) ; identifiant de requête `x-request-id` toujours généré par le serveur et renvoyé dans chaque réponse (celui envoyé par le client est gardé à part, `clientRequestId`) ; battement de cœur de chaque tâche planifiée ; `/api/health` (public et minimal : champs historiques, `database` et `summary.level` ; le détail est dans l'écran exploitant) et `/api/health/live` ; alertes d'exploitation par e-mail (Resend) aux adresses de `LLM_ADMIN_EMAILS` ; écran **Paramètres › Santé de la plateforme** réservé à l'exploitant. Variable : `LOG_LEVEL` (`debug`, `info`, `warn` ou `error`, `info` par défaut ; les 2xx des routes très interrogées comme `/api/jobs` ne sont écrits qu'en `debug` ; les tests tournent en `error`). Détail, champs, seuils, SLO et lecture des journaux dans Coolify : [docs/observabilite.md](docs/observabilite.md).

### Conservation, export et suppression (US-123)

Documentation : `docs/rgpd/` (inventaire, registre des traitements, sous-traitants et régions, durées de conservation, droits, incident ; les points à confirmer et à valider juridiquement sont listés dans `points-a-valider.md`). La page publique `/confidentialite` est générée depuis `docs/rgpd/politique-de-confidentialite.md` : après une modification, lancer `npm run docs:privacy` (un test vérifie que le fichier généré est à jour).

- **Voyageurs** : l'identité (nom, e-mail, téléphone) est pseudonymisée 3 ans après la date de départ du séjour ; montants, dates, nuits et canal sont conservés. La tâche planifiée `retention` (battement de cœur `retention` dans « Santé de la plateforme » et `retention_runs`), séparée du planificateur des lectures et des revues, contrôle toutes les heures et ne passe qu'une fois par 24 h ; lectures par pages, filtre en SQL, une transaction par lot, contrôles d'ajout seul par tranches et une fois par semaine. Les tables en ajout seul (journal d'audit, instantanés, historique des réservations) ne sont jamais modifiées par la tâche : elle les contrôle et le rapport l'indique ; les nouvelles écritures sont pseudonymisées à la source.
- **Comptes** : depuis Paramètres > Compte > Données personnelles, l'utilisateur exporte ses données (archive ZIP : JSON + CSV) et demande la suppression de son compte (mot de passe, puis saisie de `SUPPRIMER`). Délai de grâce de 30 jours, annulable en se reconnectant ou par le lien reçu par e-mail ; se reconnecter demande de confirmer que cela annule la suppression ; après l'échéance, la connexion est refusée (« Compte en cours de suppression définitive ») jusqu'à la purge. L'espace est ensuite purgé et le journal d'audit pseudonymisé par une fonction SQL dédiée (`ns_rgpd_pseudonymize_audit`, migration 0048, refusée sans demande échue, remplacement constant, `EXECUTE` retiré à `PUBLIC`) : le déclencheur d'ajout seul reste actif et refuse tout autre UPDATE, DELETE ou TRUNCATE. **Défense en profondeur, pas une garantie absolue** : le propriétaire de la base peut toujours désactiver un déclencheur. Export et suppression sont réservés au propriétaire du compte (permission `account.data`). Le compte de démonstration est refusé.
- **`RETENTION_MODE`** (`report` par défaut ; `active` pour agir ; absent, vide ou invalide : `report`, Coolify refusant les valeurs vides). Elle ne règle que la **pseudonymisation des voyageurs** : en `report`, aucune donnée de voyageur n'est modifiée. La **purge d'un compte** demandée par la personne n'en dépend pas : elle a lieu à l'échéance dans les deux modes. Le rapport est visible de l'exploitant (`LLM_ADMIN_EMAILS`) dans Paramètres > Compte.

## Exploitation : runbooks d'incident (US-122)

`docs/runbooks/` contient la marche à suivre pour chaque situation d'incident, écrite pour une exploitante seule sur Coolify et le VPS : application indisponible, base de données indisponible ou disque plein, restauration, SuperHote dégradé, PriceLabs dégradé en lecture ou en écriture (verrou `PRICELABS_WRITE_ENABLED`, retour arrière), tâche planifiée en retard, fuite de secret (rotation), violation de données personnelles, Resend en panne, fournisseur de modèle de langage en panne. Point d'entrée : [`docs/runbooks/README.md`](docs/runbooks/README.md) (niveaux de gravité, qui fait quoi, premiers gestes, alerte → runbook). Chaque alerte d'exploitation (écran Santé, e-mail) et chaque alerte d'exécution (écran Alertes, e-mail) renvoie à sa procédure. Chaque runbook a une section « Manques constatés » qui liste ce que l'application ne sait pas faire (par exemple pas de coupe-circuit automatique), plutôt que de le supposer.

## Développement

```bash
cp .env.example .env        # renseigner DATABASE_URL
npm install
npm run dev                 # les migrations s'appliquent au démarrage
npm test                    # tests du moteur (planchers, cumul, cas dorés, machine à états)
npm run db:generate         # après une modification de src/db/schema.ts
npm run db:idempotent       # obligatoire juste après db:generate : rend la migration rejouable sans erreur (un test échoue sinon)
```

### Test de charge (US-124)

Banc de charge local (100 logements, parcours authentifiés, revue planifiée, quota PriceLabs) : `npm run charge:fumee` (≈ 35 s, profil pilote), `npm run charge:seed`, `npm run charge:run`. Méthode, seuils, résultats et dette : [docs/test-de-charge.md](docs/test-de-charge.md). Hors CI (trop long). `PRICELABS_MAX_CALLS_PER_MINUTE` (défaut 50) plafonne les appels PriceLabs par minute, par clé et par processus.

### Intégration continue (GitHub Actions)

Le workflow `.github/workflows/ci.yml` s'exécute sur chaque pull request et chaque push sur `main`, avec trois contrôles indépendants : **Typecheck et tests** (`npm run typecheck` et `npm test`), **Tests base de données** (`npm run test:db` sur un PostgreSQL 16 jetable, qui rejoue aussi chaque migration deux fois) et **Build** (`npm run build`). Le workflow n'utilise aucun secret et ne déploie rien : le déploiement reste assuré par Coolify. Pour lancer les mêmes tests en local, créez une base dont le nom contient « test » et exportez `TEST_DATABASE_URL` avant `npm run test:db`.

Un quatrième contrôle, **Tests E2E (Playwright)**, ouvre l'application dans un vrai navigateur, sur écran de bureau et sur mobile (390 px et 360 px), avec le compte de démo. Il vérifie que les pages principales s'ouvrent sans défiler horizontalement et que la frise du cycle reste lisible (`e2e/`, assistants de mesure dans `e2e/helpers/layout.ts`). La suite est coupée en 4 morceaux lancés en parallèle (jobs « E2E (morceau n/4) », chacun avec sa base jetable), qui réutilisent la compilation du job Build ; le contrôle « Tests E2E (Playwright) » réunit leurs résultats en un seul rapport HTML (captures et traces comprises), joint à l'exécution GitHub. Le job « Sauvegarde et restauration » (US-121) ne tourne sur une PR que si `scripts/backup/`, `drizzle/`, `drizzle.config.ts`, `src/` ou `docker-compose.yml` (ou la CI) changent. Le job « Landing » ne tourne sur une PR que si `landing/` (ou la CI) change. En local : construire l'application (`npm run build`), démarrer avec le compte de démo configuré (voir « Compte de démo »), puis `E2E_EMAIL=… E2E_PASSWORD=… npm run e2e` (variables décrites dans `.env.example`). Verrou d'écriture PriceLabs en E2E : la CI ne pose pas `PRICELABS_WRITE_ENABLED` (l'application principale reste fermée, `e2e/pricelabs-fake.spec.ts` et `e2e/temoin-ecriture.spec.ts` vérifient « Désactivée sur cet environnement »). `playwright.config.ts` lance en plus une seconde instance de l'application (port `E2E_WRITE_OPEN_PORT`, 3001 par défaut, même base, avec son propre faux serveur PriceLabs sur `E2E_WRITE_OPEN_FAKE_PORT`, 4012 par défaut, pour ne pas fausser les contrôles « aucune écriture » des autres tests) avec `PRICELABS_WRITE_ENABLED=true` et `NS_BACKGROUND_DISABLED=1` (variable qui coupe le travail de fond de l'instance : planificateur, surveillance d'exécution et de dérive, conservation des données, registre LLM, surveillance d'exploitation, tâches lancées depuis l'écran ; migrations conservées ; absente ou autre valeur = tout tourne ; elle évite que deux instances sur la même base fassent le travail deux fois), utilisée seulement par `e2e/temoin-ecriture-ouvert.spec.ts` (adresses transmises par `E2E_WRITE_OPEN_URL` et `E2E_WRITE_OPEN_FAKE_URL`, posées par la configuration ; fichier ignoré sans cette instance). Tout nouvel écran ou toute modification d'interface doit s'accompagner d'un test dans `e2e/`.

Le workflow `.github/workflows/preview-smoke.yml` rejoue, sur la Preview Coolify de chaque PR, les seuls tests étiquetés `@smoke` (connexion, pages principales, mode poche, dossier, application installable), sur bureau et mobile 390 px : la suite complète tourne déjà dans la CI. Pour ajouter un parcours essentiel à ce test de fumée : `test("…", { tag: "@smoke" }, async (…) => …)`. En local : `npx playwright test --grep @smoke`.

Largeurs ciblées (`e2e/couverture.ts`) : tous les fichiers de tests tournent sur bureau et en 390 px ; la largeur 360 px (petit téléphone) est réservée aux fichiers de mise en page. Ceux qui n'en vérifient rien sont listés dans `SANS_360`. Un nouveau fichier tourne par défaut aux trois largeurs.

## Landing (site vitrine)

Le site vitrine `nuitsignal.rosyops.io` vit dans `landing/` : site statique avec sa propre image nginx, déployé comme une application Coolify distincte (*Base Directory* `/landing`, *Watch Paths* `landing/**`). Voir `landing/README.md`. Tests : `npm run e2e:landing` (job CI « Landing » : image Docker construite puis testée dans Chrome).

## Déploiement sur Coolify

1. **Projet → New Resource → Public/Private Repository**, choisir ce dépôt, branche `main`.
2. **Build Pack : Docker Compose**, fichier `docker-compose.yml` à la racine.
3. Coolify génère le mot de passe PostgreSQL (`SERVICE_PASSWORD_POSTGRES`) et l'URL du service `app`. Dans **Domains** du service `app`, saisir votre domaine (par exemple `https://rm.rosyops.io`) — le port interne est 3000.
4. `APP_SECRET` est générée par Coolify (`SERVICE_PASSWORD_64_APPSECRET`) : ne la modifiez pas ensuite, elle chiffre les clés API enregistrées (PriceLabs, SuperHote et les clés de modèles des propriétaires). **Supprimez `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` et `OPENAI_MODEL` s'ils existent** : le serveur n'utilise plus aucune clé de modèle, chaque propriétaire saisit les siennes dans Intégrations (sans clé Anthropic, ses agents passent en mode déterministe). Facultatif, dans **Environment Variables** : `ANTHROPIC_MODEL` (modèle Anthropic de démarrage, utilisé avec la clé du propriétaire tant qu'aucun modèle n'est qualifié) ; `SESSION_IDLE_MINUTES` (minutes d'inactivité avant déconnexion automatique, 15 par défaut, minimum 2 ; redéployer après modification) et `REMEMBER_ME_DAYS` (jours pendant lesquels un appareil « Rester connecté » reste reconnu, 30 par défaut, de 1 à 90 ; 0 désactive la fonction ; voir « Rester connecté »). `MFA_ISSUER_NAME` (nom affiché dans l'application d'authentification, « NuitSignal » par défaut, jamais vide ; voir « Double authentification »). `WEBAUTHN_RP_ID` (domaine des passkeys, `nuitsignal.rosyops.io` en production), `WEBAUTHN_ORIGINS` (origines autorisées, défaut : l'adresse publique) et `WEBAUTHN_RP_NAME` (« NuitSignal » par défaut) : jamais vides, voir « Passkeys ». Pour le **mot de passe oublié** : `RESEND_API_KEY`, `EMAIL_FROM` (domaine vérifié dans Resend) et, facultatifs, `EMAIL_REPLY_TO` et `PASSWORD_RESET_MINUTES` (30 par défaut). `SIGNUP_EMAIL_CONFIRMATION` (`true` par défaut ; `false` en preview pour s'inscrire sans e-mail de confirmation). `ACTIVATION_SHADOW_MIN_DAYS` (durée minimale d'observation avant activation d'un logement, 14 par défaut, de 0 à 90 ; une valeur invalide revient à 14 ; 0 supprime le délai, voir « Checklist de qualité et activation » ; redéployer après modification). `TENANT_RLS` (`off` par défaut ; `on` pour exiger l'isolation par la base, voir « Isolation entre propriétaires »). `LOG_PII_MASKING` (`on` par défaut ; masque les données personnelles dans les journaux du serveur, voir « Données personnelles »). `RETENTION_MODE` (`report` par défaut ; `active` pseudonymise les voyageurs 3 ans après le départ ; la purge des comptes dont la suppression est échue ne dépend pas de cette variable, voir « Conservation, export et suppression »). `LOG_LEVEL` (`info` par défaut ; `debug`, `info`, `warn` ou `error` ; journaux JSON, voir « Observabilité »). `LLM_ADMIN_EMAILS` désigne aussi l'exploitant qui voit « Santé de la plateforme » et reçoit les alertes d'exploitation par Resend. `EXECUTION_WATCH_MINUTES` (cadence de la surveillance des alertes d'exécution, 5 par défaut, de 1 à 7 ; une valeur invalide revient à 5 ; redéployer après modification, voir « Alertes d'exécution (US-094) »). `PRICELABS_WRITE_ENABLED` (`false` par défaut ; `true` autorise l'écriture des prix chez PriceLabs sur les logements réels, voir « Exécution PriceLabs »). Pour le compte de démo du preview : voir « Compte de démo (test/preview) ». Voir les sections « Mot de passe oublié » et « Inscription neutre ».
5. **Deploy**. Contrôle : `https://<domaine>/api/health` répond `{"status":"ok",…}` (avec `summary.level` ; le détail est dans Paramètres › Santé de la plateforme, voir « Observabilité »). Le HEALTHCHECK Docker et la CI Preview s'appuient sur cette route ; `/api/health/live` (`{"status":"alive"}`) sert à une sonde extérieure.
6. Ouvrir le domaine, créer votre compte : les deux logements de démonstration s'installent et la première revue s'exécute.

Les données vivent dans le volume `nuitsignal-db`. **Sauvegardes chiffrées et restauration testée (US-121)** : voir la section ci-dessous et `docs/sauvegardes.md` (planification, copie hors du VPS, procédure de restauration chronométrable).

## Sauvegardes et restauration (US-121)

Objectifs du Blueprint §16.5 : **RPO 24 h** (une sauvegarde chiffrée par jour), **RTO 8 h** (restauration documentée pas à pas et testée). Scripts dans `scripts/backup/` (shell POSIX) : `backup.sh` (pg_dump compressé, chiffré par gpg (AES-256, intégrité authentifiée ; gpg est installé à la volée par apk dans l'image alpine, ou via une image dérivée), somme SHA-256, manifeste, rotation), `restore.sh` (déchiffre, vérifie, restaure dans une base cible, puis contrôle migrations, comptages, déclencheurs d'ajout seul du journal d'audit, politiques RLS et requêtes métier), `verify-latest.sh` (test mensuel).

- Variables (décrites dans `docker-compose.yml` et `.env.example`) : `BACKUP_ENCRYPTION_KEY` (**obligatoire**, générée par Coolify ; sans elle la sauvegarde est refusée, jamais de copie en clair ; à copier hors du VPS, la perdre rend les sauvegardes illisibles), `BACKUP_DIR` (`/backups`), `BACKUP_KEEP_DAILY` (7), `BACKUP_KEEP_MONTHLY` (12), `BACKUP_MAX_AGE_HOURS` (26). Conserver aussi `APP_SECRET` hors du VPS : il chiffre les clés API enregistrées.
- Coolify : onglet **Scheduled Tasks** du service, conteneur `db`, commande `sh /backup/backup.sh` à `0 3 * * *`, et `sh /backup/verify-latest.sh` le 1er de chaque mois (`0 5 1 * *`). Copie hors du VPS (par exemple rclone vers un stockage S3) : voir `docs/sauvegardes.md`.
- Restaurer : `sh /backup/restore.sh --target-db <base neuve> /backups/nuitsignal-AAAAMMJJTHHMMSSZ.dump.enc` ; refuse d'écraser une base non vide sans `--force`, et la base en service même avec `--force` (sauf `--i-know-this-is-production`). Régler le délai (Timeout) de la tâche planifiée Coolify bien au-delà de la durée d'une sauvegarde (voir `docs/sauvegardes.md`).
- CI : le job « Sauvegarde et restauration » rejoue toute la chaîne sur PostgreSQL 16 (sauvegarde, base vierge, restauration, comptages et empreintes identiques, déclencheurs et RLS présents, cas d'échec). Il n'est pas dans les checks requis de `main` : à ajouter dans la protection de branche si souhaité. En local : `BACKUP_TEST_SOURCE_DB=<base migrée et alimentée par scripts/backup/seed-test-data.ts> sh scripts/backup/test-chaine.sh`.

## Exécution PriceLabs (épic 9)

Une action approuvée sur un logement réel peut modifier PriceLabs (prix minimum, prix de base, prix datés à prix fixe), avec relecture de confirmation, journal d'idempotence (`external_writes`) et reçu ; le détail, les limites et la procédure de première écriture sont dans `docs/epic-9-execution-pricelabs.md`. **Fermée par défaut** : la variable `PRICELABS_WRITE_ENABLED` (`true` pour ouvrir, tout autre état = fermée) est la seule porte d'entrée ; ne la créez pas, ou mettez `false`, tant que la procédure n'est pas validée sur le staging. La démonstration reste simulée. Migration `0025_us_090_external_writes` idempotente. **Écriture témoin** : avant d'ouvrir le verrou pour de vrai, la fiche du logement (onglet « PriceLabs ») propose une écriture témoin, sans effet commercial (un prix daté égal au prix envoyé à SuperHote (`user_price`) sur une date libre de J+45 à J+89, relu puis retiré), avec fenêtre de confirmation, mêmes garde-fous que les vraies écritures, preuve étape par étape (horodatage, reçu, empreintes) conservée et tracée à l'audit ; la page Intégrations affiche « Écriture vérifiée sur ce compte le … ». Procédure pas à pas pour la propriétaire (poser `PRICELABS_WRITE_ENABLED=true` sur le staging, lancer le témoin sur Châtillon, lire la preuve, laisser ouvert ou refermer) : `docs/epic-9-execution-pricelabs.md`, section « Écriture témoin et validation sur un vrai compte ». Migration `0049_ecriture_temoin` idempotente (table `write_witnesses`, `external_writes.witness_id`).

**Alertes d'exécution (US-094)** : l'écran `/alertes` (pastille dans le menu) liste les échecs d'écriture, écritures non confirmées, retours arrière en échec, préconditions refusées, écarts chez PriceLabs (relecture des écritures déjà faites toutes les 6 h au plus) et actions bloquées en exécution (plus de 8 min). Une alerte naît au moment de l'échec ; elle se résout d'elle-même quand la situation redevient conforme. Si `RESEND_API_KEY` et `EMAIL_FROM` sont renseignées, un e-mail part au propriétaire, à l'administrateur et au revenue manager ; sinon l'alerte reste visible dans l'application (écran `/alertes` et pastille), sans aucune tentative d'envoi. Un envoi refusé par Resend est relancé à chaque passage de la surveillance, 5 envois au plus par alerte et seulement pour les alertes créées ou tentées depuis moins d'une heure (pas de salve d'anciennes alertes au déploiement ou à la configuration de Resend). La surveillance a sa propre tâche (détection rapide, séparée de la dérive et des relances d'e-mail, qui ont leurs verrous et un budget de 90 s), toutes les `EXECUTION_WATCH_MINUTES` minutes (facultative, 5 par défaut, de 1 à 7 ; redéployer après modification) : au pire 13 minutes entre une action bloquée et son e-mail avec la valeur par défaut, 15 au maximum (tableau dans `docs/epic-9-execution-pricelabs.md`). Les migrations `0027` et `0044` sont idempotentes et s'appliquent au démarrage.


## Checklist de qualité et activation (US-024)

Un logement passe d'**Observation** à **Actif** seulement si la checklist de qualité (`/logements/[id]/qualite`, `GET /api/v1/properties/{id}/quality`) n'a plus aucun point bloquant. Le lancement en Observation (parcours de création) est inchangé.

- **Bloquants** : identité du logement, annonce PriceLabs rattachée, grille de prix lue, modèle économique complet, mapping des identifiants confirmé (US-021), prix de base/minimum/maximum cohérents (une valeur inconnue ne valide jamais le point).
- **Conditions du blueprint (§6.1)** : observation d'**au moins 14 jours** (réglable, voir ci-dessous) depuis le lancement ; **planchers validés** par une personne (grille canal × séjours de 2, 7 et 28 nuits, page `/logements/[id]/validations`, `GET/POST /api/v1/properties/{id}/validations…`), la validation devient « périmée » si les coûts changent (empreinte de la grille)  ; sur un logement déjà actif, les planchers périmés se revalident depuis la même page (`POST …/validations/floors` accepté en observation et en activité, refusé en démonstration et en création), et l'événement d'audit `property.floors_validated` porte `propertyStatus` ; **échantillon de réservations rapproché, exigé des seuls logements pilotes** (marqueur `properties.reconciliation_required`, posé par l'exploitant de la plateforme ; pour un logement pilote le point est bloquant, pour les autres c'est un simple conseil « Non vérifié sur relevés : contrôles automatiques de cohérence uniquement », avec la liste des alertes de cohérence actives et le lien « Vérifier sur mes relevés » vers l'import, inchangé ; un logement déjà actif ne change pas d'état) (calculé à partir des relevés Airbnb / Booking.com importés sur la page Validations : au moins 10 réservations comparées, toutes à ±1 %, aucune ligne non comparable, et chaque plateforme Airbnb ou Booking.com ayant des séjours terminés comparée ; détail dans `docs/epic-5-metrics-economics.md`, US-054). Les validations sont en ajout seul (table `activation_validations`, migration `0018`, idempotente, RLS) et tracées (`property.floors_validated`, `property.statement_imported`, `property.statement_removed`, `property.guest_refund_confirmed`, `property.guest_refund_removed`, `property.booking_tax_confirmed`, `property.statement_amounts_confirmed`, `property.statement_confirmation_removed`).
- **Montants que SuperHote ne transmet pas** : sur un relevé Booking.com, une taxe de séjour absente (retirée du relevé pour la comparaison seulement), une réservation reçue à 0 € (montants repris du relevé) ou un séjour qu'il ne transmet pas du tout (ajouté d'après le relevé, puis effacé dès que SuperHote le transmet) se confirment sur la page Validations, après vérification. Quand l'ajout est impossible, la ligne nomme la réservation en cause ; si c'est une seule fiche « Direct » aux dates exactes que la personne déclare être le même séjour, il se fait à sa place et la fiche sort des calculs (réversible). Les montants repris ou ajoutés comptent dans le revenu mais restent hors échantillon. Les confirmations résistent aux relectures, cèdent à la source dès qu'elle transmet ses montants et tombent avec leur relevé ou quand leur ligne change. Détail : [docs/epic-5-metrics-economics.md](docs/epic-5-metrics-economics.md).
- **À surveiller** (n'empêchent pas) : SuperHote rattaché, valeurs économiques provisoires.
- **Activation** : `POST /api/v1/properties/{id}/activate` ou bouton de la page. Le contrôle est refait dans la transaction, sur la ligne verrouillée ; refus (400) avec la liste des points à corriger ; événement d'audit `property.activated` avec le détail de la checklist. Un logement de démonstration ou en création ne s'active pas.
- Une variable d'environnement facultative : la durée minimale d'observation se règle avec `ACTIVATION_SHADOW_MIN_DAYS` (14 par défaut, de 0 à 90, valeur invalide = 14 ; **0 supprime le délai** : un logement peut alors être activé dès son lancement, floors validés et rapprochement restant exigés ; à réserver aux tests/préproduction). La valeur appliquée est inscrite dans le journal à l'activation.
