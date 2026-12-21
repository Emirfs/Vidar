/**
 * Which shell commands only read, and which are risky enough to ask about in every approval mode. Pure: the
 * text of a command and its shell in, a class and its reason out; nothing runs and nothing is looked up.
 *
 * `read` is given only when the whole command is understood: every part of a sequence or pipeline is a
 * command from the lists below, with arguments that keep it from writing, and nothing the shell could turn
 * into another command (subexpressions, script blocks, backticks, redirection to a file, splatting). Anything
 * else is `unknown`, and the approval mode decides as it did before. `risky` is found in the raw text instead,
 * so it errs towards asking: a pattern anywhere in the command counts, quoted or not.
 *
 * The rules (`command-rules.ts`) and the loop use this; a model's opinion never makes a command `read`.
 */

export type ShellKind = "powershell" | "sh";

/** `read`: changes nothing · `risky`: asks in every mode · `unknown`: the rules and the mode decide. */
export type CommandClass = "read" | "risky" | "unknown";

export interface CommandClassification {
  verdict: CommandClass;
  /** One line for the approval card and the event: why. */
  reason: string;
}

/** The shell the `shell` tool runs in on this computer (`shell.ts`). */
export function currentShell(): ShellKind {
  return process.platform === "win32" ? "powershell" : "sh";
}

/** One word of a command after quotes are taken off. */
export interface Word {
  text: string;
  /** sh only: a `$` expansion or a file pattern outside single quotes, so the shell may make it other words. */
  dynamic: boolean;
}

export type Parsed = { ok: true; segments: Word[][] } | { ok: false; reason: string };

const QUOTE_LOOKALIKES = /[\u2018\u2019\u201a\u201b\u201c\u201d\u201e\u201f]/;

/**
 * Splits a command into its simple commands (`;`, `&&`, `||`, `|`, line breaks) and their words. Refuses
 * (`ok: false`) everything it does not fully follow: a refused command is never `read`.
 */
export function parseCommand(command: string, shell: ShellKind): Parsed {
  const text = command.replace(/\r\n?/g, "\n");
  const refuse = (reason: string): Parsed => ({ ok: false, reason });
  // PowerShell takes curly quotes as quotes; nothing here follows them.
  if (QUOTE_LOOKALIKES.test(text)) return refuse("it has typographic quotes");
  if (text.includes("\0")) return refuse("it has a NUL character");
  const segments: Word[][] = [[]];
  let word = "";
  let inWord = false;
  let dynamic = false;
  const end = (): void => {
    if (inWord) segments[segments.length - 1]?.push({ text: word, dynamic });
    word = "";
    inWord = false;
    dynamic = false;
  };
  const next = (): void => {
    end();
    segments.push([]);
  };
  const ps = shell === "powershell";
  let i = 0;
  while (i < text.length) {
    const c = text[i] as string;
    const after = text[i + 1];
    if (c === "'") {
      // Literal in both shells; PowerShell doubles a quote inside.
      let j = i + 1;
      for (;;) {
        if (j >= text.length) return refuse("a quote is not closed");
        if (text[j] === "'") {
          if (ps && text[j + 1] === "'") {
            word += "'";
            j += 2;
            continue;
          }
          break;
        }
        word += text[j];
        j++;
      }
      inWord = true;
      i = j + 1;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      for (;;) {
        if (j >= text.length) return refuse("a quote is not closed");
        const d = text[j] as string;
        if (d === '"') {
          if (ps && text[j + 1] === '"') {
            word += '"';
            j += 2;
            continue;
          }
          break;
        }
        if (d === "`") return refuse("it has a backtick");
        if (d === "$") {
          if (text[j + 1] === "(" || text[j + 1] === "{") return refuse("it runs a subexpression");
          dynamic = true;
        }
        if (!ps && d === "\\" && j + 1 < text.length) {
          word += text[j + 1];
          j += 2;
          continue;
        }
        word += d;
        j++;
      }
      inWord = true;
      i = j + 1;
      continue;
    }
    if (c === " " || c === "\t") {
      end();
      i++;
      continue;
    }
    if (c === "\n" || c === ";") {
      next();
      i++;
      continue;
    }
    if (c === "#" && !inWord) {
      while (i < text.length && text[i] !== "\n") i++;
      continue;
    }
    if (c === "|") {
      next();
      i += after === "|" ? 2 : 1;
      continue;
    }
    if (c === "&") {
      if (after === "&") {
        next();
        i += 2;
        continue;
      }
      if (!ps && after === ">") {
        // sh `&>` / `&>>`: both streams to one target.
        const target = redirect(text, i + 1);
        if (target === undefined) return refuse("it writes output to a file");
        i = target;
        continue;
      }
      return refuse(ps ? "it uses the call operator &" : "it runs something in the background");
    }
    if (c === ">") {
      // A stream number or `*` right before `>` belongs to the redirection.
      if (inWord && !/^(?:[0-9]|\*)$/.test(word)) end();
      else {
        word = "";
        inWord = false;
        dynamic = false;
      }
      const target = redirect(text, i);
      if (target === undefined) return refuse("it writes output to a file");
      i = target;
      continue;
    }
    if (c === "<") return refuse("it redirects input");
    if (c === "(" || c === ")") return refuse("it has parentheses (a subexpression or a subshell)");
    if (c === "{" || c === "}") return refuse("it has a script block or braces");
    if (c === "`") return refuse("it has a backtick");
    if (c === "$") {
      if (after === "(" || after === "{") return refuse("it runs a subexpression");
      dynamic = true;
    }
    if (ps && c === "@" && !inWord) return refuse("it splats or builds an array");
    if (!ps && c === "\\") {
      if (after === "\n") {
        i += 2;
        continue;
      }
      if (after !== undefined) {
        word += after;
        inWord = true;
        i += 2;
        continue;
      }
    }
    if (!ps && (c === "*" || c === "?" || c === "[")) dynamic = true;
    word += c;
    inWord = true;
    i++;
  }
  end();
  const kept = segments.filter((segment) => segment.length > 0);
  if (kept.length === 0) return refuse("it is empty");
  for (const segment of kept)
    for (const w of segment) {
      if (ps && (w.text === "--%" || w.text.includes("::"))) return refuse("it calls .NET or stops parsing");
    }
  return { ok: true, segments: kept };
}

