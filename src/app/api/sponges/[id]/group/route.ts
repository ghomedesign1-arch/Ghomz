import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { HttpError, requireRole, withApi } from "@/lib/rbac";

/** PATCH { group } — put a sponge block in a display group ("" removes it). */
export const PATCH = withApi(async (req: NextRequest, { params }: { params: { id: string } }) => {
  await requireRole("ADMIN", "MANAGER", "PRODUCTION");
  const body = (await req.json().catch(() => ({}))) as { group?: unknown };
  if (typeof body.group !== "string") throw new HttpError(422, "group is required");
  const group = body.group.trim().slice(0, 60) || null;
  await prisma.sponge.update({ where: { id: params.id }, data: { groupName: group } });
  return NextResponse.json({ group });
});
