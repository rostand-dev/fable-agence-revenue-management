# Sous-traitants, destinataires et régions de données

> **Statut : projet technique.** Ce tableau dit ce que le code fait (quelles adresses sont appelées, quelles données partent). Les **régions d'hébergement, clauses contractuelles et DPA** ne sont pas dans le dépôt : ce qui n'est pas vérifié est marqué **« à confirmer »**. Rien ci-dessous n'est une garantie contractuelle tant que le DPA correspondant n'est pas signé.

| Sous-traitant | Rôle | Données qui lui parviennent | Adresse appelée (code) | Région | DPA / transferts hors UE |
|---|---|---|---|---|---|
| **Hébergeur du serveur (VPS, géré avec Coolify)** | Héberge l'application et la base PostgreSQL, les sauvegardes | Toutes les données de l'inventaire | — | **À confirmer** (hébergeur, pays, centre de données) | **À confirmer** : DPA, chiffrement au repos, sauvegardes (volume `nuitsignal-db-19`, à sauvegarder dans Coolify) |
| **Resend** | Envoi des e-mails transactionnels | Adresse e-mail, prénom, contenu du message (lien d'inscription, de réinitialisation, d'annulation de suppression, d'invitation à rejoindre un espace, alertes) | `https://api.resend.com/emails` (`src/lib/email/resend.ts`) | **À confirmer** (Resend propose plusieurs régions ; celle du compte n'est pas dans le dépôt) | **À confirmer** : DPA et mécanisme de transfert. *Réglage à vérifier : suivi des clics désactivé (voir [le guide technique](../guide-technique.md), « Mot de passe oublié »).* |
| **Google (connexion OpenID Connect)** | Authentification facultative « Continuer avec Google » (US-010), seulement si l'exploitant l'active (`OIDC_GOOGLE_ENABLED`) | Chez Google : l'identifiant du client, l'URI de redirection et les étendues `openid email profile` ; la personne s'authentifie chez Google. Chez nous : identifiant Google (`sub`) et e-mail du fournisseur (`user_identities`) | `https://accounts.google.com` (`OIDC_GOOGLE_ISSUER`) | **À confirmer** (Google est responsable de traitement de son propre service d'identité) | **À confirmer** |
| **SuperHote** | Source des réservations (webhooks et lecture, lecture seule) | Jeton API de l'utilisateur ; reçoit des requêtes. Envoie des réservations (liste blanche) | `https://connect.superhote.com/api/v2/public` (`SUPERHOTE_API_BASE`) | **À confirmer** | **À confirmer** : SuperHote est la source des données, l'utilisateur a son propre contrat avec lui |
| **PriceLabs** | Moteur de prix (lecture ; écriture désactivée par défaut) | Clé API de l'utilisateur, identifiants d'annonce, prix demandés ; reçoit des prix de l'utilisateur sur écriture | `https://api.pricelabs.co/v1` (`PRICELABS_API_BASE`) | **À confirmer** | **À confirmer** : idem, contrat propre à l'utilisateur |
| **Anthropic** | Modèle de langage (choix de l'utilisateur, sa propre clé) | Prompts minimisés et masqués (aucune identité de voyageur), messages du chat | `https://api.anthropic.com` (`ANTHROPIC_API_BASE`) | **À confirmer** (offre standard : États-Unis ; une région dédiée n'est pas configurée dans le code) | **À confirmer** : DPA du fournisseur, politique de non-entraînement de l'offre souscrite |
| **OpenAI** | Modèle de langage (choix de l'utilisateur) | Idem | `https://api.openai.com` (`OPENAI_API_BASE`) | **À confirmer** (le code n'impose aucune région) | **À confirmer** |
| **Mistral AI** | Modèle de langage (choix de l'utilisateur) | Idem | `https://api.mistral.ai` (`MISTRAL_API_BASE`) | **À confirmer** (éditeur français ; région de traitement à vérifier) | **À confirmer** |
| **Agnes AI (Sapiens AI)** | Modèle de langage (choix de l'utilisateur) | Idem | `https://apihub.agnes-ai.com` (`AGNES_API_BASE`) | **À confirmer.** La politique de confidentialité d'Agnes AI, relue le 03/12/2026 par l'équipe projet (source citée dans le commentaire de `src/components/LlmKeyPanel.tsx` ; lien exact et copie datée à joindre lors de la validation), évoque un traitement à Singapour, aux États-Unis et ailleurs, donc **vraisemblablement hors Union européenne** ; rien n'a été vérifié contractuellement. **Avertissement déjà affiché** à la saisie de la clé (`src/components/LlmKeyPanel.tsx`) : l'offre gratuite peut servir à entraîner les modèles | **À confirmer** : DPA, clauses contractuelles types, offre payante. *Reformuler l'avertissement : les noms ne sont pas masqués (voir inventaire).* |
| **1min.AI** | Agrégateur de modèles de langage (choix manuel de l'utilisateur) | Idem | `https://api.1min.ai/openai` (`ONEMINAI_API_BASE`) | **À confirmer** (agrégateur : le fournisseur final du modèle peut varier) | **À confirmer** |

## Ce que le produit garantit déjà (indépendamment des contrats)

- **Le serveur ne détient aucune clé de modèle** : les données ne partent que chez un fournisseur dont l'utilisateur a saisi la clé.
- **Aucune identité de voyageur n'est envoyée** : elle n'est pas stockée (voir l'[inventaire](inventaire-donnees.md)), et tout texte est masqué (e-mails, téléphones, IBAN, cartes, secrets) avant l'envoi.
- Les clés API sont chiffrées (AES-256-GCM, `APP_SECRET`) et ne sont jamais réaffichées ni exportées.

## Région de données

Le code n'impose aucune région. **Décision à prendre avant commercialisation** : héberger application et base dans l'Union européenne, et le dire (la [politique de confidentialité](politique-de-confidentialite.md) l'annonce comme « à confirmer » tant que ce n'est pas fait). Les modèles de langage hors UE (Agnes AI, éventuellement les autres) relèvent du choix de l'utilisateur, informé par l'avertissement affiché à la saisie de la clé.

## À obtenir avant commercialisation (liste de contrôle)

- [ ] DPA signé : hébergeur, Resend.
- [ ] Région d'hébergement confirmée (pays, centre de données) et sauvegardes chiffrées.
- [ ] Région du compte Resend confirmée ; suivi des clics désactivé.
- [ ] Conditions « sans entraînement » confirmées pour Anthropic, OpenAI, Mistral (offres de l'utilisateur) ; avertissement équivalent à celui d'Agnes AI si une offre ne le garantit pas.
- [ ] Clauses contractuelles types ou décision d'adéquation pour chaque transfert hors UE.
- [ ] Modèle de DPA à proposer aux clients (l'éditeur sous-traitant de ses utilisateurs, voir le [registre](registre-des-traitements.md)).
