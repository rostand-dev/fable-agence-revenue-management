import { getUser } from "@/lib/auth";
import { streamLlm } from "@/lib/agents/llm";
import { sameOrigin } from "@/lib/api/v1";
import { CHAT_MAX_TOKENS, completeOther, finishChat, prepareChat } from "@/lib/services/chat";
import { withRequestLog } from "@/lib/observability/request-log";
import { countAttempts, recordAttempt } from "@/lib/rate-limit";
import { rateKey } from "@/lib/password-reset";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Questions au chat des agents par heure : CHAT_MAX_PER_USER_HOUR par personne (60 par défaut, de 1 à 10 000 ; valeur invalide : 60), et 5 fois plus par espace.
 * Lue à chaque requête. La CI de bout en bout la relève : tous ses tests partagent le compte de démonstration.
 */
const chatLimits = (raw: string | undefined = process.env.CHAT_MAX_PER_USER_HOUR) => {
  const n = Number(raw), perUser = raw?.trim() && Number.isInteger(n) && n >= 1 && n <= 10_000 ? n : 60;
  return { perUser, perTenant: perUser * 5 };
};

/**
 * Échange avec un agent, en flux : une ligne JSON par événement.
 *   {"t":"delta","text":"…"}  morceau de texte (modèle de langage)
 *   {"t":"done","message":{…}} réponse enregistrée, texte final (éventuellement raccourci)
 *   {"t":"error","error":"…"}  échec avant toute réponse
 * Autre fournisseur qu'Anthropic : la réponse arrive d'un seul morceau. Sans modèle, la réponse par règles arrive d'un coup, après une courte pause.
 */
export const POST = withRequestLog(async function POST(req: Request) {
  const user = await getUser();
  if (!user) return Response.json({ error: "Session expirée : reconnectez-vous." }, { status: 401 });
  if (!sameOrigin(req)) return Response.json({ error: "Requête refusée." }, { status: 403 });
  // limitation de fréquence (audit SEC-008) : chaque question coûte un appel au modèle (clé du propriétaire) et une ligne en base. Par personne et par espace, par heure.
  const limits = chatLimits(), userKey = rateKey("user", user.id), tenantKey = rateKey("tenant", user.tenantId);
  if ((await countAttempts("chat-user", userKey)) >= limits.perUser || (await countAttempts("chat-tenant", tenantKey)) >= limits.perTenant) {
    return Response.json({ error: "Trop de questions en peu de temps. Réessayez dans une heure." }, { status: 429, headers: { "Retry-After": "3600" } });
  }
  // seule une question acceptée use le quota : insister sur un refus ne prolonge pas le blocage
  await recordAttempt("chat-user", userKey); await recordAttempt("chat-tenant", tenantKey);
  let body: any;
  try { body = await req.json(); } catch { return Response.json({ error: "Requête illisible." }, { status: 400 }); }
  const question = String(body?.question ?? "").trim().slice(0, 600);
  if (question.length < 2) return Response.json({ error: "Écrivez une question." }, { status: 400 });
  const agentId = String(body?.agentId ?? ""), opportunityId = body?.opportunityId ? String(body.opportunityId) : null;

  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(ctrl) {
      const send = (o: unknown) => { try { ctrl.enqueue(enc.encode(JSON.stringify(o) + "\n")); } catch { /* navigateur parti */ } };
      try {
        const c = await prepareChat(user.tenantId, agentId, opportunityId, question, user.role);
        let r = null, err: unknown;
        if (c.llm) {
          try { r = await streamLlm(c.llm, { system: c.system, messages: c.messages, maxTokens: CHAT_MAX_TOKENS }, (text) => send({ t: "delta", text })); }
          catch (e) { err = e; }
        } else if (c.other) {
          // autre fournisseur : flux si son adaptateur le permet (OpenAI, Mistral, Agnes), sinon la réponse arrive d'un bloc
          try {
            let streamed = false;
            r = await completeOther(c, (text) => { streamed = true; send({ t: "delta", text }); });
            if (!streamed && r.text) send({ t: "delta", text: r.text });
          } catch (e) {
            // coupure en cours de flux : le texte déjà reçu est gardé (raccourci à la dernière phrase complète), les jetons estimés sont tracés
            const partial = String((e as any)?.partial ?? "");
            if (partial.trim().length > 0) r = { text: partial.trim(), inputTokens: Math.ceil(c.system.length / 4), outputTokens: Math.ceil(partial.length / 4), durationMs: 0, model: c.other.model, stopReason: "max_tokens", truncated: true };
            else err = e;
          }
        } else await new Promise((res) => setTimeout(res, 500));
        const m = await finishChat(c, r, err);
        send({ t: "done", message: { id: m.id, content: m.content, mode: m.mode, createdAt: m.createdAt.toISOString() }, fallbackError: err ? String((err as any)?.message ?? err) : undefined });
      } catch (e) {
        console.error(e);
        send({ t: "error", error: "Une erreur technique est survenue. Réessayez." });
      } finally { try { ctrl.close(); } catch { /* déjà fermé */ } }
    },
  });
  return new Response(stream, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store, no-transform", "x-accel-buffering": "no" } });
});