/**
 * At `>` (or `>>`) in `text`: the index after an allowed redirection (to the null device, or one stream into
 * another), else undefined.
 */
function redirect(text: string, at: number): number | undefined {
  let i = at + 1;
  if (text[i] === ">") i++;
  if (text[i] === "&") {
    // `2>&1`, `>&2`: one stream into another.
    const m = /^&[0-9]/.exec(text.slice(i));
    return m ? i + 2 : undefined;
  }
  while (text[i] === " " || text[i] === "\t") i++;
  const m = /^(?:\$null|\/dev\/null)(?=$|[\s;|&])/i.exec(text.slice(i));
  return m ? i + m[0].length : undefined;
}

// ---------------------------------------------------------------------------------------------------------
// Read-only commands

/** Undefined: these arguments keep the command read-only. Otherwise why not. */
type Check = (args: readonly Word[], shell: ShellKind) => string | undefined;

const always: Check = () => undefined;

/** sh may turn a `$` word or a file pattern into flags; for commands with flags that write, that is unknown. */
const fixedWords = (args: readonly Word[], shell: ShellKind): string | undefined =>
  shell === "sh" && args.some((a) => a.dynamic)
    ? "the shell expands a variable or file pattern there, so its words are not known before it runs"
    : undefined;

const flag = (a: Word): boolean => a.text.startsWith("-");
const lower = (a: Word): string => a.text.toLowerCase();

/** Refuses any argument that is, or starts with, one of `banned` (a flag with its value glued on included). */
function without(...banned: string[]): Check {
  return (args, shell) => {
    const fixed = fixedWords(args, shell);
    if (fixed) return fixed;
    for (const a of args) {
      const t = a.text;
      for (const b of banned)
        if (t === b || (b.startsWith("--") ? t.startsWith(`${b}=`) : false))
          return `${b} can write or run something`;
      // A short flag cluster such as `-rfo`: any banned short letter inside it.
      if (/^-[a-zA-Z]+$/.test(t))
        for (const b of banned)
          if (/^-[a-zA-Z]$/.test(b) && t.slice(1).includes(b.slice(1)))
            return `${b} can write or run something`;
    }
    return undefined;
  };
}

