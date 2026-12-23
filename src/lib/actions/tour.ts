"use server";

import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { requireUser } from "@/lib/guard";

// Marks the first-run welcome tour as seen for the current user (§144), so it
// does not auto-open again. Called when the user finishes or skips the tour.
// Idempotent: safe to call again (e.g. after relaunching the tour from Ajuda).
export async function markWelcomeTourSeen(): Promise<void> {
  const user = await requireUser();
  await db.update(users).set({ welcomeTourSeen: true }).where(eq(users.id, user.id));
}
