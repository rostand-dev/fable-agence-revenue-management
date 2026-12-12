# Plan — US-010 : connexion sécurisée (MFA, passkeys, Google, membres)

Statut : plan du 12/12/2026, base `main` @ 9f571cc. Découle de `etude-us010-oidc-mfa.md` (option C, auth maison renforcée). Google est le seul fournisseur OIDC (décision de Rosy, 12/12) : pas de Microsoft, pas d'Apple.

## Décisions retenues (défauts sûrs, modifiables par Rosy)
| Question de l'étude | Retenu |
|---|---|
| 2. MFA | Facultative pour tous par défaut ; obligatoire par rôle via `MFA_REQUIRED_ROLES` (PR 4). Défaut `none`. |
| 3. OIDC | Google uniquement. |
| 4. « Rester connecté » | Un appareil reconnu dispense du second facteur à la reconnexion (30 j) ; les actions sensibles (clés API, export/suppression, gestion de la MFA, des membres) le redemandent toujours. |
| 5. Périmètre | Invitations de membres incluses (PR 4). |
| 6. Domaine | `WEBAUTHN_RP_ID` fixé au domaine parent `nuitsignal.rosyops.io` (couvre `connect.` et `staging.`). Passkeys et Google inactifs sur les previews (`nuit-signal.rosyops.io`) ; TOTP y fonctionne. |

## Principe commun
- Session en deux temps : `sessions.mfa_pending` (mot de passe ou Google vérifié, second facteur attendu) ; une session en attente ne donne accès à rien (`getUser` renvoie null, seule la route du second facteur la lit). `sessions.mfa_verified_at` pour la réauth.
- Migrations idempotentes (`IF NOT EXISTS`, gardes `DO $$`), vérifiées par `npm run db:idempotent`.
- Chaque variable d'environnement décrite dans `.env.example`, `docker-compose.yml`, README et au plus près du code ; défaut non vide (Coolify).
- Pages et e-mails responsives ; vérification navigateur bureau, 390 px, 360 px ; captures dans `docs/captures/us-010/`.
- Compte de démo et instance de démo en lecture seule : sans MFA.
- Audit : `mfa.enabled`, `mfa.disabled`, `mfa.recovery_used`, `mfa.recovery_regenerated`, `passkey.added/removed`, `identity.linked/unlinked`, `member.invited/joined/role_changed/removed`.

## PR 1 — MFA par application (TOTP) + codes de secours
Tables `user_mfa_factors`, `mfa_recovery_codes` ; secret chiffré par `lib/secret.ts`, codes hachés, anti-rejeu (dernier pas accepté), limitation de débit. Page *Paramètres › Compte › Sécurité* (QR code, confirmation par un code, 10 codes de secours affichés une fois, désactivation après réauth). Écran de code à la connexion (`autocomplete="one-time-code"`, clavier numérique). Réauth des actions sensibles demande le second facteur. E-mail d'alerte activation/désactivation. Variable `MFA_ISSUER_NAME`. Tests : unitaires TOTP/anti-rejeu/codes, base (machine d'état), E2E Playwright (TOTP calculé dans le test).

## PR 2 — Passkeys
Table `webauthn_credentials` ; `@simplewebauthn/server` + `/browser` ; passkey comme second facteur, puis connexion sans mot de passe ; variables `WEBAUTHN_RP_ID`, `WEBAUTHN_ORIGINS`, `WEBAUTHN_RP_NAME`. E2E avec l'authentificateur virtuel de Chromium.

## PR 3 — Connexion Google (OIDC)
Table `user_identities` ; `users.password_hash` facultatif ; `openid-client` v6, code + PKCE, `state`/`nonce`/vérificateur en cookie chiffré ; routes `start`/`callback` ; liaison **uniquement depuis un compte connecté** (jamais sur l'e-mail seul) ; inscription par Google (e-mail vérifié exigé) ; MFA appliquée après Google si activée ; boutons « Continuer avec Google » (connexion, inscription) ; déliaison refusée si c'est le seul moyen de connexion. Variables `OIDC_GOOGLE_ENABLED`, `OIDC_GOOGLE_CLIENT_ID`, `OIDC_GOOGLE_CLIENT_SECRET`. E2E avec un faux fournisseur OIDC local (modèle `fake-pricelabs-server`). **Identifiants client Google à créer par Rosy** (URI de redirection : prod et staging seulement) : demandés avant la validation réelle.

## PR 4 — Membres de l'espace
Table `tenant_invitations` ; invitation par e-mail avec rôle, lien à usage unique et expirant, acceptation (création de compte ou Google), changement de rôle, retrait, dernier propriétaire non retirable, adresse déjà inscrite ailleurs refusée sans la révéler ; droit `members.manage` (OWNER, TENANT_ADMIN) ; `MFA_REQUIRED_ROLES` appliqué (obligation d'activer la MFA à la prochaine connexion). Mise à jour du catalogue de droits, README (écarts au blueprint), ADR-011.

## Déroulé
Pour chaque PR : plan court → implémentation par un agent Sonnet (effort medium) → relecture par un agent spécialisé → corrections → PR → CI verte (≈ 6 min) → merge. Séquentiel (les PR touchent toutes la connexion et les migrations). Fin : mise à jour du suivi du backlog (US-010 faite).
