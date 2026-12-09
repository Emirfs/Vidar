# How is the memory graph laid out?

The Memory page can show every memory card as a graph, as Obsidian's graph shows notes. It opens on the
**List**, which searches and edits them one by one; choosing **Graph** is remembered in this browser
(`memoryNav.ts`). The count beside the switch is the same everywhere: cards in use, then replaced ones; the
graph's own "cards shown" follows its **Replaced cards** switch.

## 1. What the dots are

`buildGraph` (`apps/desktop/src/memoryGraphLayout.ts`) turns the cards the workspace state carries
(`WorkspaceState.memories`) into nodes and edges:

- every card is a dot, coloured by its kind (fact, decision, preference…), bigger the more often the agent
  read it (`uses`), with a ring when it is pinned;
- every tag is a small grey dot, linked to each card that carries it, so cards about one thing gather around
  their tag; a tag many cards share grows and keeps its name on screen;
- with **Conversations** on, the chat or run a card came from is a dot too; with **Replaced cards** on, a
  card a newer one replaced is shown faded, linked to it by a dashed line.

## 2. How it finds its shape

A small force simulation (`step`) moves the dots a little on every frame:

- every dot pushes every other one away, more strongly the closer they are;
- every line pulls its two ends towards a fixed length, like a spring;
- a weak pull keeps everything near the middle.

The moves shrink frame by frame ("heat"), so the graph settles and stops costing anything. A change to the
cards or the switches warms it up again, and dots already placed keep their place.

## 3. Using it

`MemoryGraph.tsx` draws on a canvas in the theme's colours. Drag a dot to move it, drag the background to
pan, scroll to zoom around the pointer; past a zoom level every card shows its first words. Hovering a dot
lights it and what it touches and fades the rest. Clicking a card opens it beside the graph (under it in a
narrow pane) with its text, source, how often it was read, its links and **Delete**. The search box fades
everything that does not match, comparing words the way the service does (Turkish ı and İ like i).
