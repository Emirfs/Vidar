# Who can read a project message?

Only the sender and the recipients the sender chose, provided that each of them is still a member of that project's room.

`apps/service/src/rooms.ts` stores data in three tables:

- `room_members` lists each project's members. The owner is added by a trigger when the project is created and cannot be removed. Only the owner can add or remove other members, and only from the service computer (`room_membership` in `apps/service/src/team.ts`).
- `room_posts` stores each post's text, kind (`message`, `note`, `result` or `task`) and optional task id. The `(project, sender)` key references the sender's membership.
- `room_delivery` has one row for each person who may read a post: the sender and every chosen recipient. Each row references both the post and that person's membership.

A post is never sent to the whole project. `send` runs in one transaction. It checks that the sender and every recipient are members, rejects duplicate recipients and self-addressed posts, then writes the post and its delivery rows. `read` joins the reader's own delivery rows with posts and returns pages of 30.

Revocation uses foreign keys. When a member is removed, `ON DELETE CASCADE` deletes their delivery rows and the posts they wrote. Deleting those posts also deletes their delivery rows for other people. Rejoining creates a new membership, but deleted deliveries are not restored. Deleting a user or a project cascades in the same way.

Post text never enters the broadcast workspace state. After a change, the service increases `team.roomRevision` only in the state sent to affected users. Their app sees the new revision and asks again with `room_read`, which repeats the membership check.

A `task` post links to an existing board task. The server accepts the link only when that task's folder belongs to the same project. Opening the link uses the ordinary board rules for who can change the task.
