import { apiUser, fromError, isResponse, json } from "@/lib/api/v1";
import { getValidations } from "@/lib/services/validations";
import { withRequestLog } from "@/lib/observability/request-log";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/v1/properties/{id}/validations : état des validations d'activation (planchers, rapprochement), encaissement Booking.com et grille de planchers à valider (`fingerprint` à renvoyer pour valider). */
export const GET = withRequestLog(async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const u = await apiUser(); if (isResponse(u)) return u;
  const { id } = await params;
  try { const v = await getValidations(u.tenantId, id); return json({ status: v.status, floors: v.floors, fingerprint: v.fingerprint, grid: v.grid, reconciliation: v.reconciliation, reconciliationRequired: v.reconciliationRequired, reconciliationSource: v.reconciliationDetail, bookingCollection: v.bookingCollection }); } catch (e) { return fromError(e); }
});
