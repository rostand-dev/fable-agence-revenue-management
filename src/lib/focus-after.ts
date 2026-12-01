const FOCUSABLE = 'a[href], button, input:not([type="hidden"]), select, textarea, summary, [tabindex]:not([tabindex="-1"])';
const WAIT_MS = 5_000;

/**
 * Focus après la disparition d'un formulaire (bouton « Confirmer », « Retirer »…). À appeler avant l'envoi, avec le formulaire :
 * relève ce qui le suit. La fonction rendue, appelée après un succès, attend qu'il disparaisse puis donne le focus à l'élément
 * suivant — à défaut au bloc qui le contenait. Rien n'est volé : seul un focus perdu est replacé.
 */
export function rememberSurroundings(node: Element): () => void {
  const after = Array.from(document.querySelectorAll<HTMLElement>(FOCUSABLE))
    .filter((el) => !node.contains(el) && node.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)
    .slice(0, 20);
  const around: HTMLElement[] = [];
  for (let p = node.parentElement; p && p !== document.body; p = p.parentElement) around.push(p);
  const path = location.pathname;
  return () => {
    const place = () => {
      if (node.isConnected) return false;
      // autre page, ou focus déjà quelque part : rien à faire
      if (location.pathname !== path || (document.activeElement && document.activeElement !== document.body)) return true;
      const next = after.find((el) => el.isConnected && !el.matches(":disabled") && el.getClientRects().length > 0);
      const target = next ?? around.find((el) => el.isConnected);
      if (!target) return true;
      if (!next && !target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
      target.focus({ preventScroll: true });
      return true;
    };
    if (place()) return;
    const observer = new MutationObserver(() => { if (place()) observer.disconnect(); });
    observer.observe(document.body, { childList: true, subtree: true });
    setTimeout(() => observer.disconnect(), WAIT_MS);
  };
}
