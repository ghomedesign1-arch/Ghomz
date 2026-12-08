import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { HttpError, requireRole, withApi } from "@/lib/rbac";
import { proposeMissingSkus } from "@/lib/shopify-size-match";
import { updateVariantSkus } from "@/lib/shopify-products";

// Shopify can take several seconds to answer; don't cut the request off.
export const maxDuration = 60;

async function linkedId(id: string) {
  const p = await prisma.product.findUnique({ where: { id }, select: { shopifyProductId: true } });
  if (!p?.shopifyProductId) throw new HttpError(422, "Link a Shopify product first");
  return p.shopifyProductId;
}

/** GET — the SKUs that would be given to Shopify variants that have none. */
export const GET = withApi(async (_req: NextRequest, { params }: { params: { id: string } }) => {
  await requireRole("ADMIN", "MANAGER");
  const { proposals } = await proposeMissingSkus(params.id, await linkedId(params.id));
  return NextResponse.json({ proposals });
});

/**
 * POST { expected: [{ id, sku }] } — write exactly the previewed SKUs to Shopify.
 * Only variants that still have no SKU are touched; if the list changed since
 * the preview nothing is sent.
 */
export const POST = withApi(async (req: NextRequest, { params }: { params: { id: string } }) => {
  await requireRole("ADMIN", "MANAGER");
  const body = (await req.json().catch(() => ({}))) as { expected?: { id?: unknown; sku?: unknown }[] };
  if (!Array.isArray(body.expected) || body.expected.length === 0)
    throw new HttpError(422, "Nothing to update");
  const { productId, proposals } = await proposeMissingSkus(params.id, await linkedId(params.id));
  const key = (id: unknown, sku: unknown) => `${id}|${sku}`;
  const now = new Set(proposals.map((p) => key(p.shopifyVariantId, p.sku)));
  const sent = new Set(body.expected.map((e) => key(e.id, e.sku)));
  if (now.size !== sent.size || Array.from(sent).some((k) => !now.has(k)))
    throw new HttpError(409, "The variants changed — check them again");
  const saved = await updateVariantSkus(
    productId,
    proposals.map((p) => ({ id: p.shopifyVariantId, sku: p.sku })),
  );
  const ok = proposals.filter((p) => saved.get(p.shopifyVariantId) === p.sku).length;
  return NextResponse.json({ written: ok, total: proposals.length });
});
