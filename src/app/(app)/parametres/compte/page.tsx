import Link from "next/link";
import { headers } from "next/headers";
import { eq } from "drizzle-orm";
import { logoutEverywhereAction } from "@/app/actions/auth";
import { renameTenantAction } from "@/app/actions/portfolio";
import { FlagsPanel } from "@/components/FlagsPanel";
import { ActionForm, Submit } from "@/components/forms";
import { LegacyAnchor } from "@/components/LegacyAnchor";
import { Page } from "@/components/Page";
import { Recap } from "@/components/ui";
import { db, schema } from "@/db";
import { requireUser } from "@/lib/auth";
import { Icon } from "@/components/Icon";
import { can, denyMessage, PERMISSIONS, PERMISSION_LABEL, ROLE_LABEL, ROLE_SUMMARY } from "@/lib/rbac";
import { rememberDaysFromEnv } from "@/lib/remember-policy";
import { loadFlags } from "@/lib/services/flags";
import { RightsNotice } from "@/components/Rights";
import { DeleteAccountForm, ExportDataForm, type MfaMode } from "@/components/PersonalData";
import { MfaPanel } from "@/components/MfaPanel";
import { isMfaFresh } from "@/lib/mfa/policy";
import { hasMfa, hasTotp, recoveryCodesLeft } from "@/lib/mfa/service";
import { PasskeyPanel, type AddMode } from "@/components/PasskeyPanel";
import { passkeysOf } from "@/lib/webauthn/service";
import { passkeysEnabledFor, requestOrigin, webauthnConfig } from "@/lib/webauthn/config";
import { GoogleIdentityPanel, type ReauthKind } from "@/components/GoogleUi";
import { googleEnabledFor, GOOGLE_MESSAGES, isIdpFresh } from "@/lib/oidc/config";
import { canUnlinkIdentity, googleIdentityOf, signInMethods } from "@/lib/oidc/service";
import { RetentionPanel } from "@/components/RetentionPanel";
import { isLlmAdmin } from "@/lib/llm-registry/admin";
import { DEMO_ACCOUNT_REFUSAL, isProtectedDemoAccount } from "@/lib/privacy/account-guard";
import { ACCOUNT_DELETION_GRACE_DAYS, TRAVELLER_RETENTION_YEARS } from "@/lib/privacy/retention";

