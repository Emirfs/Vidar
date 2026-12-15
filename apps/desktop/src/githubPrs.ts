/**
 * The GitHub board's reading (`github_prs`), one per window, shared by the page and the rail's GitHub badge:
 * the picked repository (kept in localStorage, Vidar's own until another is picked), its last view and
 * whether a reading is under way. The owner's window reads it again every two minutes while it is shown.
 */
import type { Ack, GithubPrsView } from "@vidar/protocol";
import { useEffect, useSyncExternalStore } from "react";
import { t } from "./i18n.tsx";
import type { Request } from "./store.tsx";

const REPO_KEY = "vidar.github.repo";
const POLL_MS = 120_000;

type Send = (request: Request) => Promise<Ack>;

export interface PrsState {
  /** The repository picked; empty: Vidar's own, as the service reads by default. */
  repo: string;
  view?: GithubPrsView;
  error?: string;
  busy: boolean;
}

let state: PrsState = { repo: localStorage.getItem(REPO_KEY) ?? "", busy: false };
const listeners = new Set<() => void>();

function set(next: Partial<PrsState>): void {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const useGithubPrs = (): PrsState => useSyncExternalStore(subscribe, () => state);

/** Reads the picked repository's pull requests; `refresh` asks GitHub again rather than the service's copy. */
export async function loadPrs(send: Send, refresh = false): Promise<void> {
  const repo = state.repo;
  set({ busy: true });
  const ack = await send({
    type: "github_prs",
    ...(repo ? { repo } : {}),
    ...(refresh ? { refresh: true as const } : {}),
  });
  // Another repository was picked meanwhile: its own reading answers.
  if (repo !== state.repo) return;
  if (!ack.ok || !ack.githubPrs) set({ busy: false, error: ack.error ?? t("The request failed.") });
  else set({ busy: false, error: undefined, view: ack.githubPrs });
}

/** Picks the repository the board shows and reads it. */
export function pickPrRepo(send: Send, repo: string): void {
  localStorage.setItem(REPO_KEY, repo);
  set({ repo, view: state.view?.repo === repo ? state.view : undefined, error: undefined });
  void loadPrs(send);
}

/** Reads now and every two minutes while `on` and the window is shown. */
export function usePrsPolling(send: Send, on: boolean): void {
  useEffect(() => {
    if (!on) return;
    void loadPrs(send);
    const timer = setInterval(() => {
      if (!document.hidden) void loadPrs(send);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [send, on]);
}
