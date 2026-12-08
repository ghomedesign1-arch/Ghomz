import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { HttpError, requireRole, withApi } from "@/lib/rbac";
import { searchShopifyProducts } from "@/lib/shopify-products";
import { IMPORT_CATEGORIES, importShopifyProduct } from "@/lib/shopify-import";

export const maxDuration = 60;

/** GET ?q= — Shopify products, each marked with the ERP product it's imported as. */
export const GET = withApi(async (req: NextRequest) => {
  await requireRole("ADMIN", "MANAGER");
  const q = new URL(req.url).searchParams.get("q") ?? "";
  const hits = await searchShopifyProducts(q);
  const linked = await prisma.product.findMany({
    where: { shopifyProductId: { in: hits.map((h) => h.id) } },
    select: { id: true, shopifyProductId: true },
  });
  const byShopify = new Map(linked.map((l) => [l.shopifyProductId, l.id]));
  return NextResponse.json({
    results: hits.map((h) => ({ ...h, erpId: byShopify.get(h.id) ?? null })),
  });
});

/** POST { shopifyProductId, category } — create the ERP product from Shopify. */
export const POST = withApi(async (req: NextRequest) => {
  await requireRole("ADMIN", "MANAGER");
  const body = (await req.json().catch(() => ({}))) as { shopifyProductId?: unknown; category?: unknown };
  if (typeof body.shopifyProductId !== "string" || !/^gid:\/\/shopify\/Product\/\d+$/.test(body.shopifyProductId))
    throw new HttpError(422, "Bad Shopify product id");
  const category = IMPORT_CATEGORIES.find((c) => c === body.category) ?? "OTHER";
  return NextResponse.json(await importShopifyProduct(body.shopifyProductId, category), { status: 201 });
});