export const metadata = { title: "Compte & sécurité" };
/** L'équipe IA a rejoint « IA & modèles › Agents » : les anciens liens y mènent. */
const MOVED: Record<string, string> = { "equipe-ia": "/modeles/agents", "modeles-agents": "/modeles/agents" };
export default async function Compte({ searchParams }: { searchParams: Promise<{ google?: string }> }) {
  const user = await requireUser();
  const [flagRows, props] = await Promise.all([loadFlags(user.tenantId), db.select({ id: schema.properties.id, name: schema.properties.name }).from(schema.properties).where(eq(schema.properties.tenantId, user.tenantId)).orderBy(schema.properties.name)]);
  const demo = isProtectedDemoAccount(user.email), totpOn = !demo && (await hasTotp(user.id)), anyFactor = !demo && (await hasMfa(user.id));
  const passkeyRows = demo ? [] : await passkeysOf(user.id), recoveryLeft = anyFactor ? await recoveryCodesLeft(user.id) : 0;
  const cfg = webauthnConfig(), passkeysAvailable = passkeysEnabledFor(requestOrigin(await headers()), cfg);
  const origin = requestOrigin(await headers()), googleCfg = googleEnabledFor(origin);
  const methods = await signInMethods(user.id), identity = demo ? null : await googleIdentityOf(user.id);
  const unlink = canUnlinkIdentity(methods);
  const { google } = await searchParams;
  const googleNotice = google && Object.hasOwn(GOOGLE_MESSAGES, google) ? GOOGLE_MESSAGES[google] : null;
  // compte sans mot de passe : le second facteur remplace le mot de passe, il est demandé à chaque fois (lib/reauth.ts, verifySecondFactorNow)
  const mfaMode: MfaMode = !anyFactor ? "off" : isMfaFresh(user.mfaVerifiedAt) && methods.password ? "fresh" : "needed";
  // confirmation d'identité des actions sensibles : mot de passe ; sans mot de passe, le second facteur ; sans second facteur, une confirmation Google récente (voir lib/reauth.ts)
  const reauth: ReauthKind = methods.password ? { mode: "password" } : anyFactor ? { mode: "second-factor" } : { mode: "google", fresh: isIdpFresh(user.idpVerifiedAt), available: !!googleCfg };
  // activer la double authentification sans mot de passe exige une preuve récente (Google ou second facteur) : jamais « rien »
  const enrollReauth: ReauthKind = methods.password ? { mode: "password" } : { mode: "google", fresh: isIdpFresh(user.idpVerifiedAt) || isMfaFresh(user.mfaVerifiedAt), available: !!googleCfg };
  const day = (d: Date) => d.toLocaleDateString("fr-FR", { timeZone: "Europe/Paris", day: "numeric", month: "long", year: "numeric" });
  const canData = can(user.role, "account.data");
  return (
    <Page title="Compte & sécurité" sub="Compte, droits, fonctions et sécurité" crumbs={[{ label: "Paramètres", href: "/parametres" }, { label: "Compte & sécurité" }]}>
      <LegacyAnchor targets={MOVED} />
      <div className="page-head"><h1>Compte &amp; sécurité</h1><p>Votre espace est isolé : vos logements, vos décisions et votre journal ne sont visibles que de vous.</p></div>
      <section className="section" style={{ marginTop: 0 }}>
        <h2>Compte</h2>
        <Recap rows={[["Nom", user.name], ["Adresse e-mail", user.email, true], ["Rôle", ROLE_LABEL[user.role]]]} />
        <RightsNotice need="workspace.manage" />
        <ActionForm need="workspace.manage" action={renameTenantAction} style={{ marginTop: 18, maxWidth: 520 }}>
          <div className="field">
            <label htmlFor="tenantName">Nom de l'espace</label>
            <input id="tenantName" name="tenantName" type="text" required minLength={2} maxLength={80} defaultValue={user.tenantName} autoComplete="off" />
            <span className="help">Le nom sous lequel votre espace apparaît. La liste des personnes ou sociétés propriétaires des biens se gère dans <Link href="/proprietaires">Propriétaires</Link>.</span>
          </div>
          <div style={{ marginTop: 12 }}><Submit icon="check" pendingLabel="Enregistrement…">Enregistrer le nom</Submit></div>
        </ActionForm>
      </section>
      <section className="section" id="droits" data-testid="droits">
        <h2>Vos droits</h2>
        <p className="section-note"><strong>{ROLE_LABEL[user.role]}.</strong> {ROLE_SUMMARY[user.role]} Le serveur les vérifie à chaque écriture, et un refus est inscrit au journal d'audit. Poser une question aux agents reste ouvert à tous les rôles.</p>
        <div className="table-wrap"><table className="econ rights-table">
          <caption className="visually-hidden">Ce que votre rôle permet</caption>
          <thead><tr><th scope="col">Action</th><th scope="col">Votre rôle</th></tr></thead>
          <tbody>{PERMISSIONS.map((p) => <tr key={p}><th scope="row">{PERMISSION_LABEL[p]}</th><td>{can(user.role, p) ? "Autorisé" : "Non autorisé"}</td></tr>)}</tbody>
        </table></div>
      </section>
      <section className="section" id="fonctions">
        <h2>Fonctions activées</h2>
        <p className="section-note">Chaque fonction est active par défaut. Vous pouvez la couper pour tout votre espace, pour un logement ou pour une intégration. Couper n'ouvre jamais rien de plus : un niveau coupé ne peut pas être rétabli par un niveau plus fin, et chaque changement est inscrit au journal.</p>
        <RightsNotice need="property.manage" />
        <FlagsPanel rows={flagRows} properties={props} />
      </section>
      <section className="section" id="securite">
        <h2>Sécurité</h2>
        <p className="section-note">Si vous avez coché « Rester connecté » sur un appareil, il reste reconnu jusqu'à {rememberDaysFromEnv()} jours. « Se déconnecter partout » ferme toutes vos sessions et fait oublier tous vos appareils, celui-ci compris.</p>
        <h3 style={{ marginTop: 20 }}>Double authentification</h3>
        <MfaPanel enabled={totpOn} recoveryLeft={recoveryLeft} demo={demo} passkeys={passkeysAvailable && passkeyRows.length > 0} protectedByPasskey={passkeyRows.length > 0} reauth={reauth} enrollReauth={enrollReauth} />
        <h3 style={{ marginTop: 28 }}>Passkeys</h3>
        <PasskeyPanel items={passkeyRows.map((p) => ({ id: p.id, name: p.name, created: day(p.createdAt), lastUsed: p.lastUsedAt ? day(p.lastUsedAt) : null, synced: p.deviceType === "multiDevice" }))} available={passkeysAvailable} rpHost={cfg.rpId} demo={demo} addMode={mfaMode satisfies AddMode} hasTotp={totpOn} reauth={reauth} />
        <h3 style={{ marginTop: 28 }}>Connexion avec Google</h3>
        <GoogleIdentityPanel identity={identity ? { email: identity.email, linked: day(identity.createdAt), lastLogin: identity.lastLoginAt ? day(identity.lastLoginAt) : null } : null} available={!!googleCfg} canUnlink={unlink.ok} unlinkReason={unlink.ok ? undefined : unlink.reason} kind={reauth} mfaMode={mfaMode} passkeys={passkeysAvailable && passkeyRows.length > 0} demo={demo} notice={googleNotice} />
        {!demo && !methods.password && <><h3 style={{ marginTop: 28 }}>Mot de passe</h3><p className="section-note" data-testid="sans-mot-de-passe">Votre compte n'a pas de mot de passe : vous vous connectez avec Google{methods.passkeys > 0 ? " ou une passkey" : ""}. Pour en définir un, utilisez <Link href="/mot-de-passe-oublie">« Mot de passe oublié »</Link> : le lien reçu par e-mail le crée (toutes vos sessions seront alors fermées).</p></>}
        <h3 style={{ marginTop: 28 }}>Appareils</h3>
        <ActionForm action={logoutEverywhereAction}><Submit className="btn btn-danger" icon="cross" pendingLabel="Déconnexion…">Se déconnecter partout</Submit></ActionForm>
      </section>
      <section className="section" id="donnees-personnelles" data-testid="donnees-personnelles">
        <h2>Données personnelles</h2>
        <p className="section-note">Vous gardez la main sur vos données. NuitSignal ne collecte volontairement aucune identité de voyageur (nom, e-mail, téléphone) : seuls les dates, nuits, canal et montants de vos réservations sont enregistrés, et toute identité qui s'y glisserait serait pseudonymisée {TRAVELLER_RETENTION_YEARS} ans après le départ du séjour. Détails : <Link href="/confidentialite">Politique de confidentialité</Link>.</p>
        {demo ? <div className="banner banner-tech" role="status"><div><p className="banner-body">{DEMO_ACCOUNT_REFUSAL}</p></div></div> : !canData ? <div className="banner banner-tech" role="note" data-testid="donnees-reservees"><Icon name="shield" /><div><p className="banner-title">Réservé au propriétaire du compte</p><p className="banner-body">{denyMessage(user.role, "account.data")} L'export et la suppression portent sur tout l'espace : adressez-vous au propriétaire du compte.</p></div></div> : (
          <>
            <h3 style={{ marginTop: 20 }}>Exporter mes données</h3>
            <p className="section-note">Une archive ZIP avec vos données au format JSON et un fichier CSV par rubrique : compte, propriétaires, logements, annonces, réservations, relevés et confirmations que vous avez saisis, actions approuvées, journal d'audit, conversations avec les agents. Le LISEZ-MOI de l'archive précise ce qu'elle ne contient pas. Vos mots de passe et clés ne sont jamais inclus. Réservé au propriétaire du compte.</p>
            <ExportDataForm mfa={mfaMode} passkeys={passkeysAvailable && passkeyRows.length > 0} reauth={reauth} />
            <h3 style={{ marginTop: 28 }}>Supprimer mon compte</h3>
            <p className="section-note">Votre compte, vos logements, vos réservations, vos décisions, vos clés et vos conversations seront supprimés <strong>définitivement {ACCOUNT_DELETION_GRACE_DAYS} jours après votre demande</strong>. Pendant ce délai, vous reconnecter (ou ouvrir le lien reçu par e-mail) annule la suppression : ne vous connectez plus si vous voulez qu'elle aille à son terme. Passé ce délai, la connexion est refusée jusqu'à la purge. Le journal d'audit est conservé sans votre nom ni votre adresse e-mail : il est en ajout seul pour garantir la traçabilité des décisions, et plus rien ne le rattache à vous.</p>
            <DeleteAccountForm graceDays={ACCOUNT_DELETION_GRACE_DAYS} mfa={mfaMode} passkeys={passkeysAvailable && passkeyRows.length > 0} reauth={reauth} />
          </>
        )}
      </section>
      {isLlmAdmin(user.email) && <RetentionPanel />}
    </Page>
  );
}
