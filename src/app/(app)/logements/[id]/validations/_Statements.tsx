import { ActionScope } from "@/components/pending";
import { confirmRefundAction, confirmStatementAmountsAction, confirmTaxAction, importStatementAction, removeConfirmationAction, removeRefundAction, removeStatementAction } from "@/app/actions/validations";
import { ActionForm, Submit } from "@/components/forms";
import { StatementFile } from "@/components/StatementFile";
import { State } from "@/components/ui";
import { euro, pct, signedEuro } from "@/lib/format";
import type { StatementsView } from "@/lib/services/statements";
import type { Absent, Blocker, ComparedRow, Offer as StatementOffer, RefundState } from "@/lib/statements/compare";
import type { ConfirmationEffect, ConfirmationKind } from "@/lib/statements/confirmations";
import { STATEMENT_CHANNEL_LABEL } from "@/lib/statements/labels";
import type { Excluded, ExclusionReason } from "@/lib/statements/match";
import type { StatementChannel } from "@/lib/statements/types";

const REASON: Record<ExclusionReason, string> = {
  ANNULEE: "Annulées sur le relevé et dans NuitSignal", ANNULEE_ABSENTE: "Annulées sans versement, absentes de NuitSignal", SEJOUR_NON_TERMINE: "Séjour non terminé le jour de l'import",
  HORS_PERIODE: "Hors de la période retenue", AVANT_HISTORIQUE: "Antérieures aux réservations connues de NuitSignal",
  MONTANTS_REPRIS: "Montants repris du relevé : non vérifiables contre lui",
};
const day = (iso: string | null) => (iso ? new Date(iso + "T12:00:00Z").toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "date illisible");
const stay = (a: string | null, b: string | null) => `du ${day(a)} au ${day(b)}`;
const stamp = (iso: string) => new Date(iso).toLocaleDateString("fr-FR", { dateStyle: "long", timeZone: "Europe/Paris" });
const s = (n: number) => (n > 1 ? "s" : "");
const channelName = (c: string) => (c === "DIRECT" ? "Direct" : STATEMENT_CHANNEL_LABEL[c as StatementChannel] ?? c);
const listStyle: React.CSSProperties = { listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 8 };
const wrap: React.CSSProperties = { overflowWrap: "anywhere" };

const pctOf = (p: number | null) => (p === null ? "" : ` (${(Math.ceil(p * 100 - 1e-9) / 100).toFixed(2).replace(".", ",")} %)`);

