import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { HttpError, requireRole, withApi } from "@/lib/rbac";
import { searchShopifyProducts } from "@/lib/shopify-products";
import { buildMatches, type MatchRow } from "@/lib/shopify-size-match";

// Shopify can take several seconds to answer; don't cut the request off.
export const maxDuration = 60;

/**
 * GET ?q=…          — search Shopify products to link.
 * GET ?preview=1    — how each variant of the linked Shopify product maps.
 */
export const GET = withApi(async (
  req: NextRequest,
  { params }: { params: { id: string } },
) => {
  await requireRole("ADMIN", "MANAGER");
  const url = new URL(req.url);
  if (url.searchParams.has("q")) {
    return NextResponse.json({ results: await searchShopifyProducts(url.searchParams.get("q") ?? "") });
  }
  const base = await prisma.product.findUnique({
    where: { id: params.id },
    select: { shopifyProductId: true },
  });
  if (!base?.shopifyProductId) return NextResponse.json({ linked: false });
  return NextResponse.json({ linked: true, ...(await buildMatches(params.id, base.shopifyProductId)) });
});

/**
 * POST { shopifyProductId } — link this base product to a Shopify product.
 * POST { apply: true }      — store each matched Shopify SKU on its size
 *                             variant (removing it from any other product).
 */
export const POST = withApi(async (
  req: NextRequest,
  { params }: { params: { id: string } },
) => {
  await requireRole("ADMIN", "MANAGER");
  const body = (await req.json().catch(() => ({}))) as {
    shopifyProductId?: unknown;
    apply?: unknown;
  };

  if (typeof body.shopifyProductId === "string") {
    if (!/^gid:\/\/shopify\/Product\/\d+$/.test(body.shopifyProductId))
      throw new HttpError(422, "Bad Shopify product id");
    await prisma.product.update({
      where: { id: params.id },
      data: { shopifyProductId: body.shopifyProductId },
    });
    return NextResponse.json({ ok: true });
  }

  if (body.apply !== true) throw new HttpError(422, "Nothing to do");
  const base = await prisma.product.findUnique({
    where: { id: params.id },
    select: { shopifyProductId: true },
  });
  if (!base?.shopifyProductId) throw new HttpError(422, "Link a Shopify product first");
  const { rows } = await buildMatches(params.id, base.shopifyProductId);
  const matched = rows.filter((r) => r.targetId && r.sku) as (MatchRow & {
    targetId: string;
    sku: string;
  })[];
  const skus = matched.map((r) => r.sku);

  // A Shopify SKU that is still another product's main SKU (an old colour
  // variant) must be removed first, or orders would match two products.
  const owners = await prisma.product.findMany({
    where: { sku: { in: skus } },
    select: { sku: true, name: true, variantName: true },
  });
  if (owners.length > 0) {
    throw new HttpError(
      409,
      `Remove the old variants first — ${owners.length} Shopify SKUs still belong to old variants (e.g. ${owners[0].sku}).`,
    );
  }

  const holders = await prisma.product.findMany({
    where: { OR: [{ aliasSkus: { hasSome: skus } }, { id: { in: matched.map((m) => m.targetId) } }] },
    select: { id: true, aliasSkus: true },
  });
  const next = new Map(holders.map((h) => [h.id, new Set(h.aliasSkus)]));
  for (const set of Array.from(next.values())) for (const s of skus) set.delete(s);
  for (const m of matched) next.get(m.targetId)?.add(m.sku);

  await prisma.$transaction(
    Array.from(next.entries()).map(([id, set]) =>
      prisma.product.update({ where: { id }, data: { aliasSkus: Array.from(set) } }),
    ),
  );
  return NextResponse.json({ linked: matched.length, unmatched: rows.length - matched.length });
});
