import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { HttpError, requireRole, withApi } from "@/lib/rbac";
import { searchShopifyProducts } from "@/lib/shopify-products";
import { applyShopifyLinks, buildMatches } from "@/lib/shopify-size-match";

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
  return NextResponse.json(await applyShopifyLinks(params.id, base.shopifyProductId));
});
