/**
 * Which places the sidebar's rail shows (Settings › Appearance › Places in the rail). Home, Crew, Boxes, Jira,
 * GitHub, Usage and Notes are on it by default; Field, Mail, Memory and Designs wait off it until the owner
 * turns them on. The choice is the look preference's `places` (a place not listed keeps its default), and a
 * place off the rail still opens from Ctrl+K and from links.
 */
import type { Look } from "@vidar/protocol";
import { msg } from "./i18n.tsx";

/** The places the setting lists, in the rail's order; the ids are the rail's (`App.tsx` `NAV_ITEMS`). */
export const RAIL_PLACES: readonly { id: string; label: string; ownerOnly?: true; offByDefault?: true }[] = [
  { id: "home", label: msg("Home") },
  { id: "crew", label: msg("Crew"), ownerOnly: true },
  { id: "devices", label: msg("Boxes"), ownerOnly: true },
  { id: "field", label: msg("Field"), ownerOnly: true, offByDefault: true },
  { id: "jira", label: msg("Jira"), ownerOnly: true },
  { id: "github", label: msg("GitHub"), ownerOnly: true },
  { id: "spend", label: msg("Usage") },
  { id: "mail", label: msg("Mail accounts"), ownerOnly: true, offByDefault: true },
  { id: "notebook", label: msg("Notes") },
  { id: "memory", label: msg("Memory"), offByDefault: true },
  { id: "designs", label: msg("Designs"), offByDefault: true },
];

/**
 * Whether a place's icon is on the rail: the owner's choice if he made one, else its default. `fallback` is
 * the place's own condition for its default (Field only once the field has records); a choice overrides it.
 */
export function onRail(id: string, places: Look["places"], fallback = true): boolean {
  const chosen = places[id];
  if (chosen !== undefined) return chosen;
  return fallback && !RAIL_PLACES.some((place) => place.id === id && place.offByDefault);
}
