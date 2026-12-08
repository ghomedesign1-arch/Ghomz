import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { HttpError, requireRole, withApi } from "@/lib/rbac";

/** PATCH { itemId: string | null } — link this product to a cutting-lists item. */
export const PATCH = withApi(async (
  req: NextRequest,
  { params }: { params: { id: string } },
) => {
  await requireRole("ADMIN", "MANAGER");
  const body = (await req.json().catch(() => ({}))) as { itemId?: unknown };
  const itemId = typeof body.itemId === "string" && body.itemId ? body.itemId : null;
  if (itemId) {
    const exists = await prisma.cuttingListItem.findUnique({ where: { id: itemId }, select: { id: true } });
    if (!exists) throw new HttpError(404, "Cutting list item not found");
  }
  await prisma.product.update({ where: { id: params.id }, data: { cuttingListItemId: itemId } });
  return NextResponse.json({ ok: true });
});
