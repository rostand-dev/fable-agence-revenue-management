"use server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { ensureMigrated } from "@/db";
import { createSession, hashPassword } from "@/lib/auth";
import { ACCEPT_PER_HOUR_IP, BAD_INVITATION_LINK } from "@/lib/members/policy";
import { acceptInvitation, invitationForToken } from "@/lib/members/service";
import { clientIp, isPwned, looksLikeToken, passwordProblem, rateKey } from "@/lib/password-reset";
import { allowAttempt } from "@/lib/rate-limit";

/** `accountExists` : l'adresse invitée a déjà un compte (dans n'importe quel espace) : la personne est invitée à se connecter. `invalidLink` : lien expiré, révoqué, déjà utilisé ou incorrect. */
export type InvitationState = { error?: string; field?: string; invalidLink?: boolean; accountExists?: boolean; values?: { name: string } };

/**
 * Acceptation par mot de passe (US-010, PR 4). L'adresse et le rôle sont ceux de l'invitation : le formulaire ne les porte pas et le serveur ne les lit pas.
 * Le jeton est consommé de façon atomique avec la création du compte ; la personne est connectée aussitôt (mot de passe vérifié à l'instant).
 */
export async function acceptInvitationAction(_: InvitationState, fd: FormData): Promise<InvitationState> {
  await ensureMigrated();
  const token = String(fd.get("token") ?? ""), rawName = String(fd.get("name") ?? ""), password = String(fd.get("password") ?? "");
  if (!(await allowAttempt("invite-accept-ip", rateKey("ip", clientIp(await headers())), ACCEPT_PER_HOUR_IP))) return { error: "Trop de tentatives. Réessayez dans une heure." };
  if (!looksLikeToken(token)) return { error: BAD_INVITATION_LINK, invalidLink: true };
  const invite = await invitationForToken(token);
  if (!invite) return { error: BAD_INVITATION_LINK, invalidLink: true };
  if (invite.accountExists) return { accountExists: true };
  const name = z.string().trim().min(2, "Indiquez votre nom.").max(120, "Ce nom est trop long.").safeParse(rawName);
  if (!name.success) return { error: name.error.issues[0].message, field: "name", values: { name: rawName } };
  const problem = passwordProblem(password, invite.email);
  if (problem) return { error: problem, field: "password", values: { name: name.data } };
  if (await isPwned(password)) return { error: "Ce mot de passe figure dans des fuites de données connues. Choisissez-en un autre.", field: "password", values: { name: name.data } };
  const r = await acceptInvitation(token, { name: name.data, passwordHash: await hashPassword(password) });
  if (r.kind === "account-exists") return { accountExists: true };
  if (r.kind !== "joined") return { error: BAD_INVITATION_LINK, invalidLink: true };
  await createSession(r.user.id, { passwordVerified: true });
  redirect("/");
}
