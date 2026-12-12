"use server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { and, eq, gt, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { db, ensureMigrated, newId, schema } from "@/db";
import { completeMfaLogin, createSession, destroySession, getPendingMfaUser, getUserForSecurity, hashPassword, verifyPassword, verifyPasswordDummy } from "@/lib/auth";
import { log } from "@/lib/observability/logger";
import { isProtectedDemoAccount } from "@/lib/privacy/account-guard";
import { allowSecondFactorAttempt, checkSecondFactor, hasMfa, TOO_MANY_MFA } from "@/lib/mfa/service";
import { forgetAllDevices, forgetThisDevice, issueRememberToken } from "@/lib/remember";
import { recordAudit } from "@/lib/audit/log";
import { userActor } from "@/lib/audit/types";
import { clientIp, UNKNOWN_IP, generateToken, hashToken, isPwned, looksLikeToken, padTo, passwordProblem, rateKey, resetLink, resetMinutesFromEnv } from "@/lib/password-reset";
import { allowAttempt, countAttempts, forgetAttempts, purgeOldAttempts, recordAttempt } from "@/lib/rate-limit";
import { emailConfigured, sendEmail } from "@/lib/email/resend";
import { SIGNUP_CONFIRM_MINUTES, signupConfirmationEnabled } from "@/lib/signup";
import { confirmSignupEmail } from "@/lib/email/templates/confirm-signup";
import { accountExistsEmail } from "@/lib/email/templates/account-exists";
import { resetPasswordEmail } from "@/lib/email/templates/reset-password";
import { passwordChangedEmail } from "@/lib/email/templates/password-changed";
import { cancelDeletionOnLogin, deletionStateAtLogin, DELETION_IN_PROGRESS_MESSAGE, frenchDay } from "@/lib/services/account-deletion";

/** `deletionPending` : date (en français) de la purge d'un compte en délai de grâce ; la personne doit confirmer que se connecter annule la suppression (US-123). */
export type AuthState = { error?: string; ok?: string; values?: Record<string, string>; deletionPending?: string };
const Sign = z.object({ name: z.string().trim().min(2, "Indiquez votre nom."), email: z.string().trim().toLowerCase().email("Adresse e-mail invalide."), password: z.string().min(10, "Le mot de passe doit compter au moins 10 caractères.") });

export async function signupAction(_: AuthState, fd: FormData): Promise<AuthState> {
  const started = Date.now();
  await ensureMigrated();
  const raw = { name: String(fd.get("name") ?? ""), email: String(fd.get("email") ?? ""), password: String(fd.get("password") ?? "") };
  const p = Sign.safeParse(raw);
  if (!p.success) return { error: p.error.issues[0].message, values: { name: raw.name, email: raw.email } };
  const problem = passwordProblem(p.data.password, p.data.email);
  if (problem) return { error: problem, values: { name: raw.name, email: raw.email } };

  if (!signupConfirmationEnabled()) {
    // Mode sans confirmation (preview) : compte créé tout de suite. Ce mode révèle les adresses déjà inscrites.
    const [exists] = await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, p.data.email));
    if (exists) return { error: "Un compte existe déjà avec cette adresse. Connectez-vous.", values: { name: raw.name, email: raw.email } };
    const tenantId = newId("tn"), userId = newId("usr");
    await db.transaction(async (tx) => {
      await tx.insert(schema.tenants).values({ id: tenantId, name: p.data.name });
      await tx.insert(schema.users).values({ id: userId, tenantId, email: p.data.email, name: p.data.name, passwordHash: await hashPassword(p.data.password) });
      await recordAudit(tx, { tenantId, actor: userActor(userId), type: "account.created", entity: "Tenant", entityId: tenantId, summary: `${p.data.name} crée son espace.`, payload: { confirmation: "none" } });
    });
    await createSession(userId, { passwordVerified: true });
    redirect("/");
  }

  if (process.env.NODE_ENV === "production" && !emailConfigured()) {
    console.error("[inscription] confirmation par e-mail activée mais RESEND_API_KEY/EMAIL_FROM absents : inscription impossible");
    return { error: "L'inscription est momentanément indisponible. Réessayez plus tard.", values: { name: raw.name, email: raw.email } };
  }
  // Réponse identique pour une adresse nouvelle ou déjà inscrite, durée minimale fixe : rien ne révèle l'existence d'un compte.
  const done: AuthState = { ok: `Un e-mail vient d'être envoyé à ${p.data.email}. Cliquez sur le lien qu'il contient (valable ${SIGNUP_CONFIRM_MINUTES / 60} heure) pour activer votre espace.`, values: { email: p.data.email } };
  const ip = clientIp(await headers());
  const byIp = await allowAttempt("signup-ip", rateKey("ip", ip), 10);
  const byMail = await allowAttempt("signup-email", rateKey("email", p.data.email), 3);
  if (byIp && byMail) {
    const [u] = await db.select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.email, p.data.email));
    if (u) {
      void sendEmail({ to: p.data.email, ...accountExistsEmail({ appUrl: appUrl(), name: u.name.split(" ")[0] }) });
    } else {
      const { token, hash } = generateToken();
      await db.transaction(async (tx) => {
        await tx.delete(schema.signupConfirmations).where(and(eq(schema.signupConfirmations.email, p.data.email), isNull(schema.signupConfirmations.usedAt)));
        await tx.insert(schema.signupConfirmations).values({ id: newId("sgc"), email: p.data.email, name: p.data.name, passwordHash: await hashPassword(p.data.password), tokenHash: hash, expiresAt: new Date(Date.now() + SIGNUP_CONFIRM_MINUTES * 60_000) });
      });
      const link = `${appUrl()}/confirmation/${token}`;
      void sendEmail({ to: p.data.email, ...confirmSignupEmail({ link, minutes: SIGNUP_CONFIRM_MINUTES, appUrl: appUrl(), name: p.data.name.split(" ")[0] }), idempotencyKey: `signup-${hash.slice(0, 32)}` });
    }
  }
  await padTo(started, 900);
  return done;
}

