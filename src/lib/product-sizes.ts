import { prisma } from "@/lib/prisma";
import { HttpError } from "@/lib/rbac";
import { fastUnitCost } from "@/lib/product-cost-cache";

export type SizeRole = "FRAME" | "MATTRESS" | "WITH_MATTRESS";

const sizeSelect = {
  id: true,
  sku: true,
  sizeCm: true,
  sizeRole: true,
  retailPrice: true,
  cachedUnitCost: true,
  aliasSkus: true,
} as const;

export interface SizeRow {
  sizeCm: number;
  frame: { id: string; cost: number; price: number; linked: number } | null;
  mattress: { id: string; cost: number } | null;
  withMattress: { id: string; cost: number; price: number; linked: number } | null;
}

/** Sizes of a base product, each with its three variants' cost and price. */
export async function getSizes(baseId: string): Promise<SizeRow[]> {
  const rows = await prisma.product.findMany({
    where: { parentId: baseId, sizeRole: { not: null } },
    select: sizeSelect,
  });
  const bySize = new Map<number, SizeRow>();
  const costs = await Promise.all(rows.map(async (r) => (await fastUnitCost(r)).unitCost));
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r.sizeCm == null) continue;
    const row =
      bySize.get(r.sizeCm) ??
      ({ sizeCm: r.sizeCm, frame: null, mattress: null, withMattress: null } as SizeRow);
    const cost = costs[i];
    if (r.sizeRole === "FRAME")
      row.frame = { id: r.id, cost, price: r.retailPrice, linked: r.aliasSkus.length };
    else if (r.sizeRole === "MATTRESS") row.mattress = { id: r.id, cost };
    else if (r.sizeRole === "WITH_MATTRESS")
      row.withMattress = { id: r.id, cost, price: r.retailPrice, linked: r.aliasSkus.length };
    bySize.set(r.sizeCm, row);
  }
  return Array.from(bySize.values()).sort((a, b) => a.sizeCm - b.sizeCm);
}

/**
 * Adds a size to a base product: a FRAME variant (starts with a copy of the
 * base BOM), an empty MATTRESS variant, and a WITH_MATTRESS variant built
 * from the two, so its cost is always frame + mattress.
 */
export async function createSize(baseId: string, sizeCm: number): Promise<void> {
  if (!Number.isInteger(sizeCm) || sizeCm < 40 || sizeCm > 400)
    throw new HttpError(422, "Size must be a width in cm, e.g. 120");
  const base = await prisma.product.findUnique({ where: { id: baseId } });
  if (!base) throw new HttpError(404, "Product not found");
  if (base.parentId) throw new HttpError(422, "Open the base product to add sizes");
  const exists = await prisma.product.findFirst({
    where: { parentId: baseId, sizeCm, sizeRole: { not: null } },
    select: { id: true },
  });
  if (exists) throw new HttpError(409, `Size ${sizeCm} already exists`);

  const common = {
    name: base.name,
    category: base.category,
    widthCm: sizeCm,
    depthCm: base.depthCm,
    heightCm: base.heightCm,
    imageUrl: base.imageUrl,
    parentId: base.id,
    sizeCm,
  };
  const skuBase = `${base.sku}-S${sizeCm}`;

  await prisma.$transaction(async (tx) => {
    const frame = await tx.product.create({
      data: {
        ...common,
        sku: `${skuBase}-FRAME`,
        variantName: `${sizeCm} · without mattress`,
        sizeRole: "FRAME",
        retailPrice: base.retailPrice,
        wholesalePrice: base.wholesalePrice,
      },
    });
    const mattress = await tx.product.create({
      data: {
        ...common,
        sku: `${skuBase}-MATTRESS`,
        variantName: `${sizeCm} · mattress BOM`,
        sizeRole: "MATTRESS",
      },
    });
    const withMattress = await tx.product.create({
      data: {
        ...common,
        sku: `${skuBase}-WITH`,
        variantName: `${sizeCm} · with mattress`,
        sizeRole: "WITH_MATTRESS",
        retailPrice: base.retailPrice,
        wholesalePrice: base.wholesalePrice,
      },
    });
    await tx.productComposition.createMany({
      data: [
        { parentProductId: withMattress.id, childProductId: frame.id, quantity: 1 },
        { parentProductId: withMattress.id, childProductId: mattress.id, quantity: 1 },
      ],
    });

    // Start the frame from an existing bed size (or, for the first size, the
    // base BOM) so only the differences need editing.
    const template = await tx.product.findFirst({
      where: { parentId: base.id, sizeRole: "FRAME", id: { not: frame.id } },
      orderBy: { sizeCm: "asc" },
      select: { id: true },
    });
    const from = template?.id ?? base.id;
    const [sponges, fabrics, bulk, coils, manufacturing] = await Promise.all([
      tx.productSponge.findMany({ where: { productId: from } }),
      tx.productFabric.findMany({ where: { productId: from } }),
      tx.productBulkMaterial.findMany({ where: { productId: from } }),
      tx.productPocketCoil.findMany({ where: { productId: from } }),
      tx.manufacturingCost.findMany({ where: { productId: from } }),
    ]);
    const strip = <T extends { id: string; productId: string }>(rows: T[]) =>
      rows.map(({ id: _id, productId: _p, ...rest }) => ({ ...rest, productId: frame.id }));
    if (sponges.length) await tx.productSponge.createMany({ data: strip(sponges) });
    if (fabrics.length) await tx.productFabric.createMany({ data: strip(fabrics) });
    if (bulk.length) await tx.productBulkMaterial.createMany({ data: strip(bulk) });
    if (coils.length) await tx.productPocketCoil.createMany({ data: strip(coils) });
    if (manufacturing.length) await tx.manufacturingCost.createMany({ data: strip(manufacturing) });
  }, { timeout: 30_000 });
}

/** Parses size (cm) and with/without mattress from a Shopify variant. */
export function parseShopifyVariant(v: {
  title: string;
  sku: string | null;
  options: string[];
}): { sizeCm: number | null; withMattress: boolean | null } {
  const text = [v.title, ...v.options].join(" / ");
  const w = /W\s*(\d{2,3})/i.exec(text);
  let sizeCm = w ? Number(w[1]) : null;
  if (sizeCm == null && v.sku) {
    const seg = v.sku.split("-").find((s) => /^\d{2,3}$/.test(s));
    if (seg) sizeCm = Number(seg);
  }
  const parts = text.split("/").map((s) => s.trim().toLowerCase());
  let withMattress: boolean | null = null;
  if (parts.some((p) => p === "with" || p === "with mattress")) withMattress = true;
  else if (parts.some((p) => p === "without" || p === "without mattress")) withMattress = false;
  else if (v.sku) {
    const last = v.sku.split("-").pop()?.toUpperCase();
    if (last === "WM") withMattress = true;
    else if (last === "NM") withMattress = false;
  }
  return { sizeCm, withMattress };
}
