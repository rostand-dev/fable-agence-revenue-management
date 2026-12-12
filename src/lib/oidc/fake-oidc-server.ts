/**
 * Faux fournisseur OpenID Connect pour les tests (jamais utilisé en production) : sert de « Google » local.
 * Découverte (/.well-known/openid-configuration), clés publiques (/jwks), autorisation (/authorize : petit formulaire où le test choisit la personne qui se connecte),
 * échange du code (/token : secret du client et PKCE S256 contrôlés, code à usage unique), id_token signé RS256.
 * Aucun compte réel, aucune donnée réelle. Branché par OIDC_GOOGLE_ISSUER=http://127.0.0.1:4020 (config.ts n'accepte http que vers la machine locale).
 */
import { createHash, createSign, generateKeyPairSync, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

export type FakeOidcOptions = { port?: number; clientId?: string; clientSecret?: string; /** Découverte sans `jwks_uri` (le client doit refuser). */ omitJwksUri?: boolean };
type Grant = { clientId: string; redirectUri: string; challenge: string; nonce: string | null; email: string; name: string; sub: string; emailVerified: boolean; authTime: number; usedAt: number | null };
export type FakeOidcServer = { url: string; close: () => Promise<void>; /** Dernière requête d'autorisation reçue (paramètres), pour les assertions. */ lastAuthorize: () => Record<string, string> | null; /** Les id_token suivants n'ont plus de `auth_time` (Google ne l'envoie pas toujours). */ omitAuthTime: (omit: boolean) => void; /** Nombre de lectures des clés publiques (/jwks). */ jwksHits: () => number };

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const defaultSub = (email: string) => "fake-" + createHash("sha1").update(email.toLowerCase()).digest("hex").slice(0, 16);

async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}
function send(res: ServerResponse, status: number, body: string, type = "application/json", extra: Record<string, string> = {}) {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", ...extra }).end(body);
}

