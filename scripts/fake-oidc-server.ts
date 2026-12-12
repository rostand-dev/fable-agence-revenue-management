// Lance le faux fournisseur OpenID Connect (« Google » local) pour les tests de bout en bout. Usage : npx tsx scripts/fake-oidc-server.ts
// Port : FAKE_OIDC_PORT (défaut 4020). Identifiants du client : FAKE_OIDC_CLIENT_ID / FAKE_OIDC_CLIENT_SECRET (défauts « fake-client-id » / « fake-client-secret »).
// L'application s'y branche avec OIDC_GOOGLE_ISSUER=http://127.0.0.1:4020, OIDC_GOOGLE_ENABLED=true et les mêmes identifiants (OIDC_GOOGLE_CLIENT_ID / OIDC_GOOGLE_CLIENT_SECRET).
import { startFakeOidcServer } from "../src/lib/oidc/fake-oidc-server";

const port = Number(process.env.FAKE_OIDC_PORT || 4020);
startFakeOidcServer({ port, clientId: process.env.FAKE_OIDC_CLIENT_ID || undefined, clientSecret: process.env.FAKE_OIDC_CLIENT_SECRET || undefined })
  .then((s) => console.log(`Faux fournisseur OIDC sur ${s.url}`)).catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
