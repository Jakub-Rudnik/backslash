import { projectMembers, user, type Db, type ProjectRole } from "@backslash/db";
import type { Connection, Hocuspocus } from "@hocuspocus/server";
import { and, eq } from "drizzle-orm";

export type ConnectionContext = { userId: string; role: ProjectRole };

export function accessReconciler(db: Db, hocuspocus: Hocuspocus<ConnectionContext>) {
  async function roles(projectId: string) {
    const rows = await db
      .select({ userId: projectMembers.userId, role: projectMembers.role })
      .from(projectMembers)
      .innerJoin(user, eq(user.id, projectMembers.userId))
      .where(and(eq(projectMembers.projectId, projectId), eq(user.banned, false)));
    return new Map(rows.map((r) => [r.userId, r.role]));
  }

  function closeIfStale(
    connection: Connection<ConnectionContext>,
    current: Map<string, ProjectRole>,
  ) {
    const { userId, role } = connection.context;
    if (current.get(userId) !== role) connection.webSocket.close(4403, "Access changed");
  }

  async function reconcile(projectId?: string) {
    const names = projectId ? [projectId] : [...hocuspocus.documents.keys()];
    for (const name of names) {
      const document = hocuspocus.documents.get(name);
      if (!document || document.connections.size === 0) continue;
      const current = await roles(name);
      document.connections.forEach((_clients, connection) => closeIfStale(connection, current));
    }
  }

  async function verify(connection: Connection<ConnectionContext>, projectId: string) {
    closeIfStale(connection, await roles(projectId));
  }

  return { reconcile, verify };
}
