/**
 * `bun run decisions [file]`: what the shadow decisions recorded (`decisions.jsonl` in the data folder, or
 * the file given) and what each threshold would have done against what really happened.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { decisionReport, parseRecords } from "@vidar/harness";
import { RECORDS_FILE } from "./decisions.ts";
import { dataDir } from "./paths.ts";

const file = process.argv[2] ?? join(dataDir(), RECORDS_FILE);
if (!existsSync(file)) {
  console.log(
    `No shadow decisions yet: ${file} does not exist. Set VIDAR_DECISIONS (see docs/learn) and restart.`,
  );
  process.exit(0);
}
console.log(decisionReport(parseRecords(readFileSync(file, "utf8"))));