export async function startFakeOidcServer(opts: FakeOidcOptions = {}): Promise<FakeOidcServer> {
  const clientId = opts.clientId ?? "fake-client-id", clientSecret = opts.clientSecret ?? "fake-client-secret";
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const kid = "fake-" + randomBytes(4).toString("hex");
  const jwk = { ...publicKey.export({ format: "jwk" }), kid, use: "sig", alg: "RS256" };
  const grants = new Map<string, Grant>();
  let last: Record<string, string> | null = null;
  let origin = "";
  let omitAuthTime = false, jwksHits = 0;

  const sign = (claims: Record<string, unknown>) => {
    const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid })), body = b64url(JSON.stringify(claims));
    const sig = createSign("RSA-SHA256").update(`${head}.${body}`).sign(privateKey);
    return `${head}.${body}.${b64url(sig)}`;
  };

  const form = (q: URLSearchParams) => {
    const hidden = ["client_id", "redirect_uri", "state", "nonce", "code_challenge", "code_challenge_method", "response_type", "scope", "prompt", "max_age"].map((k) => `<input type="hidden" name="${k}" value="${esc(q.get(k) ?? "")}">`).join("");
    const hint = q.get("login_hint") ?? "";
    return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Faux fournisseur OIDC</title>
<style>body{font-family:system-ui,sans-serif;margin:0;padding:16px;background:#f6f7f9;color:#111}main{max-width:420px;margin:0 auto;background:#fff;border:1px solid #d0d5dd;border-radius:12px;padding:20px}label{display:block;margin:12px 0 4px;font-weight:600}input[type=text],input[type=email]{width:100%;box-sizing:border-box;padding:10px;border:1px solid #98a2b3;border-radius:8px;font-size:16px}button{margin-top:16px;padding:12px 16px;font-size:16px;border-radius:8px;border:1px solid #1d4ed8;background:#1d4ed8;color:#fff;cursor:pointer}button.secondary{background:#fff;color:#1d4ed8}.row{display:flex;gap:8px;flex-wrap:wrap}</style></head><body><main>
<h1>Faux fournisseur OIDC</h1><p>Environnement de test : choisissez la personne qui se connecte.${q.get("prompt") === "login" ? "" : ""}</p>
<form method="post" action="/authorize">${hidden}
<label for="email">Adresse e-mail Google</label><input id="email" name="email" type="email" value="${esc(hint)}" required autocomplete="off">
<label for="name">Nom</label><input id="name" name="name" type="text" value="Personne Google" autocomplete="off">
<label for="sub">Identifiant (sub, facultatif)</label><input id="sub" name="sub" type="text" placeholder="calculé depuis l'adresse" autocomplete="off">
<label><input type="checkbox" name="email_verified" value="1" checked> Adresse e-mail vérifiée</label>
<div class="row"><button type="submit" name="decision" value="allow">Autoriser</button><button type="submit" name="decision" value="deny" class="secondary" formnovalidate>Refuser</button></div></form></main></body></html>`;
  };

  const server: Server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", origin || "http://127.0.0.1");
      if (url.pathname === "/__health") return send(res, 200, '{"ok":true}');
      if (url.pathname === "/.well-known/openid-configuration") {
        return send(res, 200, JSON.stringify({
          issuer: origin, authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`, ...(opts.omitJwksUri ? {} : { jwks_uri: `${origin}/jwks` }),
          response_types_supported: ["code"], subject_types_supported: ["public"], id_token_signing_alg_values_supported: ["RS256"],
          scopes_supported: ["openid", "email", "profile"], token_endpoint_auth_methods_supported: ["client_secret_post", "client_secret_basic"],
          code_challenge_methods_supported: ["S256"], claims_supported: ["sub", "email", "email_verified", "name", "auth_time"],
        }));
      }
      if (url.pathname === "/jwks") { jwksHits++; return send(res, 200, JSON.stringify({ keys: [jwk] })); }
      if (url.pathname === "/authorize" && req.method === "GET") {
        const q = url.searchParams;
        last = Object.fromEntries(q.entries());
        // Google ne documente pas prompt=login : le faux fournisseur le refuse pour que les tests détectent son emploi
        if (q.get("prompt") === "login") return send(res, 400, "invalid_request : prompt=login n'est pas pris en charge", "text/plain");
        if (q.get("client_id") !== clientId || q.get("response_type") !== "code" || q.get("code_challenge_method") !== "S256" || !q.get("code_challenge") || !q.get("redirect_uri") || !q.get("state")) return send(res, 400, "requête d'autorisation invalide", "text/plain");
        return send(res, 200, form(q), "text/html; charset=utf-8");
      }
      if (url.pathname === "/authorize" && req.method === "POST") {
        const f = await readForm(req);
        const redirect = new URL(f.get("redirect_uri") ?? "");
        redirect.searchParams.set("state", f.get("state") ?? "");
        redirect.searchParams.set("iss", origin);
        if (f.get("decision") !== "allow") { redirect.searchParams.set("error", "access_denied"); return send(res, 302, "", "text/plain", { Location: redirect.toString() }); }
        const code = randomBytes(16).toString("hex"), email = (f.get("email") ?? "").trim().toLowerCase();
        grants.set(code, { clientId, redirectUri: f.get("redirect_uri") ?? "", challenge: f.get("code_challenge") ?? "", nonce: f.get("nonce") || null, email, name: f.get("name") ?? "", sub: (f.get("sub") ?? "").trim() || defaultSub(email), emailVerified: f.get("email_verified") === "1", authTime: Math.floor(Date.now() / 1000), usedAt: null });
        redirect.searchParams.set("code", code);
        return send(res, 302, "", "text/plain", { Location: redirect.toString() });
      }
      if (url.pathname === "/token" && req.method === "POST") {
        const f = await readForm(req);
        let id = f.get("client_id"), secret = f.get("client_secret");
        const basic = /^Basic (.+)$/.exec(req.headers.authorization ?? "");
        if (basic) { const [i, s] = Buffer.from(basic[1], "base64").toString().split(":"); id = decodeURIComponent(i); secret = decodeURIComponent(s ?? ""); }
        const err = (error: string) => send(res, 400, JSON.stringify({ error }));
        if (id !== clientId || secret !== clientSecret) return send(res, 401, JSON.stringify({ error: "invalid_client" }));
        const g = grants.get(f.get("code") ?? "");
        if (f.get("grant_type") !== "authorization_code" || !g) return err("invalid_grant");
        if (g.usedAt) return err("invalid_grant"); // un code ne sert qu'une fois
        g.usedAt = Date.now();
        if (g.redirectUri !== f.get("redirect_uri")) return err("invalid_grant");
        if (createHash("sha256").update(f.get("code_verifier") ?? "").digest("base64url") !== g.challenge) return err("invalid_grant");
        const now = Math.floor(Date.now() / 1000);
        const idToken = sign({ iss: origin, aud: g.clientId, sub: g.sub, iat: now, exp: now + 3600, ...(omitAuthTime ? {} : { auth_time: g.authTime }), ...(g.nonce ? { nonce: g.nonce } : {}), email: g.email, email_verified: g.emailVerified, name: g.name });
        return send(res, 200, JSON.stringify({ access_token: randomBytes(16).toString("hex"), token_type: "Bearer", expires_in: 3600, scope: "openid email profile", id_token: idToken }));
      }
      send(res, 404, "introuvable", "text/plain");
    } catch (e) { send(res, 500, e instanceof Error ? e.message : "erreur", "text/plain"); }
  });
  await new Promise<void>((ok, ko) => { server.once("error", ko); server.listen(opts.port ?? 0, "127.0.0.1", () => ok()); });
  const addr = server.address();
  origin = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : opts.port}`;
  return { url: origin, lastAuthorize: () => last, omitAuthTime: (o) => { omitAuthTime = o; }, jwksHits: () => jwksHits, close: () => new Promise<void>((ok) => { server.close(() => ok()); server.closeAllConnections?.(); }) };
}
