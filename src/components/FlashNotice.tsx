"use client";
import { useEffect } from "react";
import { toast } from "@/lib/toasts";

/** Message de retour posé dans l'adresse par un redirect (ex. `?suppression=annulee` après une reconnexion) : annoncé une fois, puis retiré de l'adresse. */
const NOTICES: Record<string, Record<string, string>> = {
  suppression: { annulee: "La suppression de votre compte est annulée : votre compte est conservé tel quel." },
};
export function FlashNotice() {
  useEffect(() => {
    const url = new URL(window.location.href);
    let changed = false;
    for (const [key, values] of Object.entries(NOTICES)) {
      const v = url.searchParams.get(key);
      if (v && values[v]) { toast({ text: values[v] }); url.searchParams.delete(key); changed = true; }
    }
    if (changed) window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  }, []);
  return null;
}
