import "server-only";
import { prisma } from "@/lib/prisma";

/**
 * SKU → ERP product matching for Shopify order line items.
 *
 * One place decides which product an order line belongs to: the primary
 * `Product.sku` first, then any SKU listed in `Product.aliasSkus` (colour-only
 * Shopify duplicates merged into a canonical variant). Both the production
 * promotion flow and the dashboard's sales figures use this, so a line resolves
 * to the same product in both places.
 */

export interface SkuProduct {
  id: string;
  sku: string;
  name: string;
  /** Saved BOM cost, when the product has been costed. */
  cachedUnitCost: number | null;
}

/** Every SKU on the order's lines, deduplicated and without empties. */
export function orderSkus(order: {
  line_items: { sku: string | null }[];
}): string[] {
  const seen: Record<string, true> = {};
  for (const li of order.line_items) {
    if (li.sku) seen[li.sku] = true;
  }
  return Object.keys(seen);
}

/** Loads the products that own any of `skus`, keyed by every SKU that resolves to them. */
export async function loadSkuProductMap(
  skus: string[],
): Promise<Map<string, SkuProduct>> {
  const bySku = new Map<string, SkuProduct>();
  const wanted = Array.from(new Set(skus.filter(Boolean)));
  if (wanted.length === 0) return bySku;

  const products = await prisma.product.findMany({
    where: {
      OR: [{ sku: { in: wanted } }, { aliasSkus: { hasSome: wanted } }],
    },
    select: {
      id: true,
      sku: true,
      name: true,
      cachedUnitCost: true,
      aliasSkus: true,
    },
  });

  for (const p of products) {
    const row: SkuProduct = {
      id: p.id,
      sku: p.sku,
      name: p.name,
      cachedUnitCost: p.cachedUnitCost,
    };
    bySku.set(p.sku, row);
    for (const alias of p.aliasSkus) bySku.set(alias, row);
  }
  return bySku;
}

/**
 * Quantities per product for one order, using the raw Shopify quantity (the
 * production flow works from what was ordered, not from what is still
 * fulfilable). Lines whose SKU matches nothing are dropped here; callers that
 * need to report them should walk the lines themselves.
 */
export function groupOrderLinesByProduct(
  order: { line_items: { sku: string | null; quantity: number }[] },
  bySku: Map<string, SkuProduct>,
): Map<string, { product: SkuProduct; quantity: number }> {
  const grouped = new Map<string, { product: SkuProduct; quantity: number }>();
  for (const li of order.line_items) {
    if (!li.sku) continue;
    const product = bySku.get(li.sku);
    if (!product) continue;
    const row = grouped.get(product.id) ?? { product, quantity: 0 };
    row.quantity += li.quantity;
    grouped.set(product.id, row);
  }
  return grouped;
}
