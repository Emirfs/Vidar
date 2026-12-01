import type { GitDiff } from "@cockpit/protocol";
import { useEffect, useRef, useState } from "react";
import { t } from "./i18n.tsx";

export interface HunkButton {
  label: string;
  danger?: boolean;
  run: (hunk: { index: number; header: string }) => void;
}

/**
 * A unified diff: old and new line numbers, additions and removals marked. Previous/Next (or `p`/`n`
 * with the diff focused) move between hunks; `buttons` act on one hunk (stage, unstage, discard).
 */
export function GitDiffView({
  diff,
  buttons = [],
  disabled = false,
}: {
  diff: GitDiff | undefined;
  buttons?: readonly HunkButton[];
  disabled?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState(0);
  const hunkCount = diff?.files.reduce((sum, file) => sum + file.hunks.length, 0) ?? 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new diff starts at its first hunk.
  useEffect(() => setCurrent(0), [diff]);
  const go = (index: number) => {
    const target = Math.max(0, Math.min(hunkCount - 1, index));
    setCurrent(target);
    box.current
      ?.querySelector(`[data-hunk="${target}"]`)
      ?.scrollIntoView({ block: "start", behavior: "smooth" });
  };
  if (!diff) return <p className="muted git-diff-note">{t("Loading the diff…")}</p>;
  if (diff.files.length === 0) return <p className="muted git-diff-note">{t("No changes in this file.")}</p>;
  let hunkIndex = 0;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the focused diff takes n/p to move between hunks.
    <div
      className="git-diff"
      ref={box}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: focus is how the diff takes n/p.
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "n" || (event.altKey && event.key === "ArrowDown")) go(current + 1);
        else if (event.key === "p" || (event.altKey && event.key === "ArrowUp")) go(current - 1);
        else return;
        event.preventDefault();
      }}
    >
      {hunkCount > 1 && (
        <div className="git-diff-nav">
          <span className="muted">{t("Hunk {n} of {total}", { n: current + 1, total: hunkCount })}</span>
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={current === 0}
            onClick={() => go(current - 1)}
            title={t("Previous hunk (p)")}
          >
            {t("Previous")}
          </button>
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={current >= hunkCount - 1}
            onClick={() => go(current + 1)}
            title={t("Next hunk (n)")}
          >
            {t("Next")}
          </button>
        </div>
      )}
      {diff.files.map((file) => (
        <section key={file.path} className="git-diff-file" aria-label={file.path}>
          {file.notes.length > 0 && <p className="muted git-diff-notes">{file.notes.join(" · ")}</p>}
          {file.binary && <p className="muted">{t("Binary file: no text diff.")}</p>}
          {file.hunks.map((hunk, position) => {
            const index = hunkIndex++;
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: two hunks can share a header line; a diff is replaced whole.
              <div key={`${position}:${hunk.header}`} className="git-hunk" data-hunk={index}>
                <div className="git-hunk-head">
                  <code>{hunk.header}</code>
                  {buttons.map((button) => (
                    <button
                      key={button.label}
                      type="button"
                      className={`button button-secondary button-small${button.danger ? " git-danger" : ""}`}
                      disabled={disabled}
                      onClick={() => button.run({ index: position, header: hunk.header })}
                    >
                      {button.label}
                    </button>
                  ))}
                </div>
                {hunk.lines.map((line, row) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: diff lines have no identity but their place; a hunk is replaced whole.
                  <div key={row} className="git-line" data-kind={line.kind}>
                    <span className="git-line-number">{line.old ?? ""}</span>
                    <span className="git-line-number">{line.new ?? ""}</span>
                    <span className="git-line-sign">{line.kind === "\\" ? "" : line.kind}</span>
                    <code>{line.text || " "}</code>
                  </div>
                ))}
              </div>
            );
          })}
        </section>
      ))}
    </div>
  );
}
