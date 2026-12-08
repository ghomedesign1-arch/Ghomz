import "server-only";
import { prisma } from "@/lib/prisma";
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
  const [product, sizes, baseRow] = await Promise.all([
    getShopifyProduct(shopifyProductId),
    getSizes(baseId),
    prisma.product.findUnique({ where: { id: baseId }, select: { mattressOnly: true } }),
  ]);
  const mattressOnly = baseRow?.mattressOnly ?? false;
  if (!product) throw new HttpError(404, "Shopify product not found");
  const rows: MatchRow[] = product.variants.map((v) => {
    const parsedV = parseShopifyVariant(v);
    const sizeCm = parsedV.sizeCm;
    const withMattress = mattressOnly ? true : parsedV.withMattress;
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

/**
 * Stores each matched Shopify SKU on its size variant (removing it from any
 * other product). Refuses if a SKU is still an old variant's main SKU.
 */
export async function applyShopifyLinks(baseId: string, shopifyProductId: string) {
  const { rows } = await buildMatches(baseId, shopifyProductId);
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
  return { linked: matched.length, unmatched: rows.length - matched.length };
}


export interface SkuProposal {
  shopifyVariantId: string;
  title: string;
  sku: string;
}

const COLOUR_CODES: Record<string, string> = {
  GREY: "GY", GRAY: "GY", IVORY: "IV", TAUPE: "TP", BLACK: "BK", BROWN: "BR",
  BEIGE: "BG", WHITE: "WH", PINK: "PK", GREEN: "GN", BLUE: "BL", CREAM: "CR",
  OLIVE: "OL", MUSTARD: "MS", RED: "RD", YELLOW: "YL", ORANGE: "OR", PURPLE: "PR",
  NAVY: "NV", CAMEL: "CM", SAND: "SD", MOCHA: "MC", COFFEE: "CF", ROSE: "RS",
  LILAC: "LL", MINT: "MT", SAGE: "SG", TERRACOTTA: "TC", CHARCOAL: "CH",
};

/** Short colour code: initials of each word, or a known two-letter code. */
function colourCode(colour: string): string {
  const words = colour.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
  if (words.length === 0) return "";
  if (words.length === 1) return COLOUR_CODES[words[0]] ?? words[0].slice(0, 2);
  return words.map((w) => w[0]).join("");
}

const skuPart = (s: string) =>
  s.toUpperCase().replace(/[^A-Z0-9]+/g, "").slice(0, 14);

/**
 * SKUs for the Shopify variants that have none:
 * BASE-SIZE-COLOUR-WM (with mattress) / -NM (without), e.g. GH-BABY-BLOOM-80-MG-WM.
 * Colour is a short code (Light Beige → LB, Grey → GY); if two colours of the
 * product would share a code, those colours use their full name instead.
 * Each is unique on the product and not used by any ERP product.
 */
export async function proposeMissingSkus(baseId: string, shopifyProductId: string) {
  const [product, base] = await Promise.all([
    getShopifyProduct(shopifyProductId),
    prisma.product.findUnique({ where: { id: baseId }, select: { sku: true, mattressOnly: true } }),
  ]);
  if (!product) throw new HttpError(404, "Shopify product not found");
  if (!base) throw new HttpError(404, "Product not found");
  const prefix = base.sku.toUpperCase().replace(/[^A-Z0-9-]+/g, "-").replace(/-+$/, "");
  const taken = new Set(product.variants.map((v) => v.sku?.toUpperCase()).filter(Boolean) as string[]);
  const colourOf = (options: string[]) =>
    options.filter((o) => !/\d/.test(o) && !/^(with|without)( mattress)?$/i.test(o.trim()));
  // Short code per colour; colours whose codes collide keep their full name.
  const colours = Array.from(new Set(product.variants.flatMap((v) => colourOf(v.options))));
  const byCode = new Map<string, string[]>();
  for (const c of colours) {
    const code = colourCode(c);
    byCode.set(code, [...(byCode.get(code) ?? []), c]);
  }
  const codeFor = new Map<string, string>();
  for (const c of colours) {
    const code = colourCode(c);
    codeFor.set(c, code && (byCode.get(code)?.length ?? 0) === 1 ? code : skuPart(c));
  }
  const proposals: SkuProposal[] = [];
  for (const v of product.variants) {
    if (v.sku) continue;
    const parsed = parseShopifyVariant(v);
    const withMattress = base.mattressOnly ? true : parsed.withMattress;
    const colour = colourOf(v.options)
      .map((c) => codeFor.get(c) ?? skuPart(c))
      .filter(Boolean)
      .join("-");
    const parts = [
      prefix,
      parsed.sizeCm != null ? String(parsed.sizeCm) : null,
      colour || null,
      withMattress == null ? null : withMattress ? "WM" : "NM",
    ].filter(Boolean);
    let sku = parts.join("-");
    let n = 2;
    while (taken.has(sku)) sku = `${parts.join("-")}-${n++}`;
    taken.add(sku);
    proposals.push({ shopifyVariantId: v.id, title: v.title, sku });
  }
  // Don't reuse a SKU an ERP product already owns.
  if (proposals.length) {
    const clash = await prisma.product.findMany({
      where: {
        OR: [
          { sku: { in: proposals.map((p) => p.sku) } },
          { aliasSkus: { hasSome: proposals.map((p) => p.sku) } },
        ],
      },
      select: { sku: true, aliasSkus: true },
    });
    const used = new Set(clash.flatMap((c) => [c.sku, ...c.aliasSkus].map((x) => x.toUpperCase())));
    for (const p of proposals) {
      let n = 2;
      const stem = p.sku;
      while (used.has(p.sku) || (p.sku !== stem && taken.has(p.sku))) p.sku = `${stem}-${n++}`;
      taken.add(p.sku);
    }
  }
  return { productId: product.id, proposals };
}