const positional = (args: readonly Word[]): Word[] => {
  const out: Word[] = [];
  let rest = false;
  for (const a of args) {
    if (rest) out.push(a);
    else if (a.text === "--") rest = true;
    else if (!flag(a)) out.push(a);
  }
  return out;
};

/** At most `n` operands: past them the command writes (`uniq in out`). */
const atMostOperands =
  (n: number, inner: Check = always): Check =>
  (args, shell) =>
    fixedWords(args, shell) ??
    (positional(args).length > n ? "an extra operand is a file it writes" : inner(args, shell));

/** No arguments at all, or only these exact ones. */
const only =
  (...allowed: string[]): Check =>
  (args) =>
    args.every((a) => allowed.includes(lower(a))) ? undefined : "only some of its forms just read";

/** Read-only `git` subcommands and what keeps each of them read-only. */
const GIT_BANNED = [
  "--output",
  "--ext-diff",
  "--upload-pack",
  "--receive-pack",
  "--exec",
  "--open-files-in-pager",
];

function gitListing(destructive: string[], listFlags: string[]): Check {
  return (args) => {
    for (const a of args) {
      const t = lower(a);
      if (destructive.includes(t) || destructive.some((d) => d.startsWith("--") && t.startsWith(`${d}=`)))
        return `${a.text} changes the repository`;
      if (/^-[a-z]+$/i.test(a.text) && a.text.length > 2)
        for (const d of destructive)
          if (/^-[a-zA-Z]$/.test(d) && a.text.includes(d.slice(1))) return `${d} changes the repository`;
    }
    const listing = args.some((a) => listFlags.some((f) => lower(a) === f || lower(a).startsWith(`${f}=`)));
    if (!listing && positional(args).length > 0) return "a name there creates or changes a ref";
    return undefined;
  };
}

const GIT: Record<string, Check> = {
  status: always,
  log: always,
  show: always,
  diff: always,
  blame: always,
  annotate: always,
  shortlog: always,
  describe: always,
  "rev-parse": always,
  "rev-list": always,
  "ls-files": always,
  "ls-tree": always,
  "cat-file": always,
  "merge-base": always,
  "name-rev": always,
  "show-ref": always,
  "for-each-ref": always,
  "count-objects": always,
  "check-ignore": always,
  "check-attr": always,
  whatchanged: always,
  grep: (args) => (args.some((a) => /^-O/.test(a.text)) ? "-O opens the matches in a program" : undefined),
  branch: gitListing(
    [
      "-d",
      "-D",
      "-m",
      "-M",
      "-c",
      "-C",
      "-f",
      "-u",
      "-t",
      "--delete",
      "--move",
      "--copy",
      "--force",
      "--set-upstream-to",
      "--unset-upstream",
      "--edit-description",
      "--track",
      "--no-track",
      "--create-reflog",
    ],
    [
      "-l",
      "--list",
      "--contains",
      "--no-contains",
      "--merged",
      "--no-merged",
      "--points-at",
      "--show-current",
    ],
  ),
  tag: gitListing(
    [
      "-d",
      "-a",
      "-s",
      "-f",
      "-m",
      "-F",
      "-u",
      "-e",
      "--delete",
      "--annotate",
      "--sign",
      "--force",
      "--message",
      "--file",
      "--local-user",
      "--edit",
      "--create-reflog",
    ],
    ["-l", "--list", "--contains", "--no-contains", "--merged", "--no-merged", "--points-at", "-n"],
  ),
  remote: (args) => {
    const [first, ...rest] = args.map(lower);
    if (first === undefined || first === "-v" || first === "--verbose")
      return rest.length === 0 ? undefined : "only listing remotes just reads";
    if (first === "show" || first === "get-url")
      return rest.some((r) => r.startsWith("-") && r !== "-n" && r !== "--all" && r !== "--push")
        ? "only listing remotes just reads"
        : undefined;
    return "only listing remotes just reads";
  },
  stash: (args) =>
    ["list", "show"].includes(args[0] ? lower(args[0]) : "")
      ? undefined
      : "only stash list and show just read",
  worktree: (args) => (args[0] && lower(args[0]) === "list" ? undefined : "only worktree list just reads"),
  reflog: (args) =>
    args.length === 0 || lower(args[0] as Word) === "show" || flag(args[0] as Word)
      ? undefined
      : "only reflog show just reads",
  notes: (args) =>
    ["list", "show"].includes(args[0] ? lower(args[0]) : "")
      ? undefined
      : "only notes list and show just read",
  submodule: (args) =>
    args[0] && lower(args[0]) === "status" ? undefined : "only submodule status just reads",
  config: (args) => {
    const flags = args.map(lower);
    const reads = flags.some(
      (f) =>
        f === "--get" ||
        f === "--get-all" ||
        f === "--get-regexp" ||
        f === "--list" ||
        f === "-l" ||
        f === "--get-urlmatch",
    );
    const writes = flags.some((f) =>
      [
        "--add",
        "--unset",
        "--unset-all",
        "--replace-all",
        "--rename-section",
        "--remove-section",
        "-e",
        "--edit",
      ].includes(f),
    );
    return reads && !writes ? undefined : "only reading a value just reads";
  },
  version: always,
};

