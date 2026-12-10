/** Faux serveur LLM du banc de charge (US-124) : le même que celui des tests E2E (src/lib/agents/fake-llm-server.ts), sur le port du banc. Aucun appel externe. */
import { e2eFakeReply } from "../../src/lib/agents/fake-llm-responder";
import { startFakeLlmServer } from "../../src/lib/agents/fake-llm-server";
import { PORTS } from "./config";

startFakeLlmServer((req) => e2eFakeReply(req), PORTS.llm).then((s) => console.log(`Faux serveur LLM sur ${s.url}`));
