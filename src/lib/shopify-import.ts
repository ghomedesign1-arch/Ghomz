import "server-only";
import { prisma } from "@/lib/prisma";
import { HttpError } from "@/lib/rbac";
import { getShopifyProduct, getShopifyProductImage } from "@/lib/shopify-products";
import { createSize, parseShopifyVariant } from "@/lib/product-sizes";
import { applyShopifyLinks } from "@/lib/shopify-size-match";

type Category =
  | "SOFA_2_SEAT" | "SOFA_3_SEAT" | "L_SHAPE_SOFA" | "MODULAR_SOFA" | "CHAIR"
  | "OUTDOOR" | "KIDS_BED" | "OTTOMAN" | "BEAN_SEAT" | "OTHER";

export const IMPORT_CATEGORIES: Category[] = [
  "KIDS_BED", "L_SHAPE_SOFA", "MODULAR_SOFA", "SOFA_3_SEAT", "SOFA_2_SEAT",
  "CHAIR", "OTTOMAN", "BEAN_SEAT", "OUTDOOR", "OTHER",
];

// Only images from the store's own CDN folder are allowed by next.config.
const IMAGE_PREFIX = "https://cdn.shopify.com/s/files/1/0659/0821/1883/";

/** Shared leading SKU segments, e.g. GH-BED-NEST-120-BR-NM → GH-BED-NEST. */
function commonSkuPrefix(skus: string[]): string | null {
  if (skus.length === 0) return null;
  const parts = skus.map((s) => s.split("-"));
  const out: string[] = [];
  for (let i = 0; i < parts[0].length; i++) {
    const seg = parts[0][i];
    if (/^\d+$/.test(seg) || !parts.every((p) => p[i] === seg)) break;
    out.push(seg);
  }
  return out.length >= 2 ? out.join("-") : null;
}

async function uniqueSku(want: string): Promise<string> {
  let sku = want;
  for (let n = 2; await prisma.product.findUnique({ where: { sku }, select: { id: true } }); n++) {
    sku = `${want}-${n}`;
  }
  return sku;
}

/**
 * Creates an ERP product from a Shopify product: name, image, sizes (bed +
 * mattress BOMs, prices from Shopify) and the SKU links. BOMs start empty —
 * the materials have to be filled in.
 */
export async function importShopifyProduct(shopifyProductId: string, category: Category) {
  const existing = await prisma.product.findFirst({
    where: { shopifyProductId },
    select: { id: true, name: true },
  });
  if (existing) throw new HttpError(409, `Already imported as "${existing.name}"`);

  const [sp, image] = await Promise.all([
    getShopifyProduct(shopifyProductId),
    getShopifyProductImage(shopifyProductId).catch(() => null),
  ]);
  if (!sp) throw new HttpError(404, "Shopify product not found");

  const skus = sp.variants.map((v) => v.sku).filter((s): s is string => Boolean(s));
  const taken = await prisma.product.findMany({
    where: { OR: [{ sku: { in: skus } }, { aliasSkus: { hasSome: skus } }] },
    select: { name: true },
  });
  if (taken.length)
    throw new HttpError(409, `Some of its SKUs already belong to "${taken[0].name}" in the ERP`);

  const prefix =
    commonSkuPrefix(skus) ??
    `GH-${sp.title.toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-|-$/g, "")}`;
  const firstTitle = sp.variants[0]?.title ?? "";
  const w = /W\s*(\d{2,3})/i.exec(firstTitle);
  const d = /D\s*(\d{2,3})/i.exec(firstTitle);
  const h = /H\s*(\d{2,3})/i.exec(firstTitle);
  const prices = sp.variants.map((v) => Number(v.price)).filter((n) => n > 0);

  const base = await prisma.product.create({
    data: {
      sku: await uniqueSku(prefix),
      name: sp.title,
      category,
      widthCm: w ? Number(w[1]) : 100,
      depthCm: d ? Number(d[1]) : 100,
      heightCm: h ? Number(h[1]) : 100,
      retailPrice: prices.length ? Math.min(...prices) : 0,
      imageUrl: image?.startsWith(IMAGE_PREFIX) ? image : null,
      shopifyProductId,
    },
    select: { id: true },
  });

  // Sizes: every width that has with / without mattress variants.
  const parsed = sp.variants.map((v) => ({ v, ...parseShopifyVariant(v) }));
  const sizes = Array.from(
    new Set(parsed.filter((p) => p.sizeCm != null && p.withMattress != null).map((p) => p.sizeCm as number)),
  ).sort((a, b) => a - b);

  if (sizes.length === 0) {
    // No size / mattress options: every Shopify SKU points at the product itself.
    await prisma.product.update({ where: { id: base.id }, data: { aliasSkus: skus } });
    return { id: base.id, sizes: [], linked: skus.length };
  }

  for (const sizeCm of sizes) {
    await createSize(base.id, sizeCm);
    const priceOf = (withMattress: boolean) =>
      Number(parsed.find((p) => p.sizeCm === sizeCm && p.withMattress === withMattress)?.v.price ?? 0);
    const rows = await prisma.product.findMany({
      where: { parentId: base.id, sizeCm, sizeRole: { in: ["FRAME", "WITH_MATTRESS"] } },
      select: { id: true, sizeRole: true },
    });
    for (const r of rows) {
      const price = priceOf(r.sizeRole === "WITH_MATTRESS");
      if (price > 0) await prisma.product.update({ where: { id: r.id }, data: { retailPrice: price } });
    }
  }
  const { linked } = await applyShopifyLinks(base.id, shopifyProductId);
  // SKUs that didn't match a size (e.g. no size in the name) stay on the
  // product itself so their orders are still recognised.
  const onSizes = await prisma.product.findMany({
    where: { parentId: base.id },
    select: { aliasSkus: true },
  });
  const used = new Set(onSizes.flatMap((r) => r.aliasSkus));
  const rest = skus.filter((s) => !used.has(s));
  if (rest.length) await prisma.product.update({ where: { id: base.id }, data: { aliasSkus: rest } });
  return { id: base.id, sizes, linked, unmatched: rest.length };
}
