# How is a broken layout put back?

Your tabs and panes are one `Layout` the service keeps for you (see "How do tabs and panes work?"). A
wrong drag, a closed tab or a stale window can leave it in a shape you did not want. cockpit keeps two
kinds of copies so you can go back: **snapshots**, which it takes by itself, and **saved layouts**
(templates), which you name.

## Snapshots: the last ten layouts
`Layouts` in `apps/service/src/layouts.ts` sits behind `layout_set`. When a window sends a layout that is
different from the current one, the service first copies the current one into a ring of snapshots, newest
first, at most `MAX_SNAPSHOTS` (10). Dragging a split sends many layouts in a row, so a copy is taken only
when the newest snapshot is older than `SNAPSHOT_EVERY_MS` (five minutes): the ring holds layouts minutes
apart, not ten versions of one drag.

Two moments always take a snapshot, whatever the clock says: applying a saved layout and restoring a
snapshot. Restoring keeps the chosen snapshot in the ring and puts the layout it replaces in front, so a
restore can itself be undone from the same list, and the restored layout is still there if the next few
changes come before the five minutes are up.

## Saved layouts: your own names
"Save current layout" (Settings › Workspace, or type a name in Ctrl+K) sends `layout_template_save`; the
service stores a copy under that name, replacing one with the same name. `layout_template_apply` makes
it your layout. **Export** asks the service for the template (`layout_template_export`); it answers this
window only with a `layout_template` message, and the store (`apps/desktop/src/store.tsx`) downloads it as
a `.cockpit-layout.json` file. **Import** reads such a file in the browser, checks it against the same
`Layout` schema the service uses, and sends it with `layout_template_save`, so a file that is not a layout
never reaches the service.

## Where they live
In the `ui_state` table next to the layout itself, one JSON value per user: `layout_templates` and
`layout_snapshots` for the owner, the same keys with `:<user id>` added for everyone else. Each person on the team
has their own; nobody's layout, template or snapshot is visible to anyone else, and they are deleted with
the person.
