import type { Database } from "bun:sqlite";
import { OWNER_USER_ID, type RoomPage, type RoomPost, type RoomSend } from "@cockpit/protocol";
import { RequestError } from "./runs.ts";

export const ROOM_MIGRATION = `CREATE TABLE room_members(project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,PRIMARY KEY(project_id,user_id));
INSERT INTO room_members SELECT id,'owner' FROM projects;
CREATE TRIGGER room_owner AFTER INSERT ON projects BEGIN INSERT INTO room_members VALUES(new.id,'owner'); END;
CREATE TABLE room_posts(seq INTEGER PRIMARY KEY AUTOINCREMENT,project_id TEXT NOT NULL,sender TEXT NOT NULL,kind TEXT NOT NULL,text TEXT NOT NULL,task_id TEXT,at TEXT NOT NULL,UNIQUE(project_id,seq),FOREIGN KEY(project_id,sender) REFERENCES room_members(project_id,user_id) ON DELETE CASCADE);
CREATE TABLE room_delivery(project_id TEXT NOT NULL,seq INTEGER NOT NULL,user_id TEXT NOT NULL,PRIMARY KEY(project_id,user_id,seq),FOREIGN KEY(project_id,user_id) REFERENCES room_members(project_id,user_id) ON DELETE CASCADE,FOREIGN KEY(project_id,seq) REFERENCES room_posts(project_id,seq) ON DELETE CASCADE);
CREATE INDEX room_audience ON room_delivery(project_id,seq,user_id);`;

export interface ProjectRooms {
  members(project: string): string[];
  membership(project: string, user: string, join: boolean): void;
  read(project: string, user: string, before?: number): RoomPage;
  send(sender: string, post: RoomSend): void;
  retract(project: string, user: string, seq: number): string[];
}
export function projectRooms(db: Database): ProjectRooms {
  const members = db.query<{ user_id: string }, [string]>(
    "SELECT user_id FROM room_members WHERE project_id=? ORDER BY user_id",
  );
  const member = db.query("SELECT 1 FROM room_members WHERE project_id=? AND user_id=?");
  const grant = db.query("INSERT OR IGNORE INTO room_members VALUES(?,?)");
  const revoke = db.query("DELETE FROM room_members WHERE project_id=? AND user_id=?");
  const add = db.query("INSERT INTO room_posts(project_id,sender,kind,text,task_id,at) VALUES(?,?,?,?,?,?)");
  const deliver = db.query("INSERT INTO room_delivery VALUES(?,?,?)");
  const retract = db.query("DELETE FROM room_posts WHERE project_id=? AND seq=? AND sender=?");
  const list = db.query<
    {
      seq: number;
      sender: string;
      kind: RoomPost["kind"];
      text: string;
      task_id: string | null;
      at: string;
      recipients: string;
    },
    [string, string, number]
  >(
    `SELECT p.*, (SELECT json_group_array(user_id) FROM (SELECT user_id FROM room_delivery r WHERE r.project_id=p.project_id AND r.seq=p.seq AND r.user_id<>p.sender ORDER BY user_id)) recipients FROM room_delivery d JOIN room_posts p ON p.seq=d.seq WHERE d.project_id=? AND d.user_id=? AND d.seq<? ORDER BY d.seq DESC LIMIT 31`,
  );
  const audience = db.query<{ user_id: string }, [string, number]>(
    "SELECT user_id FROM room_delivery WHERE project_id=? AND seq=?",
  );
  function requireMember(
    project: string,
    user: string,
    message = "You are not a member of this project room.",
  ) {
    if (!member.get(project, user)) throw new RequestError(message);
  }
  return {
    members: (project: string) => members.all(project).map((r) => r.user_id),
    membership(project: string, user: string, join: boolean) {
      if (user === OWNER_USER_ID) throw new RequestError("The room owner cannot be removed.");
      if (join) grant.run(project, user);
      else revoke.run(project, user);
    },
    read(project: string, user: string, before = Number.MAX_SAFE_INTEGER): RoomPage {
      requireMember(project, user);
      const rows = list.all(project, user, before);
      return {
        members: members.all(project).map((r) => r.user_id),
        more: rows.length > 30,
        posts: rows.slice(0, 30).map((r) => ({
          seq: r.seq,
          sender: r.sender,
          recipients: JSON.parse(r.recipients),
          kind: r.kind,
          text: r.text,
          at: r.at,
          ...(r.task_id ? { taskId: r.task_id } : {}),
        })),
      };
    },
    send: db.transaction((sender: string, post: RoomSend) => {
      requireMember(post.projectId, sender);
      const unique = new Set(post.recipients);
      if (unique.size !== post.recipients.length || unique.has(sender))
        throw new RequestError("Choose distinct recipients other than yourself.");
      for (const user of unique)
        requireMember(post.projectId, user, "Every recipient must be a member of this project room.");
      const inserted = add.run(
        post.projectId,
        sender,
        post.kind,
        post.text,
        post.taskId ?? null,
        new Date().toISOString(),
      );
      for (const user of [sender, ...unique]) deliver.run(post.projectId, inserted.lastInsertRowid, user);
    }),
    retract: db.transaction((project: string, user: string, seq: number) => {
      requireMember(project, user);
      const ids = audience.all(project, seq).map((r) => r.user_id);
      if (!retract.run(project, seq, user).changes)
        throw new RequestError("Only the sender can withdraw an available message.");
      return ids;
    }),
  };
}
