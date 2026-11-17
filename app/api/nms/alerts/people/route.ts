import { NextResponse } from "next/server";
import { requireNms } from "@/lib/nms/api";
import { prisma } from "@/lib/prisma";

/** GET /api/nms/alerts/people — active staff and how each can be reached (administrators, for alert rules). */
export async function GET() {
  const { session, response } = await requireNms("manage");
  if (!session) return response;
  const users = await prisma.user.findMany({
    where: { organizationId: session.organizationId, isActive: true },
    select: { id: true, displayName: true, role: true, email: true, phoneNumber: true, whatsappOptIn: true, nmsAlertPreference: { select: { email: true, telegram: true, whatsapp: true, telegramChatId: true, quietStart: true, quietEnd: true } } },
    orderBy: { displayName: "asc" },
  });
  return NextResponse.json(users.map((u) => {
    const p = u.nmsAlertPreference;
    return {
      id: u.id, displayName: u.displayName, role: u.role,
      reach: {
        email: (p?.email ?? true) && !!u.email,
        telegram: (p?.telegram ?? true) && !!p?.telegramChatId,
        whatsapp: !!p?.whatsapp && !!u.phoneNumber && u.whatsappOptIn,
      },
      quietHours: p?.quietStart && p?.quietEnd ? `${p.quietStart}–${p.quietEnd}` : null,
    };
  }));
}