export type ConfirmState = { error?: string; invalidLink?: boolean };

/** Clic sur le lien de confirmation : le compte est créé ici, et seulement ici. Jeton consommé de façon atomique. */
export async function confirmSignupAction(_: ConfirmState, fd: FormData): Promise<ConfirmState> {
  await ensureMigrated();
  const token = String(fd.get("token") ?? "");
  const ip = clientIp(await headers());
  if (!(await allowAttempt("signup-confirm-ip", rateKey("ip", ip), 10))) return { error: "Trop de tentatives. Réessayez dans une heure." };
  if (!looksLikeToken(token)) return { error: BAD_SIGNUP_LINK, invalidLink: true };
  const tenantId = newId("tn"), userId = newId("usr");
  const created = await db.transaction(async (tx) => {
    const used = await tx.update(schema.signupConfirmations).set({ usedAt: new Date() })
      .where(and(eq(schema.signupConfirmations.tokenHash, hashToken(token)), isNull(schema.signupConfirmations.usedAt), gt(schema.signupConfirmations.expiresAt, sql`now()`)))
      .returning();
    if (used.length !== 1) return false;
    const c = used[0];
    const [taken] = await tx.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, c.email));
    if (taken) return false;
    await tx.insert(schema.tenants).values({ id: tenantId, name: c.name });
    await tx.insert(schema.users).values({ id: userId, tenantId, email: c.email, name: c.name, passwordHash: c.passwordHash });
    await recordAudit(tx, { tenantId, actor: userActor(userId), type: "account.created", entity: "Tenant", entityId: tenantId, summary: `${c.name} active son espace après confirmation de son adresse.`, payload: { confirmation: "email" } });
    return true;
  });
  if (!created) return { error: BAD_SIGNUP_LINK, invalidLink: true };
  await createSession(userId, { passwordVerified: true });
  redirect("/");
}
const BAD_SIGNUP_LINK = "Ce lien n'est plus valable : il a expiré, a déjà été utilisé ou est incorrect. Recommencez votre inscription.";

/**
 * Tentatives de connexion par mot de passe, par quart d'heure : 10 par couple (adresse e-mail, IP), 30 par adresse e-mail quelle que soit l'IP, 100 par IP connue.
 * Le couple protège un compte contre des essais répétés sans permettre à un tiers de le verrouiller depuis une autre adresse ; le plafond par e-mail arrête une attaque répartie ;
 * le plafond par IP freine le balayage de comptes (la valeur est haute : une agence partage souvent une IP). IP inconnue (pas d'en-tête de proxy) : pas de plafond par IP.
 */
