/**
 * How the Ctrl+K palette (`CommandPalette.tsx`) orders and thins out what it lists: a typed query ranks
 * each command by its title and its thing's name, and a command whose target is listed already is left out.
 */

/** `text` as a literal piece of a regular expression. */
const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * How well a command matches the typed `needle` (lower case), lower first: the title or the thing's name
 * exactly, then starting with it, then a word starting with it, then anywhere inside. Undefined: no match.
 */
export function rank(command: { title: string; name?: string }, needle: string): number | undefined {
  const title = command.title.toLowerCase();
  const name = command.name?.toLowerCase();
  if (title === needle || name === needle) return 0;
  if (title.startsWith(needle) || name?.startsWith(needle)) return 1;
  if (new RegExp(`(^|[^\\p{L}\\p{N}])${literal(needle)}`, "u").test(title)) return 2;
  return title.includes(needle) ? 3 : undefined;
}

/** The commands, each target once: the first listed wins (an open tab before opening it again). */
export function unique<T extends { id: string; target?: string }>(commands: readonly T[]): T[] {
  const seen = new Set<string>();
  return commands.filter((command) => {
    const key = command.target ?? command.id;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