const gitCheck: Check = (args, shell) => {
  const fixed = fixedWords(args, shell);
  if (fixed) return fixed;
  let i = 0;
  // Global options that only choose where and how it shows; `-c` and the like could run a program.
  while (i < args.length) {
    const t = (args[i] as Word).text;
    if (t === "--no-pager" || t === "-P" || t === "--no-optional-locks" || t === "--literal-pathspecs") i++;
    else if (t === "-C") i += 2;
    else break;
  }
  const sub = args[i];
  if (sub === undefined) return "git without a subcommand";
  if (flag(sub)) return `git ${sub.text} can change how git runs`;
  const check = GIT[sub.text];
  if (!check) return `git ${sub.text} is not a read-only subcommand`;
  const rest = args.slice(i + 1);
  for (const a of rest)
    for (const b of GIT_BANNED)
      if (a.text === b || a.text.startsWith(`${b}=`)) return `${b} can write or run something`;
  return check(rest, shell);
};

/** `gh` subcommands that only read. */
const GH: Record<string, readonly string[]> = {
  pr: ["view", "list", "status", "diff", "checks"],
  issue: ["view", "list", "status"],
  run: ["view", "list"],
  repo: ["view"],
  release: ["view", "list"],
  workflow: ["view", "list"],
  auth: ["status"],
  search: ["repos", "issues", "prs", "code", "commits"],
};

const ghCheck: Check = (args, shell) => {
  const fixed = fixedWords(args, shell);
  if (fixed) return fixed;
  const [group, action] = args.map(lower);
  if (group === "--version" || group === "version")
    return args.length === 1 ? undefined : "only gh --version just reads";
  return group !== undefined && action !== undefined && GH[group]?.includes(action)
    ? undefined
    : "only gh's view, list, status and diff commands just read";
};

/** A program asked only for its version. */
const versionOnly: Check = (args) =>
  args.length === 1 &&
  ["--version", "-v", "-V", "version", "-version", "--info"].includes((args[0] as Word).text)
    ? undefined
    : "only asking it for its version just reads";

const npmCheck: Check = (args, shell) => {
  if (versionOnly(args, shell) === undefined) return undefined;
  const sub = args[0] ? lower(args[0]) : "";
  return [
    "ls",
    "list",
    "ll",
    "la",
    "view",
    "info",
    "show",
    "outdated",
    "explain",
    "why",
    "root",
    "prefix",
  ].includes(sub)
    ? fixedWords(args, shell)
    : "only npm's listing commands just read";
};

