import type { ChatChannel, ChatChannelKind } from "@prisma/client";
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/api";
import { hasModule } from "@/lib/modules";
import { prisma } from "@/lib/prisma";
import { isAdminRole } from "@/lib/roles";

/**
 * Who may read and write which chat channel.
 *  TEAM        everyone in the organization
 *  DEPARTMENT  users whose role is in channel.roles, and administrators
 *  GROUP       members only (administrators can see groups but must be members to post)
 *  DIRECT      the two people only
 */

export type ChatUser = { id: string; organizationId: string; role: string; name: string };

export async function requireChat() {
  const { session, response } = await requireSession();
  if (response || !session) return { response: response! };
  if (!(await hasModule(session.organizationId, "chat"))) return { response: NextResponse.json({ error: "Team chat is not enabled." }, { status: 404 }) };
  return { user: { id: session.id, organizationId: session.organizationId, role: session.role, name: session.name } as ChatUser };
}

/** Department channels every organization starts with. */
export const DEFAULT_CHANNELS: Array<{ kind: ChatChannelKind; name: string; description: string; roles: string[] }> = [
  { kind: "TEAM", name: "general", description: "Everyone in the organization.", roles: [] },
  { kind: "DEPARTMENT", name: "noc", description: "Network operations centre.", roles: ["NOC_ENGINEER"] },
  { kind: "DEPARTMENT", name: "field", description: "Field engineers and supervisors.", roles: ["ENGINEER", "FIELD_SUPERVISOR"] },
  { kind: "DEPARTMENT", name: "planning", description: "Network planning.", roles: ["NETWORK_PLANNER"] },
  { kind: "DEPARTMENT", name: "support", description: "Customer support.", roles: ["CUSTOMER_SUPPORT"] },
];

const ensured = new Set<string>();

/** Create the default channels once per organization (idempotent; cached per process). */
export async function ensureDefaultChannels(organizationId: string) {
  if (ensured.has(organizationId)) return;
  const existing = await prisma.chatChannel.findMany({ where: { organizationId, kind: { in: ["TEAM", "DEPARTMENT"] } }, select: { name: true } });
  const have = new Set(existing.map((c) => c.name));
  for (const channel of DEFAULT_CHANNELS) {
    if (!have.has(channel.name)) await prisma.chatChannel.create({ data: { organizationId, ...channel } });
  }
  ensured.add(organizationId);
}

export function canSeeChannel(channel: Pick<ChatChannel, "kind" | "roles" | "organizationId" | "archivedAt">, user: ChatUser, isMember: boolean) {
  if (channel.organizationId !== user.organizationId) return false;
  if (channel.kind === "TEAM") return true;
  if (channel.kind === "DEPARTMENT") return isAdminRole(user.role) || channel.roles.includes(user.role);
  // Administrators can open a group (to moderate it) but only members post; direct messages are private.
  if (channel.kind === "GROUP") return isMember || isAdminRole(user.role);
  return isMember;
}

/** Load a channel the user may use, or null (callers answer 404 so existence is not leaked). */
export async function loadChannel(channelId: string, user: ChatUser) {
  if (!/^[0-9a-f-]{36}$/i.test(channelId)) return null;
  const channel = await prisma.chatChannel.findFirst({ where: { id: channelId, organizationId: user.organizationId, archivedAt: null } });
  if (!channel) return null;
  const member = await prisma.chatMember.findUnique({ where: { channelId_userId: { channelId, userId: user.id } } });
  if (!canSeeChannel(channel, user, !!member)) return null;
  return { channel, member };
}

/** Everyone who can see a channel (for mentions and notifications). */
export async function channelAudience(channel: Pick<ChatChannel, "id" | "kind" | "roles" | "organizationId">) {
  if (channel.kind === "TEAM") return prisma.user.findMany({ where: { organizationId: channel.organizationId, isActive: true }, select: { id: true, displayName: true, role: true } });
  if (channel.kind === "DEPARTMENT") {
    return prisma.user.findMany({ where: { organizationId: channel.organizationId, isActive: true, role: { in: [...channel.roles, "ORG_ADMIN", "PLATFORM_ADMIN"] } }, select: { id: true, displayName: true, role: true } });
  }
  return prisma.user.findMany({ where: { organizationId: channel.organizationId, isActive: true, chatMemberships: { some: { channelId: channel.id } } }, select: { id: true, displayName: true, role: true } });
}
