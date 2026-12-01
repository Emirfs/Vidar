import { expect, test } from "bun:test";
import { designFacts as factsOf } from "@cockpit/protocol";
import { anchorOf, hostReply } from "./cadBridge.ts";

test("only the host page's own messages are taken", () => {
  expect(hostReply({ cockpitCad: 1, event: "ready" })).toEqual({ cockpitCad: 1, event: "ready" });
  expect(hostReply({ cockpitCad: 1, id: 3, ok: true, result: { revision: 4 } })).toMatchObject({ id: 3 });
  expect(hostReply({ cockpitCad: 2, event: "ready" })).toBeUndefined();
  expect(hostReply({ cockpitCad: 1, event: "gone" })).toBeUndefined();
  expect(hostReply({ cockpitCad: 1, id: "3" })).toBeUndefined();
  expect(hostReply("ready")).toBeUndefined();
  expect(hostReply(null)).toBeUndefined();
});

test("a pick's first hit becomes the comment's anchor; a miss pins nothing", () => {
  expect(
    anchorOf({
      camera: {},
      frame: "window",
      hits: [
        { body: "Kutu", depth: 299, face: 0, normal: [0, 0, 1], pixel: [504, 438], point: [14.9, 10.03, 10] },
      ],
    }),
  ).toEqual({ point: [14.9, 10.03, 10], normal: [0, 0, 1], body: "Kutu", face: 0 });
  expect(anchorOf({ hits: [null] })).toBeUndefined();
  expect(anchorOf({ hits: [{ point: [1, 2] }] })).toBeUndefined();
  expect(anchorOf(undefined)).toBeUndefined();
});

test("what SolidCraft's inspection measures becomes the revision's facts", () => {
  const facts = factsOf({
    units: "mm",
    params: [{ name: "w", expression: "60 mm", value: 60, comment: "width" }, { name: "" }],
    bodies: [
      {
        name: "Kutu",
        area_mm2: 11686.10615680975,
        bbox: { max: [30, 20, 20.000000000000007], min: [-30, -20, -1.1e-16] },
        volume_mm3: 16595.787565803083,
      },
    ],
    timeline: [
      { id: 1, name: "Box1", type: "BoxFeature" },
      { id: 2, name: "Fillet1", type: "FilletFeature", error: "radius too large" },
    ],
  });
  expect(facts).toEqual({
    units: "mm",
    parameters: [{ name: "w", expression: "60 mm", value: 60, comment: "width" }],
    bodies: [{ name: "Kutu", size: [60, 40, 20], volumeMm3: 16595.788, areaMm2: 11686.106 }],
    features: [
      { name: "Box1", type: "BoxFeature" },
      { name: "Fillet1", type: "FilletFeature", error: "radius too large" },
    ],
  });
  expect(factsOf(undefined)).toEqual({ parameters: [], bodies: [], features: [] });
});
