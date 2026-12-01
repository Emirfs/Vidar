import { afterEach, beforeEach, expect, test } from "bun:test";
import { OWNER_USER_ID } from "@cockpit/protocol";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import { COALESCE_MS, Designs, designCard, fixMessage, searchQuery } from "./designs.ts";
import type { Actor } from "./team.ts";

let db: ServiceDatabase;
let now: number;
let changes: number;
let designs: Designs;

const owner: Actor = { userId: OWNER_USER_ID, role: "owner", local: true };
const member: Actor = { userId: "ayse", role: "member", local: false };
const viewer: Actor = { userId: "veli", role: "viewer", local: false };
const json = (body: string) => `{"format":"solidcraft/75","name":"Part","features":[${body}]}`;

beforeEach(() => {
  db = openDatabase(":memory:");
  now = Date.parse("2026-11-30T10:00:00Z");
  changes = 0;
  designs = new Designs(
    db.designs,
    (userId) => (userId === OWNER_USER_ID ? "Emir" : userId),
    () => changes++,
    () => new Date(now),
  );
});

afterEach(() => db.close());

test("a new design is private and empty until the pane saves it", () => {
  const id = designs.create(owner, { name: " Sensor box ", chatId: "chat-1" });
  const design = designs.read(owner, id);
  expect(design).toMatchObject({ name: "Sensor box", sharing: "private", revision: 0, chatId: "chat-1" });
  expect(design.text).toBeUndefined();
  expect(design.revisions).toEqual([]);
  expect(changes).toBe(1);
  // Someone else cannot tell it apart from a missing design.
  expect(() => designs.read(member, id)).toThrow("This design no longer exists.");
  expect(designs.visibleTo(member)).toEqual([]);
});

test("saves are checked against the revision they started from", () => {
  const id = designs.create(owner, { name: "Bracket" });
  const first = designs.save(owner, { designId: id, baseRevision: 0, text: json("1"), source: "user" });
  expect(first.conflict).toBeUndefined();
  expect(first.design).toMatchObject({ revision: 1, text: json("1"), textRevision: 1 });
  expect(first.design.revisions[0]).toMatchObject({ revision: 1, source: "user", summary: "Edited by hand" });

  // A second window still on revision 0 gets the newer design back and writes nothing.
  const stale = designs.save(owner, { designId: id, baseRevision: 0, text: json("2"), source: "user" });
  expect(stale.conflict).toBe(true);
  expect(stale.design).toMatchObject({ revision: 1, text: json("1") });

  // The same JSON again is no new revision.
  const same = designs.save(owner, { designId: id, baseRevision: 1, text: json("1"), source: "user" });
  expect(same.design.revision).toBe(1);
});

test("quick hand edits by one person fold into one revision, the agent's steps never; numbers never go back", () => {
  const id = designs.create(owner, { name: "Lid" });
  designs.save(owner, { designId: id, baseRevision: 0, text: json("1"), source: "user" });
  now += 10_000;
  const folded = designs.save(owner, { designId: id, baseRevision: 1, text: json("2"), source: "user" });
  expect(folded.design.revision).toBe(2);
  expect(folded.design.revisions.map((r) => r.revision)).toEqual([2]);
  // Each of the agent's changes is a step of its own, and so is a hand edit long after.
  now += 1_000;
  designs.save(owner, { designId: id, baseRevision: 2, text: json("3"), source: "agent", summary: "Box" });
  now += 1_000;
  designs.save(owner, { designId: id, baseRevision: 3, text: json("4"), source: "agent", summary: "Fillet" });
  now += COALESCE_MS + 1;
  const later = designs.save(owner, { designId: id, baseRevision: 4, text: json("5"), source: "user" });
  expect(later.design.revisions.map((r) => [r.revision, r.source, r.summary])).toEqual([
    [5, "user", "Edited by hand"],
    [4, "agent", "Fillet"],
    [3, "agent", "Box"],
    [2, "user", "Edited by hand"],
  ]);
  // A stale window that still holds revision 1 is caught even though revision 1 was folded away.
  expect(
    designs.save(owner, { designId: id, baseRevision: 1, text: json("x"), source: "user" }).conflict,
  ).toBe(true);
});

