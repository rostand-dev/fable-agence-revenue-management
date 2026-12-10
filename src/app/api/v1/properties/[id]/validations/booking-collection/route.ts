import { apiWriter, fromError, isResponse, json, readObject } from "@/lib/api/v1";
import { setBookingCollection } from "@/lib/services/validations";
import { withRequestLog } from "@/lib/observability/request-log";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** PUT /api/v1/properties/{id}/validations/booking-collection { bookingCollection: "PLATFORM" | "OWNER" } : qui encaisse les voyageurs Booking.com. */
export const PUT = withRequestLog(async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const u = await apiWriter(req, "property.manage", (await params).id); if (isResponse(u)) return u;
  const body = await readObject(req); if (isResponse(body)) return body;
  const { id } = await params;
  try { await setBookingCollection(u, id, body.bookingCollection); return json({ ok: true }); } catch (e) { return fromError(e); }
});
