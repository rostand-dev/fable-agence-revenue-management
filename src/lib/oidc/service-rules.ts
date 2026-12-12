/** Règles pures des identités (sans accès base). */
export type SignInMethods = { password: boolean; passkeys: number; identities: number };

/** Délier Google est refusé s'il est le dernier moyen de connexion : sans mot de passe ni passkey, la personne n'aurait plus aucun accès. */
export function canUnlinkIdentity(m: SignInMethods): { ok: true } | { ok: false; reason: string } {
  if (!m.password && m.passkeys === 0 && m.identities <= 1) return { ok: false, reason: "Google est votre dernier moyen de connexion : définissez d'abord un mot de passe (lien « Mot de passe oublié » de la page de connexion) ou ajoutez une passkey." };
  return { ok: true };
}

