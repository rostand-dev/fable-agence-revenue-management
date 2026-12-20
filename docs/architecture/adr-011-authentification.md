# ADR-011 : authentification, membres et double authentification (US-010)

Statut : acceptée. Contexte : un espace, plusieurs comptes, un rôle chacun. Détail d'usage : [guide technique](../guide-technique.md), sections « Connexion sécurisée » et « Membres de l'espace ».

## Décisions

1. **Identité = adresse e-mail unique sur toute la plateforme.** Une personne n'appartient qu'à un espace. Aucune liaison automatique entre un compte existant et Google ou une invitation : Google ne sert que si son adresse **vérifiée** est celle du compte (ou de l'invitation).
2. **Mots de passe, passkeys, TOTP, Google (OIDC)** cohabitent ; l'action sensible redemande le mot de passe (ou un second facteur, ou Google récent pour un compte sans mot de passe). Les secrets ne sont jamais conservés en clair (hash scrypt, TOTP chiffré, hash des jetons).
3. **Invitations.** Jeton de 32 octets, **seul son SHA-256 est stocké**, durée `INVITATION_VALID_DAYS` (7 par défaut), usage unique : la consommation est une mise à jour conditionnelle dans la même transaction que la création du compte. Une invitation n'est valable que tant que son auteur est encore membre et peut accorder le rôle.
4. **Pas de fuite d'existence de compte.** L'invitation est toujours créée et envoyée ; si l'adresse a déjà un compte, seule la personne qui détient le lien lit « connectez-vous ». L'auteur n'apprend rien. L'audit n'écrit pas l'adresse invitée avant l'acceptation (identifiant d'invitation seulement).
5. **Droits.** `members.manage` (propriétaire, administrateur). Seul un propriétaire invite ou promeut vers propriétaire/administrateur, et un administrateur ne touche pas à un propriétaire. Le **dernier propriétaire** ne peut être ni retiré ni rétrogradé (verrou `FOR UPDATE` sur les propriétaires de l'espace). Export et suppression de l'espace restent au propriétaire (`account.data`).
6. **Retrait d'un membre.** Sessions et appareils reconnus supprimés, **compte supprimé** (cascade : identités, passkeys, second facteur), invitations qu'il avait envoyées révoquées, e-mail d'alerte. Le journal d'audit, en ajout seul, **conserve ses actions** (identifiant opaque ; le nom reste dans les anciens résumés : limite assumée, à valider avec la conservation). Un membre ne peut pas se retirer lui-même.
7. **Suppression de l'espace** (RGPD) : elle efface désormais l'espace entier et **tous** les comptes de ses membres, et pseudonymise leurs noms et adresses dans le journal d'audit.
8. **Second facteur obligatoire par rôle** : `MFA_REQUIRED_ROLES` (liste de rôles, « none » par défaut ; jamais vide). Un utilisateur concerné sans second facteur (TOTP ou passkey) est redirigé vers `/securite-obligatoire` et ne peut rien faire d'autre (garde dans `requireUser`, `getUser` renvoie `null` pour les API). Seules les pages de sécurité, la déconnexion et les ressources statiques restent accessibles. Le compte de démonstration est exempté.

## Conséquences

- Les tests d'interface qui exercent cette politique tournent sur une troisième instance de l'application (`E2E_MFA_PORT`, `MFA_REQUIRED_ROLES=REVENUE_MANAGER,AUDITOR`), les autres suites utilisant tous les rôles.
- Un membre déjà titulaire d'un compte ailleurs ne peut pas être invité : c'est la contrepartie de l'unicité de l'adresse (un espace par personne).
