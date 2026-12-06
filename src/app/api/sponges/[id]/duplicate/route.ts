import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { HttpError, requireRole, withApi } from "@/lib/rbac";

/**
 * POST — copy a sponge block (size, density, price, supplier, group) as a new
 * block named "… (copy)" with 0 stock. Cutting plans and usages aren't copied.
 */
export const POST = withApi(async (_req: NextRequest, { params }: { params: { id: string } }) => {
  await requireRole("ADMIN", "MANAGER");
  const src = await prisma.sponge.findUnique({ where: { id: params.id } });
  if (!src) throw new HttpError(404, "Sponge not found");
  const copy = await prisma.sponge.create({
    data: {
      name: `${src.name} (copy)`,
      density: src.density,
      hardness: src.hardness,
      color: src.color,
      widthCm: src.widthCm,
      depthCm: src.depthCm,
      heightCm: src.heightCm,
      pricePerDensity: src.pricePerDensity,
      unitCost: src.unitCost,
      wastePct: src.wastePct,
      supplierId: src.supplierId,
      manufactureDate: src.manufactureDate,
      notes: src.notes,
      imageUrl: src.imageUrl,
      groupName: src.groupName,
      stockBlocks: 0,
      reservedBlocks: 0,
    },
    select: { id: true, name: true },
  });
  return NextResponse.json(copy, { status: 201 });
});