/** Retenue d'un relevé à confirmer comme remboursement. */
function RefundOffer({ row, refund, propertyId, canEdit }: { row: ComparedRow; refund: Extract<RefundState, { kind: "TO_CONFIRM" }>; propertyId: string; canEdit: boolean }) {
  const { amountCents, withheldCents, appliedCents, remainingCents, mismatch } = refund;
  const label = appliedCents > 0 ? `Porter le remboursement à ${euro(amountCents, true)}` : `Confirmer le remboursement de ${euro(amountCents, true)}`;
  return (
    <div style={{ marginTop: 10 }} data-testid="refund-offer" data-mismatch={mismatch}>
      <p style={{ margin: "0 0 8px" }}>
        {appliedCents > 0
          ? <>Le relevé retient <strong>{euro(withheldCents, true)}</strong> au total, dont <strong>{euro(appliedCents, true)}</strong> déjà déduits. S'il s'agit d'un remboursement au voyageur, confirmez le nouveau total.</>
          : <>Le relevé retient <strong>{euro(withheldCents, true)}</strong> sur cette réservation. S'il s'agit d'un remboursement au voyageur, confirmez-le : <strong>{euro(amountCents, true)}</strong> seront déduits du revenu.</>}
      </p>
      {mismatch && <p style={{ margin: "0 0 8px", color: "var(--amber-ink)" }} data-testid="refund-mismatch">Attention : l'écart avec le relevé ({euro(remainingCents, true)}) est inférieur à la retenue. La source des réservations en a peut-être déjà retiré une partie, ou une autre cause explique l'écart (commission, frais). Vérifiez la réservation avant de confirmer.</p>}
      {!mismatch && remainingCents > amountCents && <p className="section-note" style={{ margin: "0 0 8px" }}>L'écart ({euro(remainingCents, true)}) dépasse ce montant : un écart restera après confirmation.</p>}
      {canEdit && (
        <ActionForm need="property.manage" action={confirmRefundAction} hidden={{ propertyId, channel: row.channel, reference: row.reference, amountCents }}>
          {mismatch && (
            <label className="option" style={{ cursor: "pointer", gridTemplateColumns: "auto minmax(0,1fr)", alignItems: "start", columnGap: 12, minHeight: 44, marginBottom: 10 }}>
              <input type="checkbox" name="checked" value="oui" required style={{ marginTop: 3, width: 18, height: 18 }} />
              <span>J'ai vérifié : l'écart vient bien de ce remboursement.</span>
            </label>
          )}
          <Submit icon="check" pendingLabel="Enregistrement…">{label}</Submit>
        </ActionForm>
      )}
    </div>
  );
}

const check = { cursor: "pointer", gridTemplateColumns: "auto minmax(0,1fr)", alignItems: "start", columnGap: 12, minHeight: 44, marginBottom: 10 } as const;
function Checked({ children, name = "checked" }: { children: React.ReactNode; name?: string }) {
  return <label className="option" style={check}><input type="checkbox" name={name} value="oui" required style={{ marginTop: 3, width: 18, height: 18 }} /><span>{children}</span></label>;
}

/** D'où vient une réservation, avec le numéro qui permet de la retrouver. */
const origin = (b: Blocker) => (b.source === "SUPERHOTE" ? `SuperHote n° ${b.externalId}` : b.source === "STATEMENT" ? `Ajoutée d'après un relevé (réf. ${b.reference ?? "inconnue"})` : `Réservation n° ${b.externalId}`);
const STATUS: Record<string, string> = { CONFIRMED: "confirmée", CANCELLED: "annulée", BLOCKED: "blocage à 0 €", DUPLICATE: "doublon écarté" };

/** Pourquoi un séjour absent de NuitSignal ne peut pas être ajouté. */
function Blocked({ offer }: { offer: Extract<StatementOffer, { kind: "BLOCKED" }> }) {
  const shown = offer.blockers.slice(0, 5), more = offer.blockers.length - shown.length;
  return (
    <div style={{ marginTop: 10 }} data-testid="add-blocked">
      <p style={{ margin: "0 0 4px" }}><strong>Ajout impossible</strong> : {offer.blockers.length > 1 ? "des réservations parlent" : "une réservation parle"} déjà de ce séjour ou occupe{offer.blockers.length > 1 ? "nt" : ""} ses nuits. L'ajouter le compterait deux fois.</p>
      <ul style={{ margin: "0 0 8px", paddingLeft: 18, fontSize: 13.5, ...wrap }}>
        {shown.map((b) => <li key={b.externalId}>{origin(b)}, {channelName(b.channel)}, {stay(b.checkIn, b.checkOut)}, {euro(b.amountCents, true)} ({STATUS[b.status] ?? b.status})</li>)}
        {more > 0 && <li>et {more} autre{s(more)}</li>}
      </ul>
      <p className="section-note" style={{ margin: 0 }}>
        {offer.reason === "CONFIRMATION" ? "Une confirmation lie déjà ce séjour, ou la fiche listée, à une autre déclaration. Retirez-la d'abord (« Confirmations d'après les relevés », plus bas)."
          : offer.reason === "SEVERAL_LINES" ? "Le relevé a plusieurs séjours à ces dates : on ne sait pas auquel la fiche « Direct » correspond, elle ne peut donc pas être remplacée."
          : <>Corrigez ou annulez à la source ce qui est listé{offer.blockers.some((b) => b.source === "STATEMENT") ? " (pour une réservation ajoutée d'après un relevé, retirez sa confirmation)" : ""} : l'ajout sera proposé dès que plus rien ne couvrira ce séjour.</>}
      </p>
    </div>
  );
}

function TaxOffer({ row, offer, propertyId, canEdit }: { row: ComparedRow; offer: Extract<StatementOffer, { kind: "TAX" }>; propertyId: string; canEdit: boolean }) {
  return (
    <div style={{ marginTop: 10 }} data-testid="tax-offer">
      <p style={{ margin: "0 0 8px" }}>Le relevé annonce <strong>{euro(offer.amountCents, true)}</strong>, la source des réservations <strong>{euro(offer.sourceTotalCents, true)}</strong>, sans taxe de séjour ni d'un côté ni de l'autre. La différence de <strong>{euro(offer.taxCents, true)}</strong>, soit {pct(offer.taxCents / offer.sourceTotalCents, 1)} du montant de la source, est peut-être la taxe de séjour. La confirmer la retire du relevé pour la comparaison ; le revenu ne change pas.</p>
      <p className="section-note" style={{ margin: "0 0 8px" }}>Une taxe de séjour ne pèse d'ordinaire qu'une petite part du séjour : une différence importante signale plutôt un montant manquant dans la source.</p>
      {offer.matchedBy === "DATES" && <p style={{ margin: "0 0 8px", color: "var(--amber-ink)" }}>Réservation retrouvée par ses seules dates : vérifiez qu'il s'agit bien de ce séjour.</p>}
      {canEdit && (
        <ActionForm need="property.manage" action={confirmTaxAction} hidden={{ propertyId, channel: row.channel, reference: row.reference, taxCents: offer.taxCents }}>
          <Checked>J'ai vérifié sur la fiche {channelName(row.channel)} que ces {euro(offer.taxCents, true)} sont la taxe de séjour.</Checked>
          <Submit icon="check" pendingLabel="Enregistrement…">Confirmer la taxe de {euro(offer.taxCents, true)}</Submit>
        </ActionForm>
      )}
    </div>
  );
}

function AmountsOffer({ row, offer, propertyId, canEdit }: { row: ComparedRow; offer: Extract<StatementOffer, { kind: "AMOUNTS" | "ADD" }>; propertyId: string; canEdit: boolean }) {
  const add = offer.kind === "ADD";
  const replaces = offer.kind === "ADD" ? offer.replaces : null;
  const replacedCents = replaces ? replaces.grossRoomCents + (replaces.cleaningCents ?? 0) : 0;
  const field = `tax-${row.reference}`;
  return (
    <div style={{ marginTop: 10 }} data-testid={add ? "add-offer" : "amounts-offer"}>
      {replaces && <p style={{ margin: "0 0 8px", color: "var(--amber-ink)", ...wrap }} data-testid="replace-warning">Une fiche « Direct » occupe exactement ces dates : <strong>SuperHote n° {replaces.externalId}</strong>, <strong>{euro(replacedCents, true)}</strong>. S'il s'agit de ce même séjour, ajoutez-le à sa place : la fiche sort alors des calculs, sans être modifiée dans SuperHote. Elle compte de nouveau si vous retirez la confirmation, ou si elle change dans SuperHote. Sinon, ne confirmez rien.</p>}
      <p style={{ margin: "0 0 8px" }}>{offer.kind === "ADD" ? (replaces ? "La source des réservations ne transmet pas ce séjour sous cette plateforme." : "La source des réservations ne transmet pas ce séjour.") : offer.blocked ? "La source des réservations donne ce séjour à 0 € : il est compté comme un blocage." : "La source des réservations ne donne aucun montant d'hébergement pour ce séjour."} Le relevé annonce <strong>{euro(offer.amountCents, true)}</strong>, une commission de <strong>{euro(offer.commissionCents, true)}</strong>{offer.paymentFeeCents !== null && <> et <strong>{euro(offer.paymentFeeCents, true)}</strong> de frais de paiement</>}.</p>
      <p className="section-note" style={{ margin: "0 0 8px" }}>{add ? "L'ajouter" : "Reprendre ces montants"} : le montant moins la taxe de séjour devient l'hébergement (ménage compris, le relevé ne le détaille pas), les nuits comptent comme vendues. La réservation sort alors de la comparaison.{add && " Elle s'efface dès que la source transmet ce séjour ou occupe ses nuits par une autre réservation. Sa date de réservation, inconnue, n'entre dans aucun délai de réservation."}</p>
      {offer.kind === "AMOUNTS" && offer.matchedBy === "DATES" && <p style={{ margin: "0 0 8px", color: "var(--amber-ink)" }}>Réservation retrouvée par ses seules dates : vérifiez qu'il s'agit bien de ce séjour, et non d'un blocage de votre part.</p>}
      {canEdit && (
        <ActionForm need="property.manage" action={confirmStatementAmountsAction} hidden={{ propertyId, channel: row.channel, reference: row.reference, amountCents: offer.amountCents, ...(replaces ? { replacedId: replaces.externalId, replacedCents } : {}) }}>
          <div className="field" style={{ marginBottom: 10 }}>
            <label htmlFor={field}>Taxe de séjour comprise dans ce montant (en euros)</label>
            <input id={field} name="tax" type="text" inputMode="decimal" autoComplete="off" required readOnly={offer.withheldTaxCents !== null} defaultValue={offer.withheldTaxCents === null ? "" : (offer.withheldTaxCents / 100).toFixed(2).replace(".", ",")} aria-describedby={field + "-h"} style={{ maxWidth: 200 }} />
            <p id={field + "-h"} className="section-note" style={{ margin: "4px 0 0" }}>{offer.withheldTaxCents === null ? "Lisez-la sur la fiche de la réservation chez la plateforme ; saisissez 0 s'il n'y en a pas." : "Détaillée par le relevé."}</p>
          </div>
          <Checked>J'ai vérifié sur la fiche {channelName(row.channel)} que ce séjour a eu lieu et le montant de sa taxe de séjour.</Checked>
          {replaces && <Checked name="sameStay">La fiche SuperHote n° {replaces.externalId} et cette ligne sont un seul et même séjour : ne plus compter la fiche.</Checked>}
          <Submit icon="check" pendingLabel="Enregistrement…">{replaces ? "Remplacer la fiche et ajouter" : add ? "Ajouter la réservation" : "Reprendre les montants du relevé"}</Submit>
        </ActionForm>
      )}
    </div>
  );
}

const EFFECT: Record<ConfirmationEffect, Record<ConfirmationKind, string>> = {
  APPLIED: { TAX: "Retirée du montant du relevé pour la comparaison ; le revenu est inchangé.", AMOUNTS: "Montants repris du relevé : comptés dans le revenu, hors comparaison.", ADDED: "Comptée dans le revenu, hors comparaison ; elle s'efface dès que la source transmet ce séjour ou occupe ses nuits." },
  SOURCE_CHANGED: { TAX: "Sans effet : la source des réservations a changé depuis, ses chiffres font foi.", AMOUNTS: "Sans effet : la source des réservations a changé depuis, ses chiffres font foi.", ADDED: "Sans effet : la source des réservations a changé depuis, ses chiffres font foi." },
  OVERLAP: { TAX: "Sans effet.", AMOUNTS: "Sans effet : une autre réservation occupe ces nuits, ou la source annonce ce séjour annulé.", ADDED: "Sans effet : la source des réservations parle désormais de ce séjour, ou ses nuits sont occupées par une autre réservation." },
  NO_RESERVATION: { TAX: "Sans effet : réservation absente de NuitSignal.", AMOUNTS: "Sans effet : réservation absente de NuitSignal.", ADDED: "Sans effet : réservation absente de NuitSignal." },
};

function Confirmations({ list, propertyId, canEdit }: { list: StatementsView["confirmations"]; propertyId: string; canEdit: boolean }) {
  return (
    <div data-testid="confirmations" style={{ marginTop: 16 }}>
      <h3 style={{ margin: "0 0 8px" }}>Confirmations d'après les relevés</h3>
      <p className="section-note" style={{ marginTop: 0 }}>Elles restent d'une relecture des réservations à l'autre, et tombent si leur relevé est retiré ou si un nouvel import montre leur ligne changée (dates, montants, annulation).</p>
      <ul role="list" style={listStyle}>
        {list.map((c) => (
          <ActionScope as="li" key={c.id} className="card" style={{ padding: 14 }} data-testid="confirmation" data-kind={c.kind} data-effect={c.effect}>
            <p style={{ margin: 0, ...wrap }}>
              {c.kind === "TAX" ? <>Taxe de séjour de <strong>{euro(c.taxCents, true)}</strong></> : <>{c.kind === "ADDED" ? "Réservation ajoutée d'après le relevé" : "Montants repris du relevé"} (<strong>{euro(c.lineAmountCents - c.taxCents, true)}</strong> d'hébergement, <strong>{euro(c.taxCents, true)}</strong> de taxe de séjour)</>}
              {" "}sur {channelName(c.channel)} {c.reference}. Confirmation de {c.confirmedByName} le {stamp(c.createdAt)}.
            </p>
            <p className="section-note" style={{ margin: "4px 0 0" }}>{EFFECT[c.effect][c.kind]}{c.lineAbsent ? " Sa ligne ne figure pas dans le relevé importé actuellement." : ""}</p>
            {c.replaced && <p className="section-note" style={{ margin: "4px 0 0", ...wrap }} data-testid="confirmation-replaced">Fiche SuperHote n° {c.replaced.externalId} ({euro(c.replaced.amountCents, true)}, « Direct ») déclarée être ce même séjour : {!c.replaced.aside ? "elle a changé à la source ou n'y est plus, ses chiffres font foi." : c.effect === "APPLIED" ? "elle est hors des calculs. Retirer la confirmation la fait compter de nouveau." : "elle reste hors des calculs. Retirer la confirmation ne la fait compter de nouveau que si aucune autre réservation n'occupe ses nuits."}</p>}
            {canEdit && (
              <ActionForm need="property.manage" action={removeConfirmationAction} hidden={{ propertyId, confirmationId: c.id }} style={{ marginTop: 8 }}>
                <Submit className="btn btn-ghost btn-sm" pendingLabel="Retrait…">Retirer cette confirmation</Submit>
              </ActionForm>
            )}
          </ActionScope>
        ))}
      </ul>
    </div>
  );
}

function Line({ row, propertyId, canEdit }: { row: ComparedRow; propertyId: string; canEdit: boolean }) {
  const g = row.gap;
  return (
    <ActionScope as="li" className="card" style={{ padding: 14, minWidth: 0 }} data-testid="statement-line" data-status={g.status} data-reference={row.reference}>
      <p style={{ margin: 0, display: "flex", flexWrap: "wrap", gap: "4px 10px", alignItems: "center" }}>
        <State role={g.status === "OK" ? "sain" : g.status === "GAP" ? "violation" : "attention"}>{g.status === "OK" ? "conforme" : g.status === "GAP" ? "en écart" : "non comparable"}</State>
        <strong style={wrap}>{channelName(row.channel)} {row.reference}</strong>
        <span className="muted">{stay(row.checkIn, row.checkOut)}</span>
      </p>
      <p style={{ margin: "8px 0 0", display: "flex", flexWrap: "wrap", gap: "2px 16px" }}>
        <span>NuitSignal <strong>{euro(g.appPayoutCents, true)}</strong></span>
        <span>Relevé <strong>{g.sourcePayoutCents === null ? "non comparé" : euro(g.sourcePayoutCents, true)}</strong></span>
        {g.signedGapCents !== null && <span>Écart <strong>{signedEuro(g.signedGapCents, true)}</strong>{pctOf(g.gapPct)}</span>}
      </p>
      {row.notes.length > 0 && <ul style={{ margin: "8px 0 0", paddingLeft: 18, fontSize: 13.5, color: "var(--quiet)", ...wrap }}>{row.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
      {row.refund?.kind === "IN_SOURCE" && <p style={{ margin: "8px 0 0", fontSize: 13.5 }}>Retenue du relevé déjà prise en compte par la source des réservations : rien à confirmer.</p>}
      {row.refund?.kind === "CONFIRMED" && <p style={{ margin: "8px 0 0", fontSize: 13.5 }} data-testid="refund-applied">{row.refund.appliedCents > 0 ? `Remboursement confirmé : ${euro(row.refund.appliedCents, true)} déduits.` : "Remboursement confirmé : désormais retiré par la source des réservations, rien de plus n'est déduit."}{row.refund.appliedCents > 0 && g.status === "GAP" && (g.signedGapCents ?? 0) < 0 ? " NuitSignal est sous le relevé : si la source a pris ce remboursement en compte autrement, retirez-le ci-dessous." : ""}</p>}
      {row.refund?.kind === "TO_CONFIRM" && <RefundOffer row={row} refund={row.refund} propertyId={propertyId} canEdit={canEdit} />}
      {row.offer?.kind === "TAX" && <TaxOffer row={row} offer={row.offer} propertyId={propertyId} canEdit={canEdit} />}
      {(row.offer?.kind === "AMOUNTS" || row.offer?.kind === "ADD") && <AmountsOffer row={row} offer={row.offer} propertyId={propertyId} canEdit={canEdit} />}
      {row.offer?.kind === "BLOCKED" && <Blocked offer={row.offer} />}
    </ActionScope>
  );
}

function Fold({ title, children, testId, open }: { title: string; children: React.ReactNode; testId: string; open?: boolean }) {
  return <details className="fold" data-testid={testId} open={open} style={{ marginTop: 12 }}><summary>{title}</summary><div className="fold-body">{children}</div></details>;
}

function AbsentList({ absent }: { absent: Absent[] }) {
  return (
    <>
      <p style={{ margin: "0 0 4px" }}>Confirmées dans NuitSignal sur la période d'un relevé, mais qu'aucune de ses lignes ne désigne. Pour information : elles ne comptent pas dans le rapprochement.</p>
      <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13.5, color: "var(--quiet)" }}>
        {absent.map((a) => <li key={a.id} style={wrap}>{channelName(a.channel)} {a.reference ?? "sans référence"}, {stay(a.checkIn, a.checkOut)}</li>)}
      </ul>
    </>
  );
}

/** Ce que dit la liste d'un remboursement enregistré sur sa déduction. */
function refundEffect(r: StatementsView["refunds"][number]): string {
  if (r.appliedCents === null || r.reservationStatus === null) return "Réservation absente de NuitSignal : rien n'est déduit.";
  if (r.reservationStatus !== "CONFIRMED") return "Réservation non confirmée (annulée ou écartée) : elle ne compte pas dans le revenu.";
  if (r.appliedCents === 0) return "Retiré par la source des réservations depuis : rien de plus n'est déduit.";
  const part = r.appliedCents === r.amountCents ? "Déduit du revenu." : `${euro(r.appliedCents, true)} déduits : la source des réservations a retiré le reste.`;
  const beyond = r.grossRoomCents === null ? 0 : r.appliedCents - r.grossRoomCents;
  return beyond > 0 ? `${part} Dont ${euro(beyond, true)} au-delà de l'hébergement : ils portent sur le ménage, que les indicateurs d'hébergement ne comptent pas.` : part;
}

function ExcludedList({ excluded }: { excluded: Excluded[] }) {
  const groups = new Map<ExclusionReason, Excluded[]>();
  for (const e of excluded) groups.set(e.reason, [...(groups.get(e.reason) ?? []), e]);
  return (
    <>
      {[...groups].map(([reason, list]) => {
        const sum = list.reduce((a, e) => a + (e.payoutCents ?? 0), 0), unread = list.filter((e) => e.payoutCents === null).length;
        return (
          <div key={reason} data-testid={`excluded-${reason}`} style={{ marginBottom: 12 }}>
            <p style={{ margin: "0 0 4px" }}><strong>{REASON[reason]}</strong> : {list.length} réservation{s(list.length)}, {euro(sum, true)} sur le relevé{unread > 0 ? ` (${unread} montant${s(unread)} illisible${s(unread)} en plus)` : ""}.</p>
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13.5, color: "var(--quiet)" }}>
              {list.map((e) => <li key={`${e.channel}:${e.reference}`} style={wrap}>{channelName(e.channel)} {e.reference}, {stay(e.checkIn, e.checkOut)} : {euro(e.payoutCents, true)}</li>)}
            </ul>
          </div>
        );
      })}
    </>
  );
}

/** Relevés des plateformes : import, écarts réservation par réservation, lignes hors échantillon et remboursements (US-054). */
export function Statements({ propertyId, view, canEdit }: { propertyId: string; view: StatementsView; canEdit: boolean }) {
  const { statements, comparison: { rows, excluded, result, absent, missing }, refunds, confirmations } = view;
  const rank = { GAP: 0, UNKNOWN: 1, OK: 2 } as const;
  const attention = rows.filter((r) => r.gap.status !== "OK" || r.refund?.kind === "TO_CONFIRM").sort((a, b) => rank[a.gap.status] - rank[b.gap.status] || String(b.checkIn).localeCompare(String(a.checkIn)));
  const fine = rows.filter((r) => !attention.includes(r)).sort((a, b) => String(b.checkIn).localeCompare(String(a.checkIn)));
  const gaps = rows.filter((r) => r.gap.status === "GAP").length, ok = rows.filter((r) => r.gap.status === "OK").length;
  return (
    <>
      {canEdit && (
        <div className="card" style={{ padding: 16, marginBottom: 16, scrollMarginTop: 16 }} id="releves-import" data-testid="statement-import">
          <h3 style={{ margin: "0 0 8px" }}>Importer un relevé</h3>
          <p className="section-note" style={{ marginTop: 0 }}>Le fichier n'est pas conservé : seuls la référence, le nom de l'annonce, les dates, le statut et les montants de chaque réservation sont enregistrés. Un nouvel import remplace le précédent relevé de la même plateforme.</p>
          <ActionForm need="property.manage" action={importStatementAction} hidden={{ propertyId }}>
            <StatementFile />
            <Submit icon="check" pendingLabel="Import en cours…">Importer le relevé</Submit>
          </ActionForm>
        </div>
      )}
      {statements.map((x) => (
        <div key={x.channel} className="card" style={{ padding: 16, marginBottom: 12 }} data-testid={`statement-${x.channel}`}>
          <h3 style={{ margin: "0 0 6px" }}>Relevé {channelName(x.channel)}</h3>
          <p style={{ margin: 0 }}>Importé le {stamp(x.importedAt)} par {x.importedByName} : {x.lines.length} réservation{s(x.lines.length)} lue{s(x.lines.length)}.</p>
          {Object.keys(x.ignored).length > 0 && <p className="section-note" style={{ margin: "6px 0 0", ...wrap }} data-testid="statement-ignored">Lignes du fichier non retenues : {Object.entries(x.ignored).map(([why, n]) => `${why} (${n})`).join(" ; ")}.</p>}
          {x.channel === "BOOKING" && <p className="section-note" style={{ margin: "6px 0 0" }}>Les remboursements au voyageur ne sont repérés que sur les relevés Airbnb : sur Booking.com, une retenue apparaît comme un écart ou une ligne non comparable.</p>}
          {canEdit && (
            <details className="fold" style={{ marginTop: 10 }} data-testid={`remove-${x.channel}`}>
              <summary>Retirer le relevé {channelName(x.channel)}…</summary>
              <div className="fold-body">
                <p style={{ marginTop: 0 }}>Ses réservations ne seront plus comparées et le rapprochement sera recalculé. Les remboursements enregistrés sont conservés ; les confirmations tirées de ce relevé sont retirées.</p>
                <ActionForm need="property.manage" action={removeStatementAction} hidden={{ propertyId, channel: x.channel }}>
                  <Submit className="btn btn-ghost btn-sm" pendingLabel="Retrait…">Confirmer le retrait</Submit>
                </ActionForm>
              </div>
            </details>
          )}
        </div>
      ))}
      {statements.length > 0 && (
        <div data-testid="statement-results">
          <h3 style={{ margin: "16px 0 6px" }}>Écarts réservation par réservation</h3>
          <p data-testid="statement-summary">{result.compared} réservation{s(result.compared)} comparée{s(result.compared)} : {ok} conforme{s(ok)}, {gaps} en écart. {result.unknown} non comparable{s(result.unknown)}, {excluded.length} hors échantillon.</p>
          {missing.map((m) => <p key={m.channel} style={{ color: "var(--amber-ink)" }} data-testid="statement-missing">{m.imported ? `Le relevé ${channelName(m.channel)} importé ne compare aucune réservation` : `Aucun relevé ${channelName(m.channel)} importé`} alors que {m.stays} séjour{s(m.stays)} {channelName(m.channel)} {m.stays > 1 ? "sont terminés" : "est terminé"} : le rapprochement ne peut pas être attesté.</p>)}
          {attention.length > 0 ? <ul role="list" style={listStyle}>{attention.map((r) => <Line key={`${r.channel}:${r.reference}`} row={r} propertyId={propertyId} canEdit={canEdit} />)}</ul> : rows.length > 0 && <p>Toutes les réservations comparées concordent à ±1 %.</p>}
          {fine.length > 0 && <Fold testId="statement-fine" title={`Réservations conformes (${fine.length})`}><ul role="list" style={listStyle}>{fine.map((r) => <Line key={`${r.channel}:${r.reference}`} row={r} propertyId={propertyId} canEdit={canEdit} />)}</ul></Fold>}
          {excluded.length > 0 && <Fold testId="statement-excluded" title={`Réservations hors échantillon (${excluded.length})`}><ExcludedList excluded={excluded} /></Fold>}
          {absent.length > 0 && <Fold testId="statement-absent" title={`Réservations de NuitSignal absentes des relevés (${absent.length})`}><AbsentList absent={absent} /></Fold>}
        </div>
      )}
      {confirmations.length > 0 && <Confirmations list={confirmations} propertyId={propertyId} canEdit={canEdit} />}
      {refunds.length > 0 && (
        <div data-testid="refunds" style={{ marginTop: 16 }}>
          <h3 style={{ margin: "0 0 8px" }}>Remboursements enregistrés</h3>
          <ul role="list" style={listStyle}>
            {refunds.map((r) => (
              <ActionScope as="li" key={r.externalId} className="card" style={{ padding: 14 }}>
                <p style={{ margin: 0, ...wrap }}><strong>{euro(r.amountCents, true)}</strong> sur {channelName(r.channel)} {r.reference}, confirmé par {r.confirmedByName} le {stamp(r.createdAt)}.</p>
                <p className="section-note" style={{ margin: "4px 0 0" }}>{refundEffect(r)}</p>
                {canEdit && (
                  <ActionForm need="property.manage" action={removeRefundAction} hidden={{ propertyId, externalId: r.externalId }} style={{ marginTop: 8 }}>
                    <Submit className="btn btn-ghost btn-sm" pendingLabel="Retrait…">Retirer ce remboursement</Submit>
                  </ActionForm>
                )}
              </ActionScope>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
