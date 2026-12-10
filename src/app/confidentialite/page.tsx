import Link from "next/link";
import { Logo } from "@/components/Icon";
import { POLICY_BLOCKS } from "@/lib/privacy/policy.generated";
import { slugOf, type Block, type Inline } from "@/lib/privacy/policy-markdown";

export const metadata = { title: "Politique de confidentialité", description: "Quelles données NuitSignal traite, pourquoi, combien de temps, et comment exercer vos droits." };

function Inl({ parts }: { parts: Inline[] }) {
  return <>{parts.map((p, i) => p.t === "strong" ? <strong key={i}>{p.v}</strong> : p.t === "code" ? <code key={i}>{p.v}</code> : p.t === "link" ? <a key={i} href={p.href} {...(p.href.startsWith("http") ? { rel: "noopener noreferrer" } : {})}>{p.v}</a> : <span key={i}>{p.v}</span>)}</>;
}
const plain = (parts: Inline[]) => parts.map((p) => p.v).join("");

function Table({ b }: { b: Extract<Block, { t: "table" }> }) {
  const labels = b.head.map(plain);
  return (
    <table className="policy-table">
      <thead><tr>{b.head.map((h, i) => <th key={i} scope="col"><Inl parts={h} /></th>)}</tr></thead>
      <tbody>{b.rows.map((r, i) => <tr key={i}>{r.map((c, j) => j === 0 ? <th key={j} scope="row" data-label={labels[j]}><Inl parts={c} /></th> : <td key={j} data-label={labels[j]}><Inl parts={c} /></td>)}</tr>)}</tbody>
    </table>
  );
}

/** Politique de confidentialité publique : générée depuis docs/rgpd/politique-de-confidentialite.md (npm run docs:privacy). Sans connexion, lisible sur téléphone. */
export default function Page() {
  const title = POLICY_BLOCKS.find((b) => b.t === "h" && b.level === 1) as Extract<Block, { t: "h" }> | undefined;
  const sections = POLICY_BLOCKS.filter((b): b is Extract<Block, { t: "h" }> => b.t === "h" && b.level === 2);
  const body = POLICY_BLOCKS.filter((b) => b !== title);
  return (
    <main className="policy" data-testid="politique-confidentialite">
      <header className="policy-head">
        <Link href="/" aria-label="NuitSignal, accueil"><Logo width={150} /></Link>
        <Link className="btn" href="/connexion">Se connecter</Link>
      </header>
      <h1>{title?.text ?? "Politique de confidentialité"}</h1>
      <nav className="policy-toc" aria-label="Sommaire">
        <ul>{sections.map((s) => <li key={s.text}><a href={`#${slugOf(s.text)}`}>{s.text}</a></li>)}</ul>
      </nav>
      {body.map((b, i) => {
        if (b.t === "h") return b.level === 2 ? <h2 key={i} id={slugOf(b.text)}>{b.text}</h2> : <h3 key={i}>{b.text}</h3>;
        if (b.t === "p") return <p key={i}><Inl parts={b.inline} /></p>;
        if (b.t === "quote") return <div key={i} className="banner banner-attention" role="note"><div><p className="banner-body"><Inl parts={b.inline} /></p></div></div>;
        if (b.t === "ul") return <ul key={i}>{b.items.map((it, j) => <li key={j}><Inl parts={it} /></li>)}</ul>;
        if (b.t === "table") return <Table key={i} b={b} />;
        return null;
      })}
      <footer className="policy-foot"><Link href="/connexion">Retour à la connexion</Link></footer>
    </main>
  );
}
