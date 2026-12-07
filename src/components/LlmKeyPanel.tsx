import { ActionScope } from "./pending";
import Link from "next/link";
import { refreshModelsAction, removeLlmKeyAction, saveLlmKeyAction } from "@/app/actions/llm";
import { ActionForm, Submit } from "@/components/forms";
import { Icon } from "@/components/Icon";
import { Recap, State, Vq } from "@/components/ui";
import type { LlmStatus } from "@/lib/agents/llm-config";
import { PROVIDER_KEYS, PROVIDER_LABEL } from "@/lib/agents/owner-keys";
import { fmtDateTime } from "@/lib/dates";

const WHERE: Record<(typeof PROVIDER_KEYS)[number], { site: string; steps: [string, string] }> = {
  anthropic: { site: "console.anthropic.com", steps: ["Ouvrez <strong>API keys</strong>.", "Cliquez sur <strong>Create key</strong>, donnez-lui un nom, puis copiez-la."] },
  openai: { site: "platform.openai.com", steps: ["Ouvrez <strong>API keys</strong> dans les réglages du projet.", "Cliquez sur <strong>Create new secret key</strong>, puis copiez-la."] },
  mistral: { site: "console.mistral.ai", steps: ["Ouvrez <strong>API keys</strong>.", "Cliquez sur <strong>Create new key</strong>, puis copiez-la."] },
  oneminai: { site: "app.1min.ai", steps: ["Ouvrez <strong>Team › API Key</strong> (réservé à l'administrateur de l'équipe).", "Créez une clé, puis copiez-la. Vos crédits se consultent sur la page <strong>Members</strong>."] },
  agnes: { site: "platform.agnes-ai.com", steps: ["Ouvrez la page des <strong>clés API</strong> (API Keys).", "Créez une nouvelle clé, puis copiez-la."] },
};

/**
 * Avertissements propres à un fournisseur, affichés avant la saisie de la clé : le propriétaire choisit en connaissance de cause.
 * Agnes AI : d'après sa politique de confidentialité (relue le 03/12/2026), l'offre gratuite peut utiliser les échanges pour entraîner ses modèles,
 * et les données sont traitées à Singapour, aux États-Unis et ailleurs.
 */
const WARNING: Partial<Record<(typeof PROVIDER_KEYS)[number], { title: string; body: string }>> = {
  agnes: {
    title: "Avant d'utiliser Agnes AI",
    body: "Avec l'offre gratuite, vos échanges peuvent servir à entraîner leurs modèles (ce n'est pas le cas par défaut avec une offre payante). Les données sont traitées hors de l'Union européenne, notamment à Singapour et aux États-Unis. Les noms et coordonnées des voyageurs sont masqués avant chaque envoi.",
  },
  oneminai: {
    title: "Avant d'utiliser 1min.AI",
    body: "1min.AI relaie vos requêtes aux fournisseurs des modèles (OpenAI, Mistral, Qwen, DeepSeek…), parfois via un autre intermédiaire : vos données transitent donc par plusieurs sociétés, hors Union européenne pour certaines. Ses modèles se choisissent à la main, agent par agent : le routeur automatique ne les utilise pas, aucun prix par jeton n'étant publié. Leur coût n'entre donc pas dans le plafond mensuel : suivez vos crédits sur app.1min.ai.",
  },
};

/**
 * Carte « Modèles de langage » : une clé API par fournisseur, saisie par le propriétaire (chiffrée, jamais réaffichée).
 * Le serveur ne détient aucune clé : les données d'un propriétaire ne partent que vers les fournisseurs pour lesquels il a saisi sa propre clé.
 */
