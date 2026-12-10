/**
 * Identifiants de requête (US-120). Le `requestId` des journaux est TOUJOURS généré par le serveur (src/proxy.ts) : un client ne peut donc ni le choisir ni en usurper un existant
 * pour brouiller la corrélation des lignes. Un `x-request-id` envoyé par le client (ou Traefik, un test) est conservé à part, s'il est raisonnable, sous `clientRequestId`
 * (en-tête transmis x-client-request-id, champ de journal `clientRequestId`, réponse x-client-request-id) pour retrouver une requête depuis le côté appelant.
 * Module pur et portable (aucun import Node) : le proxy et les tests l'utilisent.
 */
export const REQUEST_ID_HEADER = "x-request-id";
/** Identifiant fourni par l'appelant, validé par le proxy ; toute valeur reçue sous ce nom de l'extérieur est écrasée ou supprimée. */
export const CLIENT_REQUEST_ID_HEADER = "x-client-request-id";

/** Caractères sûrs seulement, 8 à 128 : une valeur plus longue ou avec des espaces, retours à la ligne ou guillemets pourrait fausser les journaux. */
const VALID = /^[A-Za-z0-9._:-]{8,128}$/;
/** Forme des identifiants générés ici : seule celle-ci est reprise comme `requestId` (jamais une valeur libre). */
const SERVER = /^req_[a-f0-9]{20}$/;

export const isValidRequestId = (v: string | null | undefined): v is string => !!v && VALID.test(v);
export const isServerRequestId = (v: string | null | undefined): v is string => !!v && SERVER.test(v);
export const newRequestId = (): string => `req_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
/** L'identifiant de l'appelant s'il est raisonnable, sinon undefined (jamais utilisé comme requestId). */
export const clientRequestIdOf = (incoming: string | null | undefined): string | undefined => (isValidRequestId(incoming) ? incoming : undefined);
/** Le requestId transmis par le proxy s'il a la forme d'un identifiant serveur, sinon un nouveau. */
export const serverRequestId = (forwarded: string | null | undefined): string => (isServerRequestId(forwarded) ? forwarded : newRequestId());
