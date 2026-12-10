/**
 * Identifiant de requête (US-120) : accepté tel quel dans l'en-tête `x-request-id` s'il est raisonnable (ce qu'envoie Traefik, un client ou un test),
 * sinon généré. Il est posé par le proxy (src/proxy.ts) sur la requête transmise aux pages, actions et routes, puis renvoyé dans la réponse.
 * Module pur et portable (aucun import Node) : le proxy et les tests l'utilisent.
 */
export const REQUEST_ID_HEADER = "x-request-id";

/** Caractères sûrs seulement, 8 à 128 : une valeur plus longue ou avec des espaces, retours à la ligne ou guillemets pourrait fausser les journaux. */
const VALID = /^[A-Za-z0-9._:-]{8,128}$/;

export const isValidRequestId = (v: string | null | undefined): v is string => !!v && VALID.test(v);
export const newRequestId = (): string => `req_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
/** L'identifiant reçu s'il est valide, sinon un nouveau. */
export const resolveRequestId = (incoming: string | null | undefined): string => (isValidRequestId(incoming) ? incoming : newRequestId());
