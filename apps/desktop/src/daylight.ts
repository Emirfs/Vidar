/**
 * The colour field follows the day, as the greeting does: `data-daypart` on the root is morning (5–12), day
 * (12–18), evening (18–24) or night (0–5), checked every ten minutes; `styles.css` lights the Bone field a
 * little warmer in the morning and evening and colder at night.
 */
export type Daypart = "morning" | "day" | "evening" | "night";

export function daypart(hour: number): Daypart {
  if (hour < 5) return "night";
  if (hour < 12) return "morning";
  if (hour < 18) return "day";
  return "evening";
}

export function installDaylight(root: HTMLElement = document.documentElement): () => void {
  const set = () => {
    root.dataset.daypart = daypart(new Date().getHours());
  };
  set();
  const timer = setInterval(set, 10 * 60 * 1000);
  return () => clearInterval(timer);
}
