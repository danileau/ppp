import "server-only";

import { db } from "@/lib/db";
import { instanceSlicer } from "@/lib/settings";
import { slicerFor, type SlicerChoice } from "@/lib/slicers";

/**
 * The slicer one person's ticket pages name (#102): theirs from /me, else the
 * instance's default, else PrusaSlicer. Read per request, like the settings
 * it falls back to, so a choice saved on /me applies on the next page.
 */
export async function slicerOf(userId: string): Promise<SlicerChoice> {
  const [row, instance] = await Promise.all([
    db.user.findUnique({ where: { id: userId }, select: { preferredSlicer: true } }),
    instanceSlicer(),
  ]);
  return slicerFor(row?.preferredSlicer, instance);
}
