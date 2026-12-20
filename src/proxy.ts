import { NextResponse, type NextRequest } from "next/server";
import { previewAuthDecision } from "@/lib/preview-auth";
import { blockedInReadonly, DEMO_READONLY_MESSAGE, demoReadonly } from "@/lib/demo-mode";
import { PATH_HEADER } from "@/lib/nav";
import { buildCsp, cspHeaderName, cspMode, newNonce } from "@/lib/csp";
import { CLIENT_REQUEST_ID_HEADER, clientRequestIdOf, newRequestId, REQUEST_ID_HEADER } from "@/lib/observability/request-id";

/** Proxy Next.js 16 (ancien middleware, exécuté par Node.js). Preview : mot de passe exigé si configuré. Instance de démo : refuse toute requête qui modifie (actions serveur, API). Sans DEMO_READONLY, rien n'est refusé.
 * Toute requête acceptée reçoit le chemin demandé (mode poche : les pages savent quel écran elles affichent) et le navigateur est invité à dire s'il est mobile.
 * US-120 : chaque requête reçoit un identifiant GÉNÉRÉ ICI (x-request-id), transmis aux pages, actions et routes et renvoyé dans toute réponse, refus compris. Le x-request-id envoyé par le client,
 * s'il est raisonnable, est gardé à part (x-client-request-id) : il ne remplace jamais l'identifiant du serveur, la corrélation des journaux ne peut donc pas être brouillée. */
export function proxy(req: NextRequest) {
  const requestId = newRequestId();
  const clientId = clientRequestIdOf(req.headers.get(REQUEST_ID_HEADER));
  const res = decide(req, requestId, clientId);
  res.headers.set(REQUEST_ID_HEADER, requestId);
  if (clientId) res.headers.set(CLIENT_REQUEST_ID_HEADER, clientId);
  return res;
}

function decide(req: NextRequest, requestId: string, clientId: string | undefined): NextResponse {
  // Preview protégée par mot de passe (variables PREVIEW_BASIC_AUTH_* posées uniquement sur les previews Coolify) : avant toute autre règle.
  const gate = previewAuthDecision(req.nextUrl.pathname, req.headers.get("authorization"));
  if (gate === "challenge") return new NextResponse("Authentification requise", { status: 401, headers: { "WWW-Authenticate": 'Basic realm="NuitSignal preview", charset="UTF-8"', "Cache-Control": "no-store" } });
  if (gate === "misconfigured") return new NextResponse("Protection de la preview mal configurée : accès refusé.", { status: 503, headers: { "Cache-Control": "no-store" } });
  if (demoReadonly() && blockedInReadonly(req.method, req.nextUrl.pathname)) {
    const headers = { "Cache-Control": "no-store" };
    // les clients de l'API (assistant d'équipe) affichent le champ « error » tel quel
    if (req.nextUrl.pathname.startsWith("/api/")) return NextResponse.json({ error: DEMO_READONLY_MESSAGE }, { status: 403, headers });
    // type exact « text/plain » : Next.js remet alors ce message à l'appelant d'une action serveur
    return new NextResponse(DEMO_READONLY_MESSAGE, { status: 403, headers: { ...headers, "Content-Type": "text/plain" } });
  }
  // toujours réécrit ici : une valeur envoyée par le navigateur est ignorée
  const headers = new Headers(req.headers);
  headers.set(PATH_HEADER, req.nextUrl.pathname + req.nextUrl.search);
  headers.set(REQUEST_ID_HEADER, requestId);
  // jamais la valeur brute du navigateur : seulement celle validée ci-dessus (ou rien)
  if (clientId) headers.set(CLIENT_REQUEST_ID_HEADER, clientId); else headers.delete(CLIENT_REQUEST_ID_HEADER);
  // CSP à nonce (SEC-002, src/lib/csp.ts) : le nonce passe aux pages par la requête (Next.js le lit dans l'en-tête CSP pour marquer ses scripts ; le layout lit « x-nonce »)
  // et la politique est renvoyée au navigateur. Toujours réécrits ici : une valeur envoyée par le navigateur est ignorée.
  headers.delete("x-nonce");
  headers.delete("content-security-policy");
  headers.delete("content-security-policy-report-only");
  const cspName = cspHeaderName(cspMode());
  const csp = cspName ? buildCsp(newNonce()) : null;
  if (cspName && csp) {
    headers.set(cspName, csp);
    headers.set("x-nonce", /'nonce-([^']+)'/.exec(csp)![1]);
  }
  const res = NextResponse.next({ request: { headers } });
  if (cspName && csp) res.headers.set(cspName, csp);
  res.headers.set("Accept-CH", "Sec-CH-UA-Mobile");
  return res;
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };
