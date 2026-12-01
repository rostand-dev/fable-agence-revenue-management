import { State } from "./ui";

/** Bandeau de la démo en lecture seule, en tête de contenu. En mode poche : une seule ligne, y compris à 360 px. */
export function DemoStrip({ signup, poche }: { signup: string | null; poche: boolean }) {
  return (
    <div className={`mode-strip${poche ? " pk-demo" : ""}`} style={poche ? undefined : { marginBottom: 20 }} data-testid="bandeau-demo-lecture">
      <State role="tech">{poche ? "Démo · lecture seule" : "Démo en lecture seule"}</State>
      {!poche && <span>Vous explorez des <strong>données synthétiques</strong> : rien ne peut être modifié.</span>}
      {signup && <a className="btn btn-primary btn-sm" href={signup}>Créer mon compte</a>}
    </div>
  );
}
