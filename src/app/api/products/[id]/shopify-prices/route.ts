import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { HttpError, requireRole, withApi } from "@/lib/rbac";
import { priceChanges } from "@/lib/shopify-size-match";
import { updateVariantPrices } from "@/lib/shopify-products";

// Shopify can take several seconds to answer; don't cut the request off.
export const maxDuration = 60;

async function linkedId(id: string) {
  const p = await prisma.product.findUnique({ where: { id }, select: { shopifyProductId: true } });
  if (!p?.shopifyProductId) throw new HttpError(422, "Link a Shopify product first");
  return p.shopifyProductId;
}

/** GET — preview: Shopify variants whose price differs from the ERP size price. */
export const GET = withApi(async (_req: NextRequest, { params }: { params: { id: string } }) => {
  await requireRole("ADMIN", "MANAGER");
  const { title, changes, same, skipped } = await priceChanges(params.id, await linkedId(params.id));
  return NextResponse.json({ title, changes, same, skipped });
});

/**
 * POST { expected: [{ id, from, to }] } — apply exactly the previewed changes.
 * If anything changed since the preview (in the ERP or on Shopify), nothing is
 * sent and the user must refresh the preview.
 */
export const POST = withApi(async (req: NextRequest, { params }: { params: { id: string } }) => {
  await requireRole("ADMIN", "MANAGER");
  const body = (await req.json().catch(() => ({}))) as {
    expected?: { id?: unknown; from?: unknown; to?: unknown }[];
  };
  if (!Array.isArray(body.expected) || body.expected.length === 0)
    throw new HttpError(422, "Nothing to update");

  const { productId, changes } = await priceChanges(params.id, await linkedId(params.id));
  const key = (id: unknown, from: unknown, to: unknown) => `${id}|${Number(from)}|${Number(to)}`;
  const now = new Set(changes.map((c) => key(c.shopifyVariantId, c.from, c.to)));
  const sent = new Set(body.expected.map((e) => key(e.id, e.from, e.to)));
  if (now.size !== sent.size || Array.from(sent).some((k) => !now.has(k)))
    throw new HttpError(409, "Prices changed since the preview. Nothing was sent — check again.");

  const saved = await updateVariantPrices(
    productId,
    changes.map((c) => ({ id: c.shopifyVariantId, price: c.to.toFixed(2) })),
  );
  const failed = changes.filter((c) => Math.abs(Number(saved.get(c.shopifyVariantId)) - c.to) >= 0.005);
  if (failed.length)
    throw new HttpError(502, `Shopify didn't confirm ${failed.length} prices. Check again before retrying.`);
  return NextResponse.json({ updated: changes.length });
});
