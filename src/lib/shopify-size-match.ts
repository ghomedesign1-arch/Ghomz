import "server-only";
import { HttpError } from "@/lib/rbac";
import { getShopifyProduct } from "@/lib/shopify-products";
import { getSizes, parseShopifyVariant } from "@/lib/product-sizes";

/** How each variant of a linked Shopify product maps to an ERP size variant. */
export interface MatchRow {
  shopifyVariantId: string;
  title: string;
  sku: string | null;
  price: string;
  compareAtPrice: string | null;
  targetId: string | null;
  targetLabel: string | null;
  reason: string | null;
}

export async function buildMatches(baseId: string, shopifyProductId: string) {
  const [product, sizes] = await Promise.all([
    getShopifyProduct(shopifyProductId),
    getSizes(baseId),
  ]);
  if (!product) throw new HttpError(404, "Shopify product not found");
  const rows: MatchRow[] = product.variants.map((v) => {
    const { sizeCm, withMattress } = parseShopifyVariant(v);
    const base = { shopifyVariantId: v.id, title: v.title, sku: v.sku, price: v.price, compareAtPrice: v.compareAtPrice };
    if (!v.sku) return { ...base, targetId: null, targetLabel: null, reason: "No SKU in Shopify" };
    if (sizeCm == null)
      return { ...base, targetId: null, targetLabel: null, reason: "Size not found in the name" };
    const size = sizes.find((s) => s.sizeCm === sizeCm);
    if (!size) return { ...base, targetId: null, targetLabel: null, reason: `Size ${sizeCm} not added yet` };
    if (withMattress == null)
      return { ...base, targetId: null, targetLabel: null, reason: "With / without mattress not found" };
    const target = withMattress ? size.withMattress : size.frame;
    if (!target) return { ...base, targetId: null, targetLabel: null, reason: "Size is incomplete" };
    return {
      ...base,
      targetId: target.id,
      targetLabel: `${sizeCm} · ${withMattress ? "with mattress" : "without mattress"}`,
      reason: null,
    };
  });
  return { title: product.title, productId: product.id, rows, sizes };
}


export interface PriceChange {
  shopifyVariantId: string;
  title: string;
  from: number;
  to: number;
  compareAtPrice: number | null;
}

/** Variants whose Shopify price differs from their ERP size price. */
export async function priceChanges(baseId: string, shopifyProductId: string) {
  const { title, productId, rows, sizes } = await buildMatches(baseId, shopifyProductId);
  const priceOf = new Map<string, number>();
  for (const s of sizes) {
    if (s.frame) priceOf.set(s.frame.id, s.frame.price);
    if (s.withMattress) priceOf.set(s.withMattress.id, s.withMattress.price);
  }
  const changes: PriceChange[] = [];
  let same = 0;
  let skipped = 0;
  for (const r of rows) {
    const to = r.targetId ? priceOf.get(r.targetId) : undefined;
    if (!r.targetId || to == null || to <= 0) {
      skipped++;
      continue;
    }
    const from = Number(r.price);
    if (Math.abs(from - to) < 0.005) {
      same++;
      continue;
    }
    changes.push({
      shopifyVariantId: r.shopifyVariantId,
      title: r.title,
      from,
      to,
      compareAtPrice: r.compareAtPrice ? Number(r.compareAtPrice) : null,
    });
  }
  return { title, productId, changes, same, skipped };
}
