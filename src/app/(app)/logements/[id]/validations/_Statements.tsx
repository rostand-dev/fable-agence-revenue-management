import { confirmRefundAction, importStatementAction, removeRefundAction, removeStatementAction } from "@/app/actions/validations";
import { FeedbackForm, FeedbackRegion } from "@/components/Feedback";
import { ActionForm, Submit } from "@/components/forms";
import { StatementFile } from "@/components/StatementFile";
import { State } from "@/components/ui";
import { euro, signedEuro } from "@/lib/format";
import type { StatementsView } from "@/lib/services/statements";
import type { Absent, ComparedRow, RefundState } from "@/lib/statements/compare";
import { STATEMENT_CHANNEL_LABEL } from "@/lib/statements/labels";
import type { Excluded, ExclusionReason } from "@/lib/statements/match";
import type { StatementChannel } from "@/lib/statements/types";

const REASON: Record<ExclusionReason, string> = {
  ANNULEE: "Annulées sur le relevé et dans NuitSignal", ANNULEE_ABSENTE: "Annulées sans versement, absentes de NuitSignal", SEJOUR_NON_TERMINE: "Séjour non terminé le jour de l'import",
  HORS_PERIODE: "Hors de la période retenue", AVANT_HISTORIQUE: "Antérieures aux réservations connues de NuitSignal",
};
const day = (iso: string | null) => (iso ? new Date(iso + "T12:00:00Z").toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "date illisible");
const stay = (a: string | null, b: string | null) => `du ${day(a)} au ${day(b)}`;
const stamp = (iso: string) => new Date(iso).toLocaleDateString("fr-FR", { dateStyle: "long", timeZone: "Europe/Paris" });
const s = (n: number) => (n > 1 ? "s" : "");
const channelName = (c: string) => STATEMENT_CHANNEL_LABEL[c as StatementChannel] ?? c;
const listStyle: React.CSSProperties = { listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 8 };
const wrap: React.CSSProperties = { overflowWrap: "anywhere" };

const pctOf = (p: number | null) => (p === null ? "" : ` (${(Math.ceil(p * 100 - 1e-9) / 100).toFixed(2).replace(".", ",")} %)`);

/** Retenue d'un relevé à confirmer comme remboursement. */
function Offer({ row, refund, propertyId, canEdit }: { row: ComparedRow; refund: Extract<RefundState, { kind: "TO_CONFIRM" }>; propertyId: string; canEdit: boolean }) {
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
        <FeedbackForm need="property.manage" action={confirmRefundAction} hidden={{ propertyId, channel: row.channel, reference: row.reference, amountCents }}>
          {mismatch && (
            <label className="option" style={{ cursor: "pointer", gridTemplateColumns: "auto minmax(0,1fr)", alignItems: "start", columnGap: 12, minHeight: 44, marginBottom: 10 }}>
              <input type="checkbox" name="checked" value="oui" required style={{ marginTop: 3, width: 18, height: 18 }} />
              <span>J'ai vérifié : l'écart vient bien de ce remboursement.</span>
            </label>
          )}
          <Submit icon="check" pendingLabel="Enregistrement…">{label}</Submit>
        </FeedbackForm>
      )}
    </div>
  );
}

function Line({ row, propertyId, canEdit }: { row: ComparedRow; propertyId: string; canEdit: boolean }) {
  const g = row.gap;
  return (
    <li className="card" style={{ padding: 14, minWidth: 0 }} data-testid="statement-line" data-status={g.status} data-reference={row.reference}>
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
      {row.refund?.kind === "TO_CONFIRM" && <Offer row={row} refund={row.refund} propertyId={propertyId} canEdit={canEdit} />}
    </li>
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
  const { statements, comparison: { rows, excluded, result, absent, missing }, refunds } = view;
  const rank = { GAP: 0, UNKNOWN: 1, OK: 2 } as const;
  const attention = rows.filter((r) => r.gap.status !== "OK" || r.refund?.kind === "TO_CONFIRM").sort((a, b) => rank[a.gap.status] - rank[b.gap.status] || String(b.checkIn).localeCompare(String(a.checkIn)));
  const fine = rows.filter((r) => !attention.includes(r)).sort((a, b) => String(b.checkIn).localeCompare(String(a.checkIn)));
  const gaps = rows.filter((r) => r.gap.status === "GAP").length, ok = rows.filter((r) => r.gap.status === "OK").length;
  return (
    <>
      <FeedbackRegion />
      {canEdit && (
        <div className="card" style={{ padding: 16, marginBottom: 16 }} data-testid="statement-import">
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
                <p style={{ marginTop: 0 }}>Ses réservations ne seront plus comparées et le rapprochement sera recalculé. Les remboursements enregistrés sont conservés.</p>
                <FeedbackForm need="property.manage" action={removeStatementAction} hidden={{ propertyId, channel: x.channel }}>
                  <Submit className="btn btn-ghost btn-sm" pendingLabel="Retrait…">Confirmer le retrait</Submit>
                </FeedbackForm>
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
      {refunds.length > 0 && (
        <div data-testid="refunds" style={{ marginTop: 16 }}>
          <h3 style={{ margin: "0 0 8px" }}>Remboursements enregistrés</h3>
          <ul role="list" style={listStyle}>
            {refunds.map((r) => (
              <li key={r.externalId} className="card" style={{ padding: 14 }}>
                <p style={{ margin: 0, ...wrap }}><strong>{euro(r.amountCents, true)}</strong> sur {channelName(r.channel)} {r.reference}, confirmé par {r.confirmedByName} le {stamp(r.createdAt)}.</p>
                <p className="section-note" style={{ margin: "4px 0 0" }}>{refundEffect(r)}</p>
                {canEdit && (
                  <FeedbackForm need="property.manage" action={removeRefundAction} hidden={{ propertyId, externalId: r.externalId }} style={{ marginTop: 8 }}>
                    <Submit className="btn btn-ghost btn-sm" pendingLabel="Retrait…">Retirer ce remboursement</Submit>
                  </FeedbackForm>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
