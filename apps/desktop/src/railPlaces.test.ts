import { expect, test } from "bun:test";
import { Look } from "@vidar/protocol";
import { onRail, RAIL_PLACES } from "./railPlaces.ts";

/** A look saved before Crisp and rail places existed (protocol 115 and older). */
const OLD_LOOK = {
  palette: "night",
  glass: 0.5,
  blur: 30,
  wallpaper: true,
  chatStyle: "reader",
  thinking: "fold",
  sidebar: "full",
  corners: 12,
};

test("a look saved before rail places reads as Crisp with the default rail", () => {
  const look = Look.parse(OLD_LOOK);
  expect(look.crisp).toBe(true);
  expect(RAIL_PLACES.filter((place) => onRail(place.id, look.places)).map((place) => place.id)).toEqual([
    "home",
    "crew",
    "devices",
    "jira",
    "github",
    "spend",
    "notebook",
  ]);
});

test("the owner's choice wins over a place's default and its own condition", () => {
  const places = { field: true, notebook: false };
  expect(onRail("field", places, false)).toBe(true);
  expect(onRail("notebook", places)).toBe(false);
  expect(onRail("field", {}, true)).toBe(false);
  expect(onRail("github", {}, true)).toBe(true);
  expect(onRail("crew", {}, false)).toBe(false);
});
