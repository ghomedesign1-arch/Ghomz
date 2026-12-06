import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { HttpError, requireRole, withApi } from "@/lib/rbac";
import { invalidateProductCosts } from "@/lib/product-cost-cache";

async function loadVariants(baseId: string) {
  const base = await prisma.product.findUnique({
    where: { id: baseId },
    select: { id: true, parentId: true, sku: true, aliasSkus: true },
  });
  if (!base) throw new HttpError(404, "Product not found");
  if (base.parentId) throw new HttpError(422, "Open the base product to remove its variants");
  const variants = await prisma.product.findMany({
    // Old-style colour variants only; size variants (sizeRole set) stay.
    where: { parentId: baseId, sizeRole: null },
    select: {
      id: true,
      sku: true,
      aliasSkus: true,
      _count: {
        select: {
          sponges: true,
          fabrics: true,
          bulkMaterials: true,
          pocketCoils: true,
          manufacturing: true,
          productionLogs: true,
        },
      },
    },
  });
  return { base, variants };
}

/** GET — what removing the variants would touch (for the confirm dialog). */
export const GET = withApi(async (
  _req: NextRequest,
  { params }: { params: { id: string } },
) => {
  await requireRole("ADMIN");
  const { variants } = await loadVariants(params.id);
  const ownBom = variants.filter((v) => {
    const c = v._count;
    return c.sponges + c.fabrics + c.bulkMaterials + c.pocketCoils + c.manufacturing > 0;
  }).length;
  const productionLogs = variants.reduce((a, v) => a + v._count.productionLogs, 0);
  const usedAsPart = await prisma.productComposition.count({
    where: { childProductId: { in: variants.map((v) => v.id) } },
  });
  return NextResponse.json({ count: variants.length, ownBom, productionLogs, usedAsPart });
});

/**
 * POST — deletes every variant of this base product. Their SKUs become alias
 * SKUs of the base (so Shopify orders still match it), production history and
 * "used inside another product" links move to the base, then the variants
 * and their own BOM lines are deleted.
 */
export const POST = withApi(async (
  _req: NextRequest,
  { params }: { params: { id: string } },
) => {
  await requireRole("ADMIN");
  const { base, variants } = await loadVariants(params.id);
  if (variants.length === 0) return NextResponse.json({ removed: 0 });
  const variantIds = variants.map((v) => v.id);

  const aliases = new Set(base.aliasSkus);
  for (const v of variants) {
    aliases.add(v.sku);
    for (const a of v.aliasSkus) aliases.add(a);
  }
  aliases.delete(base.sku);

  await prisma.$transaction(async (tx) => {
    await tx.product.update({
      where: { id: base.id },
      data: { aliasSkus: Array.from(aliases) },
    });
    await tx.productionLog.updateMany({
      where: { productId: { in: variantIds } },
      data: { productId: base.id },
    });

    // Bundles that contain a variant now contain the base instead.
    const links = await tx.productComposition.findMany({
      where: { childProductId: { in: variantIds } },
    });
    for (const link of links) {
      const existing = await tx.productComposition.findUnique({
        where: {
          parentProductId_childProductId: {
            parentProductId: link.parentProductId,
            childProductId: base.id,
          },
        },
      });
      if (existing) {
        await tx.productComposition.update({
          where: { id: existing.id },
          data: { quantity: existing.quantity + link.quantity },
        });
        await tx.productComposition.delete({ where: { id: link.id } });
      } else {
        await tx.productComposition.update({
          where: { id: link.id },
          data: { childProductId: base.id },
        });
      }
    }

    // BOM lines, yields, manufacturing etc. cascade with the product.
    await tx.product.deleteMany({ where: { id: { in: variantIds } } });
  }, { timeout: 30_000 });

  await invalidateProductCosts([base.id]).catch(() => {});
  return NextResponse.json({ removed: variants.length });
});
