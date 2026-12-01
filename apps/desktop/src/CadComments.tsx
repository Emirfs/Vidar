/**
 * Comments pinned to a design (ADR 0023, phase 3). In comment mode a click on the model asks SolidCraft what
 * is under it (`ui.pick`: body, face, point, normal) and pins a comment there. Pins are drawn over the
 * editor where `ui.at` puts their points, again whenever the camera or the pane moves. Each comment is a
 * thread; "Ask the agent to fix" sends it (or every open one) to the design's chat as a fix request.
 */
import type { DesignAnchor, DesignComment, DesignSummary } from "@cockpit/protocol";
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { LAST_CHAT_MODEL_KEY, rememberedApprovals } from "./Composer.tsx";
import { anchorOf, type CadBridge } from "./cadBridge.ts";
import { t } from "./i18n.tsx";
import { leaves, sameView } from "./layout.ts";
import { useNav } from "./nav.tsx";
import { useStore } from "./store.tsx";
import { timeAgo } from "./ui.tsx";

/** How often the pins check whether the camera or the pane moved. */
const FOLLOW_MS = 250;

const errorText = (failure: unknown) => (failure instanceof Error ? failure.message : String(failure));

/** The comments of the design a CAD pane shows: pins on the model, the mode that adds them, the threads. */
export function useDesignComments(summary: DesignSummary) {
  const { request } = useStore();
  const [comments, setComments] = useState<DesignComment[]>([]);
  const designId = summary.id;
  const reload = useCallback(() => {
    void request({ type: "design_comments_list", designId }).then((ack) => {
      if (ack.ok) setComments(ack.designComments ?? []);
    });
  }, [designId, request]);
  // Read again whenever any comment of the design changed, here or in another window.
  // biome-ignore lint/correctness/useExhaustiveDependencies: commentsAt is the signal to read them again.
  useEffect(reload, [reload, summary.commentsAt]);
  return { comments, reload };
}

