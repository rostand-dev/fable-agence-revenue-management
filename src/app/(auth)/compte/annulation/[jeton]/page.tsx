import { ensureMigrated } from "@/db";
import { deletionTokenValid, frenchDay } from "@/lib/services/account-deletion";
import { AuthFrame } from "../../../AuthFrame";
import { CancelDeletionForm, InvalidCancelLink } from "./CancelDeletionForm";

export const metadata = { title: "Annuler la suppression du compte", robots: { index: false, follow: false }, referrer: "no-referrer" as const };
export const dynamic = "force-dynamic";
/** Lien de l'e-mail de suppression : la page ne fait que lire (les aperçus et antivirus d'e-mail ouvrent les liens) ; l'annulation se fait au clic sur le bouton. */
export default async function Page({ params }: { params: Promise<{ jeton: string }> }) {
  const { jeton } = await params;
  await ensureMigrated();
  const valid = await deletionTokenValid(jeton);
  return <AuthFrame>{valid ? <CancelDeletionForm token={jeton} purgeOn={frenchDay(valid.purgeAt)} /> : <InvalidCancelLink />}</AuthFrame>;
}