/** Commands both shells read with, under the same name. */
const COMMON: Record<string, Check> = {
  cat: always,
  head: always,
  tail: always,
  wc: always,
  ls: always,
  dir: always,
  pwd: always,
  echo: always,
  cd: always,
  type: always,
  file: always,
  stat: always,
  du: always,
  df: always,
  whoami: always,
  uname: always,
  id: always,
  basename: always,
  dirname: always,
  realpath: always,
  readlink: always,
  which: always,
  grep: always,
  egrep: always,
  fgrep: always,
  findstr: always,
  cut: always,
  nl: always,
  cmp: always,
  md5sum: always,
  sha1sum: always,
  sha256sum: always,
  printenv: always,
  jq: always,
  tasklist: always,
  systeminfo: always,
  netstat: always,
  uptime: always,
  free: always,
  ps: always,
  diff: always,
  rg: without("--pre", "--pre-glob"),
  find: without("-exec", "-execdir", "-ok", "-okdir", "-delete", "-fprint", "-fprint0", "-fprintf", "-fls"),
  tree: without("-o"),
  sort: without("-o", "--output", "--compress-program"),
  uniq: atMostOperands(1),
  date: (args, shell) =>
    fixedWords(args, shell) ??
    (args.some((a) => a.text === "-s" || a.text.startsWith("--set") || (!flag(a) && !a.text.startsWith("+")))
      ? "it can set the clock"
      : undefined),
  hostname: only("-f", "-s", "-i", "-I", "-d", "--fqdn", "--short"),
  env: only(),
  ipconfig: only("/all"),
  git: gitCheck,
  gh: ghCheck,
  npm: npmCheck,
  node: versionOnly,
  bun: versionOnly,
  deno: versionOnly,
  python: versionOnly,
  python3: versionOnly,
  py: versionOnly,
  pip: versionOnly,
  cargo: versionOnly,
  rustc: versionOnly,
  go: versionOnly,
  dotnet: versionOnly,
  java: versionOnly,
  tsc: versionOnly,
  pnpm: versionOnly,
  yarn: versionOnly,
  "idf.py": versionOnly,
  esptool: versionOnly,
};

/** PowerShell's own cmdlets and their default aliases that only read (no script block, see `parseCommand`). */
const POWERSHELL: Record<string, Check> = {
  ...COMMON,
  // In PowerShell these names are aliases of cmdlets that only read or format.
  sort: always,
  diff: always,
  ls: always,
  dir: always,
  type: always,
  "get-childitem": always,
  gci: always,
  "get-content": always,
  gc: always,
  "get-location": always,
  gl: always,
  "get-item": always,
  gi: always,
  "get-itemproperty": always,
  gp: always,
  "get-itempropertyvalue": always,
  gpv: always,
  "test-path": always,
  "resolve-path": always,
  rvpa: always,
  "split-path": always,
  "join-path": always,
  "select-string": always,
  sls: always,
  "select-object": always,
  select: always,
  "where-object": always,
  where: always,
  "?": always,
  "sort-object": always,
  "measure-object": always,
  measure: always,
  "format-table": always,
  ft: always,
  "format-list": always,
  fl: always,
  "format-wide": always,
  fw: always,
  "out-string": always,
  "out-null": always,
  "out-host": always,
  "write-output": always,
  write: always,
  "write-host": always,
  "get-command": always,
  gcm: always,
  "get-process": always,
  gps: always,
  "get-service": always,
  gsv: always,
  "get-date": always,
  "get-filehash": always,
  "get-help": always,
  help: always,
  "get-member": always,
  gm: always,
  "get-alias": always,
  gal: always,
  "convertto-json": always,
  "convertfrom-json": always,
  "convertto-csv": always,
  "convertfrom-csv": always,
  "compare-object": always,
  compare: always,
  "group-object": always,
  group: always,
  "get-unique": always,
  gu: always,
  "get-psdrive": always,
  gdr: always,
  "get-module": always,
  gmo: always,
  "get-ciminstance": always,
  gcim: always,
  "get-variable": always,
  gv: always,
  "get-host": always,
  "get-culture": always,
  "get-timezone": always,
  "get-computerinfo": always,
  "get-netipaddress": always,
  "get-nettcpconnection": always,
  "test-connection": always,
  "get-acl": always,
  "get-executionpolicy": always,
  "get-history": always,
  "select-xml": always,
  "start-sleep": always,
  sleep: always,
  "set-location": always,
  sl: always,
  chdir: always,
  "push-location": always,
  pushd: always,
  "pop-location": always,
  popd: always,
};

/** sh's read-only commands. */
const SH: Record<string, Check> = { ...COMMON, true: always, false: always, printf: always };