test("restoring an older revision makes it the newest", () => {
  const id = designs.create(owner, { name: "Case" });
  designs.save(owner, { designId: id, baseRevision: 0, text: json("1"), source: "user" });
  now += COALESCE_MS + 1;
  designs.save(owner, { designId: id, baseRevision: 1, text: json("2"), source: "user" });
  const restored = designs.restore(owner, id, 1);
  expect(restored).toMatchObject({ revision: 3, text: json("1") });
  expect(restored.revisions[0]).toMatchObject({ source: "restore", summary: "Back to revision 1" });
  expect(designs.read(owner, id, 2).text).toBe(json("2"));
  expect(() => designs.restore(owner, id, 9)).toThrow("Revision 9 of this design no longer exists.");
});

test("a shared design is the team's: members edit it, viewers look, only its owner shares or deletes it", () => {
  const id = designs.create(member, { name: "Mount" });
  // Private: not even the computer's owner sees it.
  expect(designs.visibleTo(owner)).toEqual([]);
  expect(() => designs.set(owner, { designId: id, sharing: "team" })).toThrow();
  designs.set(member, { designId: id, sharing: "team", description: "Wall mount for the box" });
  expect(designs.visibleTo(owner)).toMatchObject([{ id, ownerName: "ayse", sharing: "team" }]);

  expect(
    designs.save(owner, { designId: id, baseRevision: 0, text: json("1"), source: "agent" }).design,
  ).toMatchObject({
    revision: 1,
  });
  expect(designs.read(viewer, id).revision).toBe(1);
  expect(() =>
    designs.save(viewer, { designId: id, baseRevision: 1, text: json("2"), source: "user" }),
  ).toThrow("You may look at this design but not change it.");
  expect(() => designs.set(owner, { designId: id, sharing: "private" })).toThrow(
    "Only the person who made this design can share it or make it private.",
  );
  expect(() => designs.delete(owner, id)).toThrow("Only the person who made this design can delete it.");
  designs.delete(member, id);
  expect(designs.visibleTo(member)).toEqual([]);
});

test("comments are pinned, answered and resolved; the design counts its open ones", () => {
  const id = designs.create(owner, { name: "Case" });
  designs.save(owner, { designId: id, baseRevision: 0, text: json("1"), source: "user" });
  const anchor = {
    point: [10, 0, 20] as [number, number, number],
    normal: [0, 0, 1] as [number, number, number],
    body: "Kutu",
    face: 3,
  };
  const first = designs.addComment(owner, { designId: id, anchor, text: " Make this wall 3 mm " });
  now += 1_000;
  const second = designs.addComment(owner, {
    designId: id,
    anchor: { point: [0, 0, 0] },
    text: "Make the hole bigger",
  });
  expect(designs.summary(owner, id)).toMatchObject({ openComments: 2 });

  designs.reply(owner, first, "Neden?", true);
  designs.resolve(owner, first, true, "Wall made 3 mm", true);
  const [resolved, open] = designs.comments(owner, id);
  expect(resolved).toMatchObject({
    id: first,
    text: "Make this wall 3 mm",
    revision: 1,
    anchor,
    status: "resolved",
    resolution: "Wall made 3 mm",
    resolvedByName: "Emir's agent",
    replies: [{ authorName: "Emir's agent", agent: true, text: "Neden?" }],
  });
  expect(open?.id).toBe(second);
  expect(designs.toFix(owner, id).map((c) => c.id)).toEqual([second]);
  expect(designs.summary(owner, id)).toMatchObject({ openComments: 1 });

  designs.resolve(owner, first, false);
  expect(designs.comments(owner, id)[0]).not.toHaveProperty("resolution");
  // Someone the design is not shared with cannot reach its comments.
  expect(() => designs.reply(member, first, "hi")).toThrow("This design no longer exists.");
});

test("a comment is deleted by who wrote it or who made the design", () => {
  const id = designs.create(member, { name: "Mount" });
  designs.set(member, { designId: id, sharing: "team" });
  const mine = designs.addComment(owner, { designId: id, anchor: { point: [0, 0, 0] }, text: "Mine" });
  const theirs = designs.addComment(member, { designId: id, anchor: { point: [1, 0, 0] }, text: "Theirs" });
  expect(() => designs.deleteComment(owner, theirs)).toThrow("Only who wrote this comment");
  // The design's maker deletes anyone's comment on it; the writer deletes their own.
  designs.deleteComment(member, mine);
  const again = designs.addComment(owner, { designId: id, anchor: { point: [2, 0, 0] }, text: "Again" });
  designs.deleteComment(owner, again);
  expect(designs.comments(member, id).map((c) => c.text)).toEqual(["Theirs"]);
});