const LOGIN_MAX_PER_PAIR = 10, LOGIN_MAX_PER_EMAIL = 30, LOGIN_MAX_PER_IP = 100, LOGIN_WINDOW_MS = 15 * 60_000;
const LOGIN_MAX_EMAIL_LENGTH = 254, LOGIN_MAX_PASSWORD_LENGTH = 1024;
export async function loginAction(_: AuthState, fd: FormData): Promise<AuthState> {
  await ensureMigrated();
  const email = String(fd.get("email") ?? "").trim().toLowerCase(), password = String(fd.get("password") ?? "");
  const BAD = { error: "Adresse ou mot de passe incorrect.", values: { email: email.slice(0, LOGIN_MAX_EMAIL_LENGTH) } };
  // entrées démesurées : refusées avant tout calcul (un corps de 1 Mo ne doit pas coûter un scrypt ni une clé de compteur)
  if (email.length > LOGIN_MAX_EMAIL_LENGTH || password.length > LOGIN_MAX_PASSWORD_LENGTH) return BAD;
  // limitation AVANT tout calcul coûteux (audit SEC-001). Seuls les ÉCHECS comptent. La tentative est enregistrée AVANT le calcul puis retirée en cas de succès :
  // une rafale de requêtes parallèles ne passe donc pas toutes le contrôle avant que la première ne soit comptée.
  const ip = clientIp(await headers()), ipKnown = ip !== UNKNOWN_IP, ipKey = rateKey("ip", ip), mailKey = rateKey("email", email), pairKey = rateKey("email-ip", `${email}|${ip}`);
  const pairId = await recordAttempt("login-pair", pairKey), mailId = await recordAttempt("login-email", mailKey), ipId = ipKnown ? await recordAttempt("login-ip", ipKey) : null;
  const held = [pairId, mailId, ...(ipId ? [ipId] : [])];
  // la tentative en cours est déjà comptée : > plafond signifie « plafond dépassé avant elle »
  const over = (await countAttempts("login-pair", pairKey, LOGIN_WINDOW_MS)) > LOGIN_MAX_PER_PAIR || (await countAttempts("login-email", mailKey, LOGIN_WINDOW_MS)) > LOGIN_MAX_PER_EMAIL
    || (ipKnown && (await countAttempts("login-ip", ipKey, LOGIN_WINDOW_MS)) > LOGIN_MAX_PER_IP);
  if (over) {
    log.warn("connexions limitées", { ipHash: ipKey.slice(0, 12) });
    return { error: "Trop de tentatives de connexion. Réessayez dans un quart d'heure.", values: { email } };
  }
  const [u] = await db.select().from(schema.users).where(eq(schema.users.email, email));
  // compte sans mot de passe (créé par Google) ou inconnu : même message, même durée de calcul, aucun indice sur l'existence du compte ni sur sa façon de se connecter (audit SEC-010)
  const passwordOk = u?.passwordHash ? await verifyPassword(password, u.passwordHash) : await verifyPasswordDummy(password);
  if (!u || !passwordOk) return { ...BAD, values: { email } };
  // succès : la réservation est retirée et les échecs précédents de ce compte sont pardonnés (le mot de passe vient d'être donné : ce n'est pas un tiers qui devine) (les fautes de frappe d'avant ne comptent plus)
  await forgetAttempts(held, [{ kind: "login-pair", keyHash: pairKey }, { kind: "login-email", keyHash: mailKey }]);
  // US-123 : suppression demandée. Échéance passée (la purge suit au prochain passage de la tâche) : connexion refusée. Délai de grâce : se connecter ANNULE la suppression,
  // donc la personne le confirme d'abord (le mot de passe est déjà vérifié : rien n'est révélé à un tiers).
  const deletion = await deletionStateAtLogin(u.id);
  if (deletion.state === "due") return { error: DELETION_IN_PROGRESS_MESSAGE, values: { email } };
  if (deletion.state === "grace" && fd.get("cancel_deletion") !== "1") return { deletionPending: frenchDay(deletion.purgeAt), values: { email } };
  // double authentification active (jamais pour le compte de démonstration) : session « en attente », le second facteur se donne sur /connexion/verification.
  // Le jeton « Rester connecté » n'est PAS posé ici : sans le second facteur, il rouvrirait une session complète. La case est reportée sur l'écran suivant.
  if (!isProtectedDemoAccount(u.email) && (await hasMfa(u.id))) {
    await createSession(u.id, { passwordVerified: true, mfaPending: true });
    redirect(`/connexion/verification${fd.get("remember") === "on" ? "?memoriser=1" : ""}`);
  }
  // la trace d'abord : pas de session ouverte sans événement de connexion
  await recordAudit(db, { tenantId: u.tenantId, actor: userActor(u.id), type: "account.login", entity: "User", entityId: u.id, summary: `${u.name} se connecte.` });
  await createSession(u.id, { passwordVerified: true });
  if (fd.get("remember") === "on") await issueRememberToken(u.id); // case « Rester connecté », décochée par défaut
  // US-123 : se reconnecter pendant le délai de grâce d'une suppression de compte l'annule (l'e-mail d'annulation part tout de suite)
  if (await cancelDeletionOnLogin(u.id).catch(() => false)) redirect("/?suppression=annulee");
  redirect("/");
}

