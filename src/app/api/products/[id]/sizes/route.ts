import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { HttpError, requireRole, withApi } from "@/lib/rbac";
import { createSize, getSizes } from "@/lib/product-sizes";
import { invalidateProductCosts } from "@/lib/product-cost-cache";

// Shopify can take several seconds to answer; don't cut the request off.
export const maxDuration = 60;

/** GET — sizes of this base product with cost and price per size. */
export const GET = withApi(async (
  _req: NextRequest,
  { params }: { params: { id: string } },
) => {
  await requireRole("ADMIN", "MANAGER");
  return NextResponse.json({ sizes: await getSizes(params.id) });
});

/** POST { sizeCm } — add a size (frame + mattress + with-mattress variants). */
export const POST = withApi(async (
  req: NextRequest,
  { params }: { params: { id: string } },
) => {
  await requireRole("ADMIN", "MANAGER");
  const body = (await req.json().catch(() => ({}))) as { sizeCm?: unknown };
  await createSize(params.id, Number(body.sizeCm));
  return NextResponse.json({ sizes: await getSizes(params.id) }, { status: 201 });
});

/** PATCH { variantId, retailPrice } — set one size price; { mattressOnly } — sold only with mattress. */
export const PATCH = withApi(async (
  req: NextRequest,
  { params }: { params: { id: string } },
) => {
  await requireRole("ADMIN", "MANAGER");
  const body = (await req.json().catch(() => ({}))) as {
    variantId?: unknown;
    retailPrice?: unknown;
    mattressOnly?: unknown;
  };
  if (typeof body.mattressOnly === "boolean") {
    await prisma.product.update({
      where: { id: params.id },
      data: { mattressOnly: body.mattressOnly },
    });
    return NextResponse.json({ mattressOnly: body.mattressOnly });
  }
  const price = Number(body.retailPrice);
  if (typeof body.variantId !== "string" || !Number.isFinite(price) || price < 0)
    throw new HttpError(422, "variantId and a price ≥ 0 are required");
  const variant = await prisma.product.findFirst({
    where: { id: body.variantId, parentId: params.id, sizeRole: { not: null } },
    select: { id: true },
  });
  if (!variant) throw new HttpError(404, "Size variant not found");
  await prisma.product.update({
    where: { id: variant.id },
    data: { retailPrice: Math.round(price * 100) / 100 },
  });
  await invalidateProductCosts([variant.id]).catch(() => {});
  return NextResponse.json({ sizes: await getSizes(params.id) });
});