test("a fix request names each comment, where it is pinned and what to do", () => {
  const id = designs.create(owner, { name: "Case" });
  designs.addComment(owner, {
    designId: id,
    anchor: { point: [10.123, 0, 20], normal: [0, 0, 1], body: "Kutu", face: 3 },
    text: "Make this wall 3 mm",
  });
  const text = fixMessage(designs.summary(owner, id), designs.toFix(owner, id));
  expect(text).toContain(`Please fix this comment on the design "Case" (design ${id}):`);
  expect(text).toContain(
    'Emir: "Make this wall 3 mm" (at (10.12, 0, 20) mm, on body "Kutu", face 3, normal (0, 0, 1))',
  );
  expect(text).toContain("resolve each comment with cad_comments");
});

const facts = {
  units: "mm",
  parameters: [{ name: "hole_pitch", expression: "58 mm", value: 58, comment: "mounting holes" }],
  bodies: [
    { name: "Kutu", size: [60, 40, 20] as [number, number, number], volumeMm3: 16595.8, areaMm2: 11686.1 },
  ],
  features: [
    { name: "Box1", type: "BoxFeature" },
    { name: "Shell1", type: "ShellFeature" },
  ],
};

test("a revision keeps what it measures, and the design's card says it", () => {
  const id = designs.create(owner, { name: "Sensör kutusu" });
  designs.set(owner, { designId: id, description: "Wall box for the ESP32 sensor board" });
  designs.save(owner, { designId: id, baseRevision: 0, text: json("1"), source: "agent", facts });
  expect(designs.read(owner, id).facts).toEqual(facts);
  now += COALESCE_MS + 1;
  designs.save(owner, { designId: id, baseRevision: 1, text: json("2"), source: "user" });
  expect(designs.read(owner, id).facts).toBeUndefined();
  // Going back brings what that revision measured.
  expect(designs.restore(owner, id, 1).facts).toEqual(facts);
  designs.addComment(owner, { designId: id, anchor: { point: [0, 0, 0] }, text: "Screw holes M3" });
  const card = designs.details(owner, id);
  expect(card).toContain('Design "Sensör kutusu"');
  expect(card).toContain("Wall box for the ESP32 sensor board");
  expect(card).toContain('Body "Kutu": 60 × 40 × 20 mm, volume 16.6 cm³, area 116.9 cm².');
  expect(card).toContain("Parameters: hole_pitch = 58 mm (mounting holes).");
  expect(card).toContain("Features: Box1 (Box), Shell1 (Shell).");
  expect(card).toContain('Open comments: Emir: "Screw holes M3".');
  expect(card).toContain("- revision 3: Back to revision 1");
});

test("recall finds a design by its words and endings, only for those who may open it", () => {
  const id = designs.create(member, { name: "Sensör kutusu" });
  designs.save(member, { designId: id, baseRevision: 0, text: json("1"), source: "agent", facts });
  designs.create(member, { name: "Lid" });
  // Private: its maker finds it, nobody else does.
  expect(designs.search(member, "sensör kutusunun montaj delikleri", 3).map((f) => f.design.id)).toEqual([
    id,
  ]);
  expect(designs.search(owner, "sensör kutusu", 3)).toEqual([]);
  designs.set(member, { designId: id, sharing: "team" });
  const [found] = designs.search(owner, "hole_pitch", 3);
  expect(found?.design).toMatchObject({ id, ownerName: "ayse", sharing: "team" });
  expect(found?.card).toContain("hole_pitch = 58 mm");
  // A deleted design is found no more.
  designs.delete(member, id);
  expect(designs.search(member, "sensör", 3)).toEqual([]);
  expect(designs.search(member, "   ", 3)).toEqual([]);
});

test("search words are matched by their start", () => {
  expect(searchQuery("Sensör kutusunun delikleri?")).toBe('"sensö"* OR "kutusu"* OR "delikl"*');
  expect(searchQuery("M3 box")).toBe('"m3"* OR "box"*');
  expect(searchQuery("!!")).toBeUndefined();
  expect(
    designCard(
      {
        id: "d",
        name: "X",
        description: "",
        sharing: "private",
        revision: 0,
        updatedAt: "2026-11-30T10:00:00.000Z",
        ownerName: "Emir",
      },
      undefined,
      [],
    ),
  ).toBe('Design "X" (id d) by Emir, private, revision 0, last changed 2026-11-30.');
});
