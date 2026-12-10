import { apiError, apiWriter, fromError, isResponse, json, readObject } from "@/lib/api/v1";
import { deleteListing, setListingStatus, updateListing } from "@/lib/services/portfolio";
import { withRequestLog } from "@/lib/observability/request-log";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string; listingId: string }> };

/** PATCH : externalId, url, title présents, et/ou status (ACTIVE | ARCHIVED). Le canal ne change pas. */
export const PATCH = withRequestLog(async function PATCH(req: Request, { params }: Ctx) {
  const u = await apiWriter(req, "property.manage", (await params).id); if (isResponse(u)) return u;
  const body = await readObject(req); if (isResponse(body)) return body;
  const { id, listingId } = await params;
  if ("channel" in body) return apiError(400, "INVALID", "Le canal d'une annonce ne change pas : supprimez-la et créez-en une autre.");
  if ("status" in body && body.status !== "ACTIVE" && body.status !== "ARCHIVED") return apiError(400, "INVALID", "status : ACTIVE ou ARCHIVED.");
  try {
    const { status, ...fields } = body;
    const target = status === "ACTIVE" || status === "ARCHIVED" ? status : undefined;
    if (Object.keys(fields).length) await updateListing(u, id, listingId, fields, target);
    else if (target) await setListingStatus(u, id, listingId, target);
    return json({ ok: true });
  } catch (e) { return fromError(e); }
});
export const DELETE = withRequestLog(async function DELETE(req: Request, { params }: Ctx) {
  const u = await apiWriter(req, "property.manage", (await params).id); if (isResponse(u)) return u;
  const { id, listingId } = await params;
  try { await deleteListing(u, id, listingId); return json({ ok: true }); } catch (e) { return fromError(e); }
});