/** The command's name as its table knows it: lower case; `.exe` dropped in PowerShell. */
function commandName(word: Word, shell: ShellKind): string | undefined {
  if (word.dynamic || /[\\/]/.test(word.text)) return undefined;
  const name = word.text.toLowerCase();
  return shell === "powershell" ? name.replace(/\.exe$/, "") : name;
}

/** Why the command is not read-only, or undefined when every part of it only reads. */
function notRead(parsed: Parsed, shell: ShellKind): string | undefined {
  if (!parsed.ok) return parsed.reason;
  const table = shell === "powershell" ? POWERSHELL : SH;
  for (const [first, ...args] of parsed.segments) {
    if (first === undefined) continue;
    const name = commandName(first, shell);
    const check = name === undefined ? undefined : Object.hasOwn(table, name) ? table[name] : undefined;
    if (check === undefined) return `${first.text} is not a known read-only command`;
    const why = check(args, shell);
    if (why !== undefined) return `${first.text}: ${why}`;
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------------------
// Risky commands

/** A pattern that asks in every mode, with why. Tested against the raw text, case-insensitively. */
interface Risk {
  reason: string;
  sh?: RegExp;
  powershell?: RegExp;
  any?: RegExp;
}

/** Up to the end of the simple command the match started in. */
const SAME = "[^;|&\\n]*";
const start = "(?:^|[\\s;|&(`'\"])";

const r = (source: string): RegExp => new RegExp(source, "i");

const RECURSE_PS = "-r(?:e(?:c(?:u(?:r(?:s(?:e)?)?)?)?)?)?(?=[\\s:;|&]|$)";

/** Recursive deletes: asked about unless every target is a folder a build makes again (`regenerable`). */
const RECURSIVE_DELETE: Risk = {
  reason: "it deletes folders recursively",
  sh: r(`${start}rm\\s+(?:${SAME}\\s)?(?:-[a-z]*r[a-z]*|--recursive)(?=[\\s;|&]|$)`),
  powershell: r(
    `${start}(?:remove-item|rm|del|erase|rd|rmdir|ri)\\s+(?:${SAME}\\s)?${RECURSE_PS}|${start}(?:rd|rmdir|del|erase)\\s+(?:${SAME}\\s)?/s\\b`,
  ),
};

const RISKS: readonly Risk[] = [
  {
    reason: "it deletes every file a search finds",
    sh: r(`${start}find\\b${SAME}\\s-(?:delete|exec(?:dir)?\\s+rm)\\b|\\|\\s*xargs\\s+(?:${SAME}\\s)?rm\\b`),
    powershell: r(
      `${start}(?:get-childitem|gci|ls|dir)\\b[^;\\n]*${RECURSE_PS}[^;\\n]*\\|\\s*(?:remove-item|rm|del|erase|ri)\\b`,
    ),
  },
  {
    reason: "it rewrites or deletes history on a remote (force push, mirror, delete)",
    any: r(
      `${start}git\\s+(?:${SAME}\\s)?push\\b${SAME}(?:\\s--force(?![-\\w])|\\s-[a-z]*f[a-z]*(?=[\\s;|&]|$)|\\s\\+\\S|\\s--mirror\\b|\\s--delete\\b|\\s-d(?=[\\s;|&]|$)|\\s:\\S)`,
    ),
  },
  {
    reason: "it force-pushes to main or master",
    any: r(`${start}git\\s+(?:${SAME}\\s)?push\\b${SAME}--force-with-lease${SAME}\\b(?:main|master)\\b`),
  },
  {
    reason:
      "it throws away work in the repository (reset --hard, discarded changes, clean, stash drop, branch -D, history rewrite)",
    any: r(
      `${start}git\\s+(?:${SAME}\\s)?(?:reset\\s+(?:${SAME}\\s)?--hard\\b|checkout\\s+(?:${SAME}\\s)?(?:-f|--force|--\\s+\\.|\\.)(?=[\\s;|&]|$)|restore\\b(?!${SAME}(?:--staged|\\s-S)\\b)|switch\\s+(?:${SAME}\\s)?(?:-f|--force|--discard-changes)\\b|clean\\s+(?:${SAME}\\s)?-[a-z]*f|stash\\s+(?:drop|clear)\\b|branch\\s+(?:${SAME}\\s)?(?:-[a-z]*D|--delete\\s+--force|--force\\s+--delete)\\b|filter-branch\\b|filter-repo\\b|reflog\\s+(?:expire|delete)\\b|update-ref\\s+(?:${SAME}\\s)?-d\\b|gc\\s+(?:${SAME}\\s)?--prune=now\\b)`,
    ),
  },
  {
    reason: "it works on disks, partitions or the computer's power",
    any: r(
      `${start}(?:format(?:\\.com)?\\s+[a-z]:|format-volume\\b|clear-disk\\b|initialize-disk\\b|remove-partition\\b|diskpart\\b|mkfs(?:\\.\\w+)?\\b|fdisk\\b|parted\\b|wipefs\\b|bcdedit\\b|shutdown\\b|restart-computer\\b|stop-computer\\b|reboot\\b|poweroff\\b|halt\\b|cipher\\s+/w|vssadmin\\s+delete\\b|wbadmin\\s+delete\\b|sdelete\\b|dd\\s+${SAME}\\bof=)`,
    ),
  },
  {
    reason: "it changes the Windows registry",
    any: r(
      `${start}(?:reg(?:\\.exe)?\\s+(?:add|delete|import|load|unload|restore|copy)\\b|regedit\\b${SAME}\\s[/-]s\\b|(?:set-itemproperty|new-itemproperty|remove-itemproperty|rename-itemproperty|clear-itemproperty|set-item|new-item|remove-item|clear-item|rename-item|move-item|copy-item|sp|rp|ni|ri|rni|si|cli|clp|mi|cpi|rm|del|erase|rd|rmdir)\\s${SAME}(?:(?:hklm|hkcu|hkcr|hku|hkcc):|registry::))`,
    ),
  },
  {
    reason: "it changes permissions, owners or accounts",
    any: r(
      `${start}(?:(?:chmod|chown|chgrp)\\s+(?:${SAME}\\s)?(?:-[a-z]*R|--recursive)\\b|icacls\\b${SAME}\\s/(?:grant|deny|remove|reset|setowner|inheritance)|takeown\\b|net\\s+(?:user|localgroup)\\b${SAME}\\s/(?:add|delete)\\b|set-executionpolicy\\b|(?:add|remove)-localgroupmember\\b|(?:new|remove|set)-localuser\\b)`,
    ),
  },
  {
    reason: "it drops or empties database data",
    any: r(
      `\\bdrop\\s+(?:table|database|schema|view|index|user)\\b|\\btruncate\\s+table\\b|\\bdelete\\s+from\\s+[\\w."\`\\[\\]]+\\s*(?:;|"|'|$)|\\balter\\s+table\\b[^;]*\\bdrop\\b|\\bflush(?:all|db)\\b|${start}dropdb\\b|\\.dropDatabase\\b`,
    ),
  },
  {
    reason: "it publishes, deploys or changes something outside this computer",
    any: r(
      `${start}(?:(?:npm|pnpm|yarn|bun)\\s+publish\\b|cargo\\s+publish\\b|twine\\s+upload\\b|gh\\s+(?:release\\s+(?:create|delete|upload|edit)|repo\\s+(?:delete|archive|rename|edit)|pr\\s+merge|secret\\s+(?:set|delete)|api\\b${SAME}(?:-X|--method)\\s*(?:delete|post|put|patch))\\b|(?:vercel|netlify)\\b${SAME}(?:--prod\\b|\\sdeploy\\b)|firebase\\s+deploy\\b|fly(?:ctl)?\\s+deploy\\b|wrangler\\s+(?:deploy|publish)\\b|kubectl\\s+(?:apply|delete|replace|scale|rollout|drain|patch|create|set)\\b|helm\\s+(?:install|upgrade|uninstall|delete|rollback)\\b|terraform\\s+(?:apply|destroy|import)\\b|pulumi\\s+(?:up|destroy)\\b|docker\\s+(?:push\\b|system\\s+prune\\b|volume\\s+(?:rm|prune)\\b)|aws\\s+s3\\s+(?:rm|rb)\\b|aws\\s+s3\\s+sync\\b${SAME}--delete\\b|(?:aws|az|gcloud)\\b${SAME}\\s(?:delete|deploy|terminate|destroy)\\b|eas\\s+(?:submit|update)\\b|serverless\\s+(?:deploy|remove)\\b)`,
    ),
  },
  {
    reason: "it runs a script straight from the internet",
    any: r(
      `\\b(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\\b[^;\\n]*\\|\\s*(?:sh|bash|zsh|iex|invoke-expression|python3?|node|powershell|pwsh)\\b|\\b(?:iex|invoke-expression)\\b[^;\\n]*(?:iwr|irm|invoke-webrequest|invoke-restmethod|downloadstring|net\\.webclient)`,
    ),
  },
  {
    reason: "it stops processes by name, which can stop Vidar itself",
    any: r(
      `${start}(?:taskkill\\b${SAME}\\s/im\\b|stop-process\\b${SAME}\\s-name\\b|spps\\b${SAME}\\s-name\\b|pkill\\b|killall\\b|kill\\s+-9\\s+-1\\b)|\\bget-process\\b[^;\\n]*\\|\\s*(?:stop-process|spps|kill)\\b`,
    ),
  },
  { reason: "it is a fork bomb", any: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/ },
];

/** Folders a build or an install makes again: deleting them recursively is not asked about by itself. */
const REGENERABLE = new Set([
  "node_modules",
  "dist",
  "build",
  "out",
  "target",
  "coverage",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".turbo",
  ".cache",
  ".parcel-cache",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".gradle",
  ".dart_tool",
]);

/** A relative path inside the working folder whose last part is a `REGENERABLE` folder. */
export function regenerable(target: Word, shell: ShellKind): boolean {
  if (target.dynamic) return false;
  if (shell === "powershell" && /[*?[\]$]/.test(target.text)) return false;
  const path = target.text
    .replace(/\\/g, "/")
    .replace(/\/+$/, "")
    .replace(/^(?:\.\/)+/, "");
  if (path === "" || path.startsWith("/") || path.startsWith("~") || /^[a-z]:/i.test(path)) return false;
  const parts = path.split("/");
  if (parts.some((p) => p === ".." || p === "." || p === "")) return false;
  return REGENERABLE.has((parts[parts.length - 1] as string).toLowerCase());
}

const DELETES: Record<ShellKind, ReadonlySet<string>> = {
  sh: new Set(["rm"]),
  powershell: new Set(["remove-item", "rm", "del", "erase", "rd", "rmdir", "ri"]),
};

/** Every recursive delete in the command only removes regenerable folders. */
function onlyRegenerable(parsed: Parsed, shell: ShellKind): boolean {
  if (!parsed.ok) return false;
  let deletes = 0;
  for (const [first, ...args] of parsed.segments) {
    if (first === undefined) continue;
    const name = commandName(first, shell);
    if (name === undefined || !DELETES[shell].has(name)) continue;
    deletes++;
    // PowerShell's values of -Filter, -Include and the like are not paths: they fail `regenerable` and ask.
    const targets = shell === "sh" ? positional(args) : args.filter((a) => !flag(a));
    if (targets.length === 0 || !targets.every((t) => regenerable(t, shell))) return false;
  }
  return deletes > 0;
}

/** The first risk the raw text shows, or undefined. */
function risk(command: string, shell: ShellKind, parsed: Parsed): string | undefined {
  const text = command.replace(/\r\n?/g, "\n");
  const pattern = RECURSIVE_DELETE[shell];
  if (pattern?.test(text) && !onlyRegenerable(parsed, shell)) return RECURSIVE_DELETE.reason;
  for (const item of RISKS) {
    const test = item.any ?? item[shell];
    if (test?.test(text)) return item.reason;
  }
  return undefined;
}

/**
 * The class of `command` in `shell`. Risky first (a risky part anywhere asks), then read-only (every part
 * must only read), else unknown.
 */
export function classifyCommand(command: string, shell: ShellKind): CommandClassification {
  const parsed = parseCommand(command, shell);
  const risky = risk(command, shell, parsed);
  if (risky !== undefined) return { verdict: "risky", reason: risky };
  const why = notRead(parsed, shell);
  if (why === undefined) return { verdict: "read", reason: "every part of it only reads" };
  return { verdict: "unknown", reason: why };
}
