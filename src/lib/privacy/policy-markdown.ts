/**
 * Page publique « Politique de confidentialité » (US-123) générée depuis docs/rgpd/politique-de-confidentialite.md : le document est la seule source.
 * Module pur : lit le sous-ensemble de Markdown utilisé par ce document (titres, paragraphes, listes à puces, tableaux, citation, **gras**, `code`, [liens](…))
 * et en tire des blocs que la page affiche sans `dangerouslySetInnerHTML` (le texte n'est jamais interprété comme du HTML).
 * `npm run docs:privacy` régénère src/lib/privacy/policy.generated.ts ; un test échoue si le fichier est périmé.
 */
export type Inline = { t: "text"; v: string } | { t: "strong"; v: string } | { t: "code"; v: string } | { t: "link"; v: string; href: string };
export type Block =
  | { t: "h"; level: 1 | 2 | 3; text: string }
  | { t: "p"; inline: Inline[] }
  | { t: "ul"; items: Inline[][] }
  | { t: "quote"; inline: Inline[] }
  | { t: "table"; head: Inline[][]; rows: Inline[][][] };

const TOKEN = /\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)/g;
/** Seuls ces liens sont conservés tels quels ; tout autre (javascript:, data:…) devient du texte. Les liens relatifs vers un autre document du dépôt n'ont pas de sens sur la page. */
const safeHref = (h: string) => /^(https?:\/\/|mailto:|\/(?!\/))/.test(h);

export function parseInline(s: string): Inline[] {
  const out: Inline[] = [];
  let last = 0;
  for (const m of s.matchAll(TOKEN)) {
    if (m.index! > last) out.push({ t: "text", v: s.slice(last, m.index) });
    if (m[1] !== undefined) out.push({ t: "strong", v: m[1] });
    else if (m[2] !== undefined) out.push({ t: "code", v: m[2] });
    else if (safeHref(m[4])) out.push({ t: "link", v: m[3], href: m[4] });
    else out.push({ t: "text", v: m[3] });
    last = m.index! + m[0].length;
  }
  if (last < s.length) out.push({ t: "text", v: s.slice(last) });
  return out;
}

const cells = (line: string) => line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());

export function parsePolicy(md: string): Block[] {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out: Block[] = [];
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    if (h) { out.push({ t: "h", level: h[1].length as 1 | 2 | 3, text: h[2].trim() }); i++; continue; }
    if (line.startsWith(">")) {
      const buf: string[] = [];
      while (i < lines.length && lines[i].startsWith(">")) buf.push(lines[i++].replace(/^>\s?/, ""));
      out.push({ t: "quote", inline: parseInline(buf.join(" ").trim()) });
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      const items: Inline[][] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) items.push(parseInline(lines[i++].replace(/^\s*[-*]\s+/, "").trim()));
      out.push({ t: "ul", items });
      continue;
    }
    if (line.trim().startsWith("|")) {
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) rows.push(cells(lines[i++]));
      const [head, sep, ...body] = rows;
      if (head && sep && sep.every((c) => /^:?-{3,}:?$/.test(c))) out.push({ t: "table", head: head.map(parseInline), rows: body.map((r) => r.map(parseInline)) });
      continue;
    }
    const buf: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,3}\s|>|\s*[-*]\s|\s*\|)/.test(lines[i])) buf.push(lines[i++].trim());
    out.push({ t: "p", inline: parseInline(buf.join(" ")) });
  }
  return out;
}

export const slugOf = (text: string) => text.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
