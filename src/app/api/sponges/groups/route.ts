import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { HttpError, requireRole, withApi } from "@/lib/rbac";

/** PATCH { from, to } — rename a sponge group (moves every block in it). */
export const PATCH = withApi(async (req: NextRequest) => {
  await requireRole("ADMIN", "MANAGER", "PRODUCTION");
  const body = (await req.json().catch(() => ({}))) as { from?: unknown; to?: unknown };
  if (typeof body.from !== "string" || typeof body.to !== "string")
    throw new HttpError(422, "from and to are required");
  const to = body.to.trim().slice(0, 60);
  if (!to) throw new HttpError(422, "The new name can't be empty");
  const res = await prisma.sponge.updateMany({
    where: { groupName: body.from },
    data: { groupName: to },
  });
  return NextResponse.json({ renamed: res.count });
});
