/**
 * Authentificateur logiciel pour les tests (aucun navigateur) : crée des justificatifs ES256 et signe des assertions comme le ferait un appareil.
 * Attestation « none », drapeaux UP + UV. Ne sert qu'aux tests : jamais importé par le code de l'application.
 */
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";

const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest();

// CBOR minimal : entiers, octets, texte, tableaux associatifs (suffit pour la clé COSE et l'objet d'attestation)
function head(major: number, n: number): Buffer {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 256) return Buffer.from([(major << 5) | 24, n]);
  return Buffer.from([(major << 5) | 25, n >> 8, n & 255]);
}
type Cbor = number | Buffer | string | Map<Cbor, Cbor>;
function cbor(v: Cbor): Buffer {
  if (typeof v === "number") return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  if (typeof v === "string") { const b = Buffer.from(v, "utf8"); return Buffer.concat([head(3, b.length), b]); }
  return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
}

export type FakeOpts = { rpId: string; origin: string };
export class FakeAuthenticator {
  readonly credentialId = randomBytes(32);
  counter = 0;
  /** Faux : pas de vérification de l'utilisateur (l'appareil n'a pas demandé le code ni la biométrie). */
  userVerified = true;
  private key: { priv: KeyObject; x: Buffer; y: Buffer };
  userHandle: Buffer | null = null;
  constructor(private o: FakeOpts) {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = publicKey.export({ format: "jwk" });
    this.key = { priv: privateKey, x: Buffer.from(jwk.x!, "base64url"), y: Buffer.from(jwk.y!, "base64url") };
  }
  get id() { return this.credentialId.toString("base64url"); }
  private flags(extra = 0) { return 0x01 | (this.userVerified ? 0x04 : 0) | extra; }

  /** Réponse à `navigator.credentials.create` (format JSON de @simplewebauthn/browser). */
  create(options: { challenge: string; user: { id: string } }, over: Partial<FakeOpts> = {}) {
    const { rpId, origin } = { ...this.o, ...over };
    this.userHandle = Buffer.from(options.user.id, "base64url");
    const cose = cbor(new Map<Cbor, Cbor>([[1, 2], [3, -7], [-1, 1], [-2, this.key.x], [-3, this.key.y]]));
    const counter = Buffer.alloc(4); counter.writeUInt32BE(this.counter);
    const idLen = Buffer.alloc(2); idLen.writeUInt16BE(this.credentialId.length);
    const authData = Buffer.concat([sha256(rpId), Buffer.from([this.flags(0x40)]), counter, Buffer.alloc(16), idLen, this.credentialId, cose]);
    const attestationObject = cbor(new Map<Cbor, Cbor>([["fmt", "none"], ["attStmt", new Map()], ["authData", authData]]));
    const clientDataJSON = Buffer.from(JSON.stringify({ type: "webauthn.create", challenge: options.challenge, origin, crossOrigin: false }));
    return {
      id: this.id, rawId: this.id, type: "public-key" as const, clientExtensionResults: {}, authenticatorAttachment: "platform" as const,
      response: { clientDataJSON: clientDataJSON.toString("base64url"), attestationObject: attestationObject.toString("base64url"), transports: ["internal" as const] },
    };
  }

  /** Réponse à `navigator.credentials.get`. `counter` : valeur imposée (rejeu) ; sinon le compteur avance de 1. */
  get(options: { challenge: string }, over: Partial<FakeOpts> & { counter?: number } = {}) {
    const { rpId, origin } = { ...this.o, ...over };
    this.counter = over.counter ?? this.counter + 1;
    const counter = Buffer.alloc(4); counter.writeUInt32BE(this.counter);
    const authData = Buffer.concat([sha256(rpId), Buffer.from([this.flags()]), counter]);
    const clientDataJSON = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge: options.challenge, origin, crossOrigin: false }));
    const signature = sign("sha256", Buffer.concat([authData, sha256(clientDataJSON)]), this.key.priv);
    return {
      id: this.id, rawId: this.id, type: "public-key" as const, clientExtensionResults: {}, authenticatorAttachment: "platform" as const,
      response: { clientDataJSON: clientDataJSON.toString("base64url"), authenticatorData: authData.toString("base64url"), signature: signature.toString("base64url"), ...(this.userHandle ? { userHandle: this.userHandle.toString("base64url") } : {}) },
    };
  }
}
