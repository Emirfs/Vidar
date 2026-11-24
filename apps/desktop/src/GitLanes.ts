/**
 * The lanes of the commit graph, like `git log --graph` but drawn: each loaded commit gets a column and
 * the line pieces that pass through its row. Commits must come children first (`--date-order`); a page
 * loaded later only extends the lanes, so the whole list is laid out again in one pass.
 */

/** One line piece in a row: in the top half it runs into the row's node (or past it), in the bottom out. */
export interface LaneSegment {
  half: "top" | "bottom";
  from: number;
  to: number;
  color: number;
}

export interface GraphRow {
  column: number;
  color: number;
  segments: LaneSegment[];
}

export function graphRows(commits: readonly { id: string; parents: readonly string[] }[]): GraphRow[] {
  /** The commit each lane waits for next. */
  const lanes: (string | undefined)[] = [];
  const colors: number[] = [];
  let nextColor = 0;
  const free = () => {
    const index = lanes.indexOf(undefined);
    return index < 0 ? lanes.length : index;
  };
  return commits.map((commit) => {
    const segments: LaneSegment[] = [];
    let column = lanes.indexOf(commit.id);
    // A branch tip nobody waited for starts a lane here, with nothing above it.
    const tip = column < 0;
    if (tip) {
      column = free();
      colors[column] = nextColor++;
    }
    const color = colors[column] ?? 0;
    lanes.forEach((id, index) => {
      if (id === undefined) return;
      const into = id === commit.id;
      segments.push({ half: "top", from: index, to: into ? column : index, color: colors[index] ?? 0 });
      // Every lane that waited for this commit ends here; the commit's own lane goes on to its parent.
      if (into) lanes[index] = undefined;
      else segments.push({ half: "bottom", from: index, to: index, color: colors[index] ?? 0 });
    });
    const [first, ...others] = commit.parents;
    if (first !== undefined) {
      const waiting = lanes.indexOf(first);
      if (waiting >= 0) {
        // The branch keeps its own color until it joins the lane that goes on.
        segments.push({ half: "bottom", from: column, to: waiting, color });
      } else {
        lanes[column] = first;
        colors[column] = color;
        segments.push({ half: "bottom", from: column, to: column, color });
      }
    }
    for (const parent of others) {
      let lane = lanes.indexOf(parent);
      if (lane < 0) {
        lane = free();
        lanes[lane] = parent;
        colors[lane] = nextColor++;
      }
      segments.push({ half: "bottom", from: column, to: lane, color: colors[lane] ?? 0 });
    }
    while (lanes.length > 0 && lanes.at(-1) === undefined) lanes.pop();
    return { column, color, segments };
  });
}
