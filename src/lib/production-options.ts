import { prisma } from "./prisma";
import { fastUnitCost } from "./product-cost-cache";
import { unitsPerBlock } from "./costing";
import type { ProductionRunOption } from "@/components/dialogs/production-run-dialog";

/**
 * Production-run / pricing options for every product (or just `onlyIds`).
 *
 * Loads all products and their BOM lines in one query and takes unit cost
 * from the saved cost cache. Products never costed before are resolved live
 * once and saved, so later loads stay fast. (It used to run a full BOM walk
 * per product, one after another — ~8 queries × every product.)
 */
export async function getProductionRunOptions(
  onlyIds?: string[],
): Promise<ProductionRunOption[]> {
  let products;
  try {
    products = await prisma.product.findMany({
      where: onlyIds ? { id: { in: onlyIds } } : undefined,
      orderBy: { name: "asc" },
      include: {
        sponges: { include: { sponge: true } },
        fabrics: { include: { fabric: true } },
        bulkMaterials: { include: { bulkMaterial: true } },
      },
    });
  } catch (e) {
    console.error("[production-options] DB read failed:", e);
    return [];
  }

  const results: ProductionRunOption[] = [];
  for (const product of products) {
    let unitCost = 0;
    try {
      unitCost = (await fastUnitCost(product)).unitCost;
    } catch (e) {
      console.error(`[production-options] cost failed for ${product.name}:`, e);
    }

    const constraints: ProductionRunOption["constraints"] = [];
    for (const ps of product.sponges) {
      const cut = {
        cutWidthCm: ps.cutWidthCm,
        cutDepthCm: ps.cutDepthCm,
        cutHeightCm: ps.cutHeightCm,
        cuts: ps.cuts,
      };
      const unitsFit = unitsPerBlock({ block: ps.sponge, cuts: [cut] });
      constraints.push({
        label: `Sponge · ${ps.sponge.name}`,
        need: unitsFit > 0 ? `1 block / ${unitsFit} units` : "N/A",
        have: `${ps.sponge.stockBlocks} blocks`,
        ok: ps.sponge.stockBlocks >= 1,
      });
    }
    for (const pf of product.fabrics) {
      constraints.push({
        label: `Fabric · ${pf.fabric.name}`,
        need: `${pf.meters.toFixed(1)} m / unit`,
        have: `${pf.fabric.stockMeters.toFixed(1)} m`,
        ok: pf.fabric.stockMeters >= pf.meters,
      });
    }
    for (const pb of product.bulkMaterials) {
      constraints.push({
        label: `${pb.bulkMaterial.kind} · ${pb.bulkMaterial.name}`,
        need: `${pb.grams.toFixed(0)} g / unit`,
        have: `${pb.bulkMaterial.stockKg.toFixed(2)} kg`,
        ok: pb.bulkMaterial.stockKg * 1000 >= pb.grams,
      });
    }

    // Fabric cost breakdown — needed so dialog can swap fabric and recalculate
    const fabricLines = product.fabrics.map((pf) => ({
      fabricId: pf.fabric.id,
      fabricName: pf.fabric.name,
      meters: pf.meters,
      defaultCostPerMeter: pf.fabric.costPerMeter,
    }));
    const fabricCostTotal = fabricLines.reduce(
      (a, fl) => a + fl.meters * fl.defaultCostPerMeter,
      0,
    );

    results.push({
      id: product.id,
      sku: product.sku,
      name: product.name,
      unitCost,
      retailPrice: product.retailPrice,
      wholesalePrice: product.wholesalePrice,
      maxFeasible: Number.MAX_SAFE_INTEGER,
      constraints,
      fabricLines,
      nonFabricCost: unitCost - fabricCostTotal,
    });
  }
  return results;
}