export function LlmKeyPanel({ status }: { status: LlmStatus }) {
  const count = status.providers.length;
  return (
    <article className="stratum" id="llm-keys">
      <header>
        <h3>Modèles de langage</h3><span className="metric-source">Synthèses et conversations</span>
        <span style={{ marginLeft: "auto" }}><State role={count ? "sain" : "neutre"}>{count ? `${count} clé${count > 1 ? "s" : ""}` : "Non configuré"}</State></span>
      </header>
      <div className="stratum-body">
        <p className="muted" style={{ margin: "0 0 14px" }}>
          Vos données ne sont envoyées qu'aux fournisseurs pour lesquels vous saisissez <strong>votre propre clé</strong>. Le serveur n'en détient aucune : sans clé, la revue, les calculs et les garde-fous fonctionnent à l'identique en mode déterministe.
          Le routeur choisit ensuite, parmi vos fournisseurs, le modèle le moins cher qui convient à chaque tâche : prix et qualification sont dans le <Link href="/modeles/catalogue">Catalogue</Link>, plafond de dépense et coûts dans <Link href="/modeles/budget">Budget</Link>.
        </p>
        {PROVIDER_KEYS.map((p, i) => {
          const k = status.providers.find((x) => x.provider === p), label = PROVIDER_LABEL[p];
          return (
            <ActionScope as="section" key={p} data-provider={p} style={{ marginTop: i ? 20 : 0, paddingTop: i ? 16 : 0, borderTop: i ? "1px solid var(--line, rgba(128,128,128,.25))" : undefined }} aria-label={`Clé ${label}`}>
              <h4 style={{ margin: "0 0 8px", display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>{label} <State role={k ? "sain" : "neutre"}>{k ? "Votre clé" : "Pas de clé"}</State></h4>
              {WARNING[p] && (
                <div className="banner banner-attention" role="note" id={`llm-warn-${p}`} data-warning={p} style={{ margin: "0 0 12px" }}>
                  <Icon name="alert" />
                  <div><p className="banner-title">{WARNING[p]!.title}</p><p className="banner-body">{WARNING[p]!.body}</p></div>
                </div>
              )}
              <Recap rows={[
                ["Clé", k ? k.keyHint : <Vq>aucune</Vq>, true],
                ["Modèles disponibles", k ? String(k.models.length) : <Vq>saisissez votre clé pour les lister</Vq>, true],
                ["Dernière vérification", k?.verifiedAt ? fmtDateTime(k.verifiedAt) : <Vq>jamais</Vq>, true],
              ]} />
              <ActionForm need="workspace.manage" action={saveLlmKeyAction} hidden={{ provider: p }} style={{ marginTop: 12 }}>
                <div className="field" style={{ marginBottom: 12, maxWidth: 560 }}>
                  <label htmlFor={`llm-apiKey-${p}`}>{k ? `Remplacer ma clé API ${label}` : `Ma clé API ${label}`}</label>
                  <input id={`llm-apiKey-${p}`} name="apiKey" type="password" autoComplete="off" spellCheck={false} required minLength={20} aria-describedby={WARNING[p] ? `llm-warn-${p} llm-apiKey-${p}-h` : `llm-apiKey-${p}-h`} />
                  <span className="help" id={`llm-apiKey-${p}-h`}>Vérifiée auprès de {label}, puis chiffrée. Jamais réaffichée en entier. La facturation des appels reste sur votre compte {label}{p === "oneminai" ? ", en crédits" : ""}.{p === "agnes" ? " Agnes ne publiant pas la liste de ses modèles, la vérification appelle brièvement chacun d'eux : quelques jetons, facturés sur votre compte." : ""}</span>
                </div>
                <Submit icon="plug" pendingLabel="Vérification de la clé…">{k ? "Vérifier et remplacer" : "Vérifier et enregistrer"}</Submit>
              </ActionForm>
              <details className="fold" style={{ marginTop: 10 }}>
                <summary>Où trouver ma clé API {label} ?</summary>
                <div className="fold-body">
                  <ol className="runbook">
                    <li>Connectez-vous à {WHERE[p].site}.</li>
                    {WHERE[p].steps.map((s, j) => <li key={j} dangerouslySetInnerHTML={{ __html: s }} />)}
                    <li>Collez-la dans le champ ci-dessus : elle n'est affichée qu'une fois par {label}.</li>
                  </ol>
                </div>
              </details>
              {k && (
                <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 12 }}>
                  <ActionForm need="workspace.manage" action={refreshModelsAction} hidden={{ provider: p }} className="inline"><Submit className="btn btn-ghost btn-sm" icon="undo" pendingLabel="Actualisation…">Actualiser les modèles</Submit></ActionForm>
                  <ActionForm need="workspace.manage" action={removeLlmKeyAction} hidden={{ provider: p }} className="inline"><Submit className="btn btn-danger btn-sm" icon="ban" pendingLabel="Suppression…">Supprimer ma clé</Submit></ActionForm>
                </div>
              )}
            </ActionScope>
          );
        })}
      </div>
    </article>
  );
}