export type MfaLoginState = { error?: string };

/**
 * Second temps de la connexion : code à 6 chiffres ou code de secours. La session « en attente » n'a aucun accès avant ; elle expire 10 minutes après le mot de passe.
 * Essais limités (compte et IP), anti-rejeu (un code ne sert qu'une fois). Le journal reçoit `account.login` ICI, une fois la personne réellement connectée.
 */
export async function verifyMfaLoginAction(_: MfaLoginState, fd: FormData): Promise<MfaLoginState> {
  await ensureMigrated();
  const pending = await getPendingMfaUser();
  if (!pending) redirect("/connexion?verification=expiree");
  if (!(await allowSecondFactorAttempt(pending.id, await headers()))) return { error: TOO_MANY_MFA };
  const r = await checkSecondFactor(pending, String(fd.get("code") ?? ""));
  if (!r.ok) return { error: "Code incorrect ou déjà utilisé. Attendez le code suivant de votre application, ou saisissez un code de secours." };
  await recordAudit(db, { tenantId: pending.tenantId, actor: userActor(pending.id), type: "account.login", entity: "User", entityId: pending.id, summary: `${pending.name} se connecte (double authentification${r.method === "recovery" ? ", code de secours" : ""}).`, payload: { methode: r.method } });
  if (!(await completeMfaLogin(pending.sessionId))) redirect("/connexion?verification=expiree");
  if (fd.get("remember") === "on") await issueRememberToken(pending.id);
  // même règle qu'au mot de passe : se reconnecter pendant le délai de grâce d'une suppression de compte l'annule (la personne l'a confirmé à l'écran précédent)
  if (await cancelDeletionOnLogin(pending.id).catch(() => false)) redirect("/?suppression=annulee");
  redirect("/");
}

export async function logoutAction(): Promise<void> {
  await destroySession();
  await forgetThisDevice();
  redirect("/connexion");
}

/** « Se déconnecter partout » : ferme toutes les sessions et oublie tous les appareils de cet utilisateur. */
export async function logoutEverywhereAction(): Promise<null> {
  const u = await getUserForSecurity();
  if (u) {
    await recordAudit(db, { tenantId: u.tenantId, actor: userActor(u.id), type: "account.logout_everywhere", entity: "User", entityId: u.id, summary: `${u.name} se déconnecte de tous ses appareils.` });
    await db.delete(schema.sessions).where(eq(schema.sessions.userId, u.id));
    await forgetAllDevices(u.id);
  }
  await destroySession();
  await forgetThisDevice();
  redirect("/connexion");
}

const appUrl = () => (process.env.APP_URL || "http://localhost:3000").replace(/\/+$/, "");
const NEUTRAL = "Si un compte existe pour cette adresse, un e-mail vient d'être envoyé. Le lien est valable " ;

/**
 * Demande de lien. La réponse est identique que le compte existe ou non, et dure au moins 900 ms :
 * rien ne permet de deviner quelles adresses ont un compte. L'envoi d'e-mail ne bloque pas la réponse.
 */
export async function requestPasswordResetAction(_: AuthState, fd: FormData): Promise<AuthState> {
  const started = Date.now();
  await ensureMigrated();
  const raw = String(fd.get("email") ?? "");
  const p = z.string().trim().toLowerCase().max(254).email("Adresse e-mail invalide.").safeParse(raw);
  if (!p.success) return { error: p.error.issues[0].message, values: { email: raw.slice(0, 254) } };
  const email = p.data, minutes = resetMinutesFromEnv();
  const done: AuthState = { ok: NEUTRAL + minutes + " minutes.", values: { email } };

  const ip = clientIp(await headers());
  // les deux compteurs sont toujours incrémentés : un acharnement ne se débloque pas de lui-même
  const byIp = await allowAttempt("reset-request-ip", rateKey("ip", ip), 10);
  const byMail = await allowAttempt("reset-request-email", rateKey("email", email), 3);
  if (byIp && byMail) {
    const [u] = await db.select({ id: schema.users.id, name: schema.users.name }).from(schema.users).where(eq(schema.users.email, email));
    if (u) {
      const { token, hash } = generateToken();
      // un seul lien actif par utilisateur : une nouvelle demande invalide les précédentes
      await db.transaction(async (tx) => {
        await tx.delete(schema.passwordResets).where(and(eq(schema.passwordResets.userId, u.id), isNull(schema.passwordResets.usedAt)));
        await tx.insert(schema.passwordResets).values({ id: newId("pwr"), userId: u.id, tokenHash: hash, expiresAt: new Date(Date.now() + minutes * 60_000) });
      });
      const mail = resetPasswordEmail({ link: resetLink(token), minutes, appUrl: appUrl(), name: u.name.split(" ")[0] });
      void sendEmail({ to: email, ...mail, idempotencyKey: `pwreset-${hash.slice(0, 32)}` });
    }
  }
  if (Math.random() < 0.05) void purgeOldAttempts().catch(() => {});
  await padTo(started, 900);
  return done;
}