/** Pins over the editor and the click that adds one. */
export function CommentLayer({
  designId,
  bridge,
  ready,
  comments,
  pinning,
  selected,
  onSelect,
  onPinned,
  revision,
}: {
  designId: string;
  bridge: RefObject<CadBridge | undefined>;
  ready: boolean;
  comments: DesignComment[];
  pinning: boolean;
  selected: string | undefined;
  onSelect: (commentId: string) => void;
  onPinned: () => void;
  revision: number;
}) {
  const { request } = useStore();
  const layer = useRef<HTMLDivElement>(null);
  const [spots, setSpots] = useState<Map<string, [number, number]>>(new Map());
  const [draft, setDraft] = useState<{ x: number; y: number; anchor: DesignAnchor; text: string }>();
  const [error, setError] = useState<string>();
  const open = comments.filter((c) => c.status === "open");
  /** The open comments as the camera follower last saw them; `key` changes whenever they do. */
  const pinned = useRef(open);
  pinned.current = open;

  // Follows the camera: the pins' screen points are asked again when the view or the pane changed.
  const key = open.map((c) => `${c.id}:${c.anchor.point.join(",")}`).join("|");
  useEffect(() => {
    const open = pinned.current;
    if (!ready || open.length === 0 || key === "") {
      setSpots(new Map());
      return;
    }
    let last = "";
    let live = true;
    const follow = async () => {
      const cad = bridge.current;
      const box = layer.current?.getBoundingClientRect();
      if (!cad?.ready || !box) return;
      const camera = await cad.request("ui.camera", {}).catch(() => undefined);
      const now = `${JSON.stringify(camera)}|${box.width}x${box.height}|${key}|${revision}`;
      if (now === last) return;
      last = now;
      const points = await cad
        .call<([number, number] | null)[]>({ op: "at", points: open.map((c) => c.anchor.point) })
        .catch(() => []);
      if (!live) return;
      const next = new Map<string, [number, number]>();
      open.forEach((c, i) => {
        const at = points[i];
        if (at && at[0] >= 0 && at[1] >= 0 && at[0] <= box.width && at[1] <= box.height) next.set(c.id, at);
      });
      setSpots(next);
    };
    void follow();
    const timer = window.setInterval(() => void follow(), FOLLOW_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [bridge, key, ready, revision]);

  const pick = async (event: React.MouseEvent<HTMLButtonElement>) => {
    const cad = bridge.current;
    const box = layer.current?.getBoundingClientRect();
    if (!cad?.ready || !box) return;
    const x = event.clientX - box.left;
    const y = event.clientY - box.top;
    setError(undefined);
    try {
      const anchor = anchorOf(await cad.call({ op: "pick", points: [[x, y]] }));
      if (!anchor) return setError(t("Nothing of the model is there: click on the part."));
      setDraft({ x, y, anchor, text: "" });
    } catch (failure) {
      setError(errorText(failure));
    }
  };

  const save = () => {
    if (!draft?.text.trim() || !designId) return;
    void request({ type: "design_comment_add", designId, anchor: draft.anchor, text: draft.text }).then(
      (ack) => {
        if (!ack.ok) return setError(ack.error ?? t("The comment could not be saved."));
        setDraft(undefined);
        onPinned();
      },
    );
  };

  return (
    <div ref={layer} className={`cad-overlay${pinning ? " is-pinning" : ""}`}>
      {pinning && !draft && (
        <button
          type="button"
          className="cad-pin-catcher"
          aria-label={t("Click on the model to pin a comment there")}
          onClick={(event) => void pick(event)}
        />
      )}
      {open.map((comment) => {
        const at = spots.get(comment.id);
        if (!at) return null;
        const number = comments.indexOf(comment) + 1;
        return (
          <button
            key={comment.id}
            type="button"
            className={`cad-pin${selected === comment.id ? " is-selected" : ""}`}
            style={{ left: at[0], top: at[1] }}
            title={`${comment.authorName}: ${comment.text}`}
            onClick={() => onSelect(comment.id)}
          >
            {number}
          </button>
        );
      })}
      {draft && (
        <form
          className="cad-draft"
          style={{ left: Math.max(8, draft.x - 140), top: draft.y + 14 }}
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <span
            className="cad-pin cad-draft-pin"
            style={{ left: draft.x - Math.max(8, draft.x - 140), top: -14 }}
          >
            +
          </span>
          <textarea
            // biome-ignore lint/a11y/noAutofocus: the comment is written right where the user clicked.
            autoFocus
            className="cad-draft-text"
            rows={3}
            placeholder={t("What should change here?")}
            value={draft.text}
            onChange={(event) => setDraft({ ...draft, text: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) save();
              if (event.key === "Escape") setDraft(undefined);
            }}
          />
          <span className="muted cad-draft-where">
            {draft.anchor.body
              ? t("{body}, face {face}", { body: draft.anchor.body, face: draft.anchor.face ?? "?" })
              : t("Model")}{" "}
            · {draft.anchor.point.map((n) => n.toFixed(1)).join(", ")} mm
          </span>
          <div className="cad-draft-actions">
            <button type="button" className="button button-secondary" onClick={() => setDraft(undefined)}>
              {t("Cancel")}
            </button>
            <button type="submit" className="button button-primary" disabled={!draft.text.trim()}>
              {t("Pin comment")}
            </button>
          </div>
        </form>
      )}
      {error && <p className="cad-overlay-error inline-error">{error}</p>}
    </div>
  );
}

/** The threads beside the editor: reply, resolve, delete, and ask the agent to fix one or all. */
export function CommentList({
  summary,
  comments,
  selected,
  onSelect,
}: {
  summary: DesignSummary;
  comments: DesignComment[];
  selected: string | undefined;
  onSelect: (commentId: string) => void;
}) {
  const { request, workspace } = useStore();
  const { open, view } = useNav();
  const [replies, setReplies] = useState<Record<string, string>>({});
  const [showResolved, setShowResolved] = useState(false);
  const [error, setError] = useState<string>();
  const [asked, setAsked] = useState<string>();
  const me = workspace?.team.me.userId;
  const items = useRef(new Map<string, HTMLLIElement>());
  const openCount = comments.filter((c) => c.status === "open").length;
  const shown = comments.filter((c) => showResolved || c.status === "open");

  useEffect(() => {
    if (selected) items.current.get(selected)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [selected]);

  const act = (promise: Promise<{ ok: boolean; error?: string }>, failure: string) =>
    void promise.then((ack) => {
      if (!ack.ok) setError(ack.error ?? failure);
    });

  /** Sends a fix request, then shows its chat beside the pane unless this tab already does. */
  const fix = (commentIds?: string[]) => {
    setError(undefined);
    const model = localStorage.getItem(LAST_CHAT_MODEL_KEY) ?? undefined;
    void request({
      type: "design_fix",
      designId: summary.id,
      ...(commentIds ? { commentIds } : {}),
      ...(model ? { model } : {}),
      controls: { approvals: rememberedApprovals() },
    }).then((ack) => {
      if (!ack.ok || !ack.createdId) return setError(ack.error ?? t("The agent could not be asked."));
      setAsked(
        commentIds ? t("Asked the agent to fix this.") : t("Asked the agent to fix every open comment."),
      );
      const chatId = ack.createdId;
      const tab = workspace?.layout?.tabs.find((t) =>
        leaves(t.root).some((leaf) => sameView(leaf.view, view)),
      );
      const shownHere =
        tab && leaves(tab.root).some((leaf) => leaf.view.page === "chat" && leaf.view.chatId === chatId);
      if (!shownHere) open({ page: "chat", chatId }, "right");
    });
  };

  return (
    <section className="cad-comments" aria-label={t("Comments")}>
      <header className="cad-comments-head">
        <strong>{t("Comments")}</strong>
        <label className="cad-share">
          <input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} />
          {t("Resolved too")}
        </label>
      </header>
      {openCount > 0 && (
        <button type="button" className="button button-primary cad-fix-all" onClick={() => fix()}>
          {openCount === 1
            ? t("Ask the agent to fix the open comment")
            : t("Ask the agent to fix all {count} open comments", { count: openCount })}
        </button>
      )}
      {asked && <p className="muted cad-comments-note">{asked}</p>}
      {error && <p className="inline-error cad-comments-note">{error}</p>}
      {shown.length === 0 && (
        <p className="muted cad-comments-note">
          {comments.length === 0
            ? t("No comments yet. Press Comment, then click on the model where something should change.")
            : t("Every comment is resolved.")}
        </p>
      )}
      <ol className="cad-comment-list">
        {shown.map((c) => (
          <li
            key={c.id}
            ref={(element) => {
              if (element) items.current.set(c.id, element);
              else items.current.delete(c.id);
            }}
            className={`cad-comment${selected === c.id ? " is-selected" : ""}`}
            data-status={c.status}
          >
            <button type="button" className="cad-comment-main" onClick={() => onSelect(c.id)}>
              <span className="cad-pin cad-pin-static">{comments.indexOf(c) + 1}</span>
              <span className="cad-comment-text">
                <strong>{c.authorName}</strong> <span className="muted">· {timeAgo(c.createdAt)}</span>
                <span>{c.text}</span>
                <span className="muted cad-comment-where">
                  {c.anchor.target
                    ? `${c.anchor.target.kind === "board" ? t("on the board") : c.anchor.target.ref} · `
                    : ""}
                  {c.anchor.body
                    ? `${t("{body}, face {face}", { body: c.anchor.body, face: c.anchor.face ?? "?" })} · `
                    : ""}
                  {t("revision {n}", { n: c.revision })}
                </span>
              </span>
            </button>
            {c.replies.map((r) => (
              <p key={`${r.at}-${r.authorUserId}`} className="cad-reply">
                <strong>{r.authorName}</strong> {r.text}
              </p>
            ))}
            {c.status === "resolved" && (
              <p className="cad-reply cad-resolution">
                {c.resolvedByName ? t("Resolved by {name}", { name: c.resolvedByName }) : t("Resolved")}
                {c.resolution ? `: ${c.resolution}` : ""}
              </p>
            )}
            <div className="cad-comment-actions">
              {c.status === "open" && (
                <button type="button" className="button button-secondary" onClick={() => fix([c.id])}>
                  {t("Ask the agent to fix")}
                </button>
              )}
              <button
                type="button"
                className="button button-secondary"
                onClick={() =>
                  act(
                    request({
                      type: "design_comment_resolve",
                      commentId: c.id,
                      resolved: c.status === "open",
                    }),
                    t("The comment could not be changed."),
                  )
                }
              >
                {c.status === "open" ? t("Resolve") : t("Open again")}
              </button>
              {(c.authorUserId === me || summary.ownerUserId === me) && (
                <button
                  type="button"
                  className="button button-secondary"
                  onClick={() =>
                    act(
                      request({ type: "design_comment_delete", commentId: c.id }),
                      t("The comment could not be deleted."),
                    )
                  }
                >
                  {t("Delete")}
                </button>
              )}
            </div>
            <form
              className="cad-reply-form"
              onSubmit={(event) => {
                event.preventDefault();
                const text = replies[c.id]?.trim();
                if (!text) return;
                act(
                  request({ type: "design_comment_reply", commentId: c.id, text }),
                  t("The reply could not be saved."),
                );
                setReplies((all) => ({ ...all, [c.id]: "" }));
              }}
            >
              <input
                aria-label={t("Reply")}
                placeholder={t("Reply")}
                value={replies[c.id] ?? ""}
                onChange={(event) => setReplies((all) => ({ ...all, [c.id]: event.target.value }))}
              />
            </form>
          </li>
        ))}
      </ol>
    </section>
  );
}
