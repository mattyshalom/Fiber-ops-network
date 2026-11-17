/**
 * Organization scoping for P5 queries (docs/p5-advanced-operations.md §8.1).
 *
 * The organization always comes from the authenticated session — never from
 * the request body, query string or an environment default — so a caller can
 * only ever read or write rows belonging to their own organization.
 *
 *   const { session, response } = await requireSession();
 *   if (response || !session) return response;
 *   prisma.customer.findMany({ where: withOrgScope(session, { status: "ACTIVE" }) });
 */

export type OrgScopedSession = { organizationId: string };

/**
 * Add the session's organizationId to a Prisma `where` clause. Any
 * organizationId already present in `where` is overwritten, so a value that
 * leaked in from user input cannot widen the scope.
 */
export function withOrgScope<W extends object>(session: OrgScopedSession, where?: W): W & { organizationId: string } {
  if (!session?.organizationId) throw new Error("withOrgScope requires an authenticated session with an organizationId.");
  return { ...(where ?? ({} as W)), organizationId: session.organizationId };
}