const BAD_LINK = "Ce lien n'est plus valable : il a expiré, a déjà été utilisé ou est incorrect. Demandez-en un nouveau.";

export type ResetState = { error?: string; invalidLink?: boolean };

/** Choix du nouveau mot de passe. Le jeton est consommé de façon atomique ; toutes les sessions sont fermées. */
export async function resetPasswordAction(_: ResetState, fd: FormData): Promise<ResetState> {
  await ensureMigrated();
  const token = String(fd.get("token") ?? ""), password = String(fd.get("password") ?? ""), confirm = String(fd.get("confirm") ?? "");
  const ip = clientIp(await headers());
  if (!(await allowAttempt("reset-submit-ip", rateKey("ip", ip), 10))) return { error: "Trop de tentatives. Réessayez dans une heure." };
  if (!looksLikeToken(token)) return { error: BAD_LINK, invalidLink: true };
  const hash = hashToken(token);

  // le lien est contrôlé avant le mot de passe, sans le consommer : une saisie refusée n'oblige pas à redemander un lien
  const [live] = await db.select({ userId: schema.passwordResets.userId }).from(schema.passwordResets)
    .where(and(eq(schema.passwordResets.tokenHash, hash), isNull(schema.passwordResets.usedAt), gt(schema.passwordResets.expiresAt, new Date())));
  if (!live) return { error: BAD_LINK, invalidLink: true };
  const [user] = await db.select().from(schema.users).where(eq(schema.users.id, live.userId));
  if (!user) return { error: BAD_LINK, invalidLink: true };

  const problem = passwordProblem(password, user.email);
  if (problem) return { error: problem };
  if (password !== confirm) return { error: "Les deux mots de passe ne sont pas identiques." };
  if (user.passwordHash && await verifyPassword(password, user.passwordHash)) return { error: "Choisissez un mot de passe différent de l'ancien." };
  if (await isPwned(password)) return { error: "Ce mot de passe figure dans des fuites de données connues. Choisissez-en un autre." };

  const newHash = await hashPassword(password);
  const ok = await db.transaction(async (tx) => {
    // consommation atomique : une seule requête peut réussir, même si deux arrivent en même temps
    const used = await tx.update(schema.passwordResets).set({ usedAt: new Date() })
      .where(and(eq(schema.passwordResets.tokenHash, hash), isNull(schema.passwordResets.usedAt), gt(schema.passwordResets.expiresAt, sql`now()`)))
      .returning({ userId: schema.passwordResets.userId });
    if (used.length !== 1) return false;
    await tx.update(schema.users).set({ passwordHash: newHash }).where(eq(schema.users.id, used[0].userId));
    // toutes les sessions sont fermées : l'événement l'indique, sans jamais contenir le mot de passe ni le jeton
    await recordAudit(tx, { tenantId: user.tenantId, actor: userActor(user.id), type: "account.password_changed", entity: "User", entityId: user.id, summary: `${user.name} change son mot de passe (lien reçu par e-mail) ; toutes les sessions sont fermées.`, payload: { via: "reset_link" } });
    await tx.delete(schema.sessions).where(eq(schema.sessions.userId, used[0].userId));
    await tx.delete(schema.rememberTokens).where(eq(schema.rememberTokens.userId, used[0].userId));
    await tx.delete(schema.passwordResets).where(and(eq(schema.passwordResets.userId, used[0].userId), ne(schema.passwordResets.tokenHash, hash)));
    return true;
  });
  if (!ok) return { error: BAD_LINK, invalidLink: true };

  const when = new Date().toLocaleString("fr-FR", { timeZone: "Europe/Paris", dateStyle: "long", timeStyle: "short" });
  void sendEmail({ to: user.email, ...passwordChangedEmail({ appUrl: appUrl(), when, name: user.name.split(" ")[0] }) });
  redirect("/connexion?reinit=1");
}
