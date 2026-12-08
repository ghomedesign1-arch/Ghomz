import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { HttpError, requireRole, withApi } from "@/lib/rbac";
import {
  getColourStatus,
  missingColourScopes,
  setColourAvailability,
} from "@/lib/shopify-products";

// Shopify can take several seconds to answer; don't cut the request off.
export const maxDuration = 60;

async function linkedId(id: string) {
  const p = await prisma.product.findUnique({ where: { id }, select: { shopifyProductId: true } });
  if (!p?.shopifyProductId) throw new HttpError(422, "Link a Shopify product first");
  return p.shopifyProductId;
}

/** GET — each colour of the linked Shopify product and how many variants can be sold. */
export const GET = withApi(async (_req: NextRequest, { params }: { params: { id: string } }) => {
  await requireRole("ADMIN", "MANAGER");
  const shopifyId = await linkedId(params.id);
  const missing = await missingColourScopes();
  if (missing.length) return NextResponse.json({ missing, colours: [] });
  return NextResponse.json({ missing: [], colours: await getColourStatus(shopifyId) });
});

/** POST { colour, available } — sold out / available for every variant of one colour. */
export const POST = withApi(async (req: NextRequest, { params }: { params: { id: string } }) => {
  await requireRole("ADMIN", "MANAGER");
  const body = (await req.json().catch(() => ({}))) as { colour?: unknown; available?: unknown };
  if (typeof body.colour !== "string" || typeof body.available !== "boolean")
    throw new HttpError(422, "colour and available are required");
  const shopifyId = await linkedId(params.id);
  const missing = await missingColourScopes();
  if (missing.length) throw new HttpError(403, `Reconnect Shopify first (missing: ${missing.join(", ")})`);
  return NextResponse.json({
    colours: await setColourAvailability(shopifyId, body.colour, body.available),
  });
});
