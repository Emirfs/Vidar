/** 16px outline icons, 1.5px stroke, drawn in currentColor so they follow the nav text colour. */
import type { ReactNode } from "react";

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

/** Text size and colour: a large and a small "A". */
export const AppearanceIcon = () => (
  <Icon>
    <path d="M1.5 13l3.5-10 3.5 10M2.8 9.5h4.4" />
    <path d="M10 13l2.25-6 2.25 6M10.8 11h2.9" />
  </Icon>
);

export const OverviewIcon = () => (
  <Icon>
    <rect x="2" y="2" width="5" height="5" rx="1" />
    <rect x="9" y="2" width="5" height="5" rx="1" />
    <rect x="2" y="9" width="5" height="5" rx="1" />
    <rect x="9" y="9" width="5" height="5" rx="1" />
  </Icon>
);

export const RunsIcon = () => (
  <Icon>
    <path d="M4 3l8 5-8 5z" />
  </Icon>
);

export const InboxIcon = () => (
  <Icon>
    <path d="M2 9l2-6h8l2 6v4H2z" />
    <path d="M2 9h3.5l1 1.5h3l1-1.5H14" />
  </Icon>
);

/** Three columns of cards: the task board. */
export const BoardIcon = () => (
  <Icon>
    <rect x="2" y="2.5" width="3.5" height="11" rx="1" />
    <rect x="6.25" y="2.5" width="3.5" height="7" rx="1" />
    <rect x="10.5" y="2.5" width="3.5" height="9" rx="1" />
  </Icon>
);

export const SpendIcon = () => (
  <Icon>
    <path d="M2 13h12" />
    <path d="M4 13V8M8 13V4M12 13v-3" />
  </Icon>
);

export const AutopilotIcon = () => (
  <Icon>
    <circle cx="8" cy="8" r="6" />
    <path d="M8 4.5V8l2.5 1.5" />
  </Icon>
);

/** A paper plane: messages leaving for another app (gateways). */
export const GatewayIcon = () => (
  <Icon>
    <path d="M14 2L2 6.5l5 2 2 5.5z" />
    <path d="M14 2L7 8.5" />
  </Icon>
);

export const MenuIcon = () => (
  <Icon>
    <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />
  </Icon>
);

export const FolderIcon = () => (
  <Icon>
    <path d="M2 4.5V12a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1H8L6.5 3.5H3a1 1 0 0 0-1 1z" />
  </Icon>
);

/** A page with a folded corner and lines of text: a document in the reader. */
export const DocIcon = () => (
  <Icon>
    <path d="M4 1.5h5.5L12.5 4.5V14a.5.5 0 0 1-.5.5H4a.5.5 0 0 1-.5-.5V2a.5.5 0 0 1 .5-.5z" />
    <path d="M9.5 1.5v3h3M5.5 8h5M5.5 10.5h5M5.5 13h3" />
  </Icon>
);

export const KeyIcon = () => (
  <Icon>
    <circle cx="5.5" cy="10.5" r="3" />
    <path d="M7.6 8.4L13.5 2.5M11.5 4.5l1.5 1.5M10 6l1.2 1.2" />
  </Icon>
);

export const ChatIcon = () => (
  <Icon>
    <path d="M2.5 4a1.5 1.5 0 0 1 1.5-1.5h8A1.5 1.5 0 0 1 13.5 4v5.5A1.5 1.5 0 0 1 12 11H7l-3 2.5V11a1.5 1.5 0 0 1-1.5-1.5z" />
  </Icon>
);

export const PlusIcon = () => (
  <Icon>
    <path d="M8 3v10M3 8h10" />
  </Icon>
);

export const CloseIcon = () => (
  <Icon>
    <path d="M4 4l8 8M12 4l-8 8" />
  </Icon>
);

export const SplitRightIcon = () => (
  <Icon>
    <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
    <path d="M8 2.5v11" />
  </Icon>
);

export const SplitDownIcon = () => (
  <Icon>
    <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
    <path d="M2 8h12" />
  </Icon>
);

export const ZoomIcon = () => (
  <Icon>
    <path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5L9 7M2.5 13.5L7 9" />
  </Icon>
);

export const SidebarIcon = () => (
  <Icon>
    <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
    <path d="M6 2.5v11" />
  </Icon>
);

export const SparkIcon = () => (
  <Icon>
    <path d="M8 2v3M8 11v3M2 8h3M11 8h3M4 4l1.8 1.8M10.2 10.2L12 12M12 4l-1.8 1.8M5.8 10.2L4 12" />
  </Icon>
);

export const SunMoonIcon = () => (
  <Icon>
    <path d="M13 9.5A5.5 5.5 0 1 1 6.5 3a4.5 4.5 0 0 0 6.5 6.5z" />
  </Icon>
);

export const MoreIcon = () => (
  <Icon>
    <circle cx="3.5" cy="8" r="0.6" />
    <circle cx="8" cy="8" r="0.6" />
    <circle cx="12.5" cy="8" r="0.6" />
  </Icon>
);

export const EditIcon = () => (
  <Icon>
    <path d="M10.5 2.5l3 3L6 13H3v-3z" />
  </Icon>
);

export const TrashIcon = () => (
  <Icon>
    <path d="M2.5 4h11M6 4V2.5h4V4M4 4l.7 9.5h6.6L12 4" />
  </Icon>
);

/** Compact: two arrows pressing the lines between them together. */
export const CompactIcon = () => (
  <Icon>
    <path d="M8 1.5v4M6 3.75L8 5.75l2-2M8 14.5v-4M6 12.25l2-2 2 2M3 8h10" />
  </Icon>
);

/** Clear context: an eraser over a line. */
export const EraserIcon = () => (
  <Icon>
    <path d="M9.25 2.75l4 4-6 6H4.5l-2-2a1 1 0 0 1 0-1.4z" />
    <path d="M6.25 5.75l4 4M7.5 13.5h6" />
  </Icon>
);

/** New chat: a speech bubble with a plus. */
export const NewChatIcon = () => (
  <Icon>
    <path d="M13.5 8v1.5A1.5 1.5 0 0 1 12 11H7l-3 2.5V11a1.5 1.5 0 0 1-1.5-1.5V4A1.5 1.5 0 0 1 4 2.5h4.5" />
    <path d="M12 1.5v4.5M9.75 3.75h4.5" />
  </Icon>
);

export const NewTabIcon = () => (
  <Icon>
    <rect x="2" y="3" width="12" height="10" rx="1.5" />
    <path d="M2 6h12M8 8v3.5M6.25 9.75h3.5" />
  </Icon>
);

export const MicIcon = () => (
  <Icon>
    <rect x="5.75" y="1.75" width="4.5" height="8" rx="2.25" />
    <path d="M3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2.25M5.75 14.25h4.5" />
  </Icon>
);

export const StopIcon = () => (
  <Icon>
    <rect x="4" y="4" width="8" height="8" rx="1.5" />
  </Icon>
);

export const PhoneIcon = () => (
  <Icon>
    <path d="M3.5 2h2.5l1.25 3-1.5 1a7.5 7.5 0 0 0 3.75 3.75l1-1.5 3 1.25V12a1.5 1.5 0 0 1-1.5 1.5A10.5 10.5 0 0 1 2 3.5 1.5 1.5 0 0 1 3.5 2z" />
  </Icon>
);

/** A paper plane: the conversation is sent on to Telegram and WhatsApp. */
export const SearchIcon = () => (
  <Icon>
    <circle cx="7" cy="7" r="4.5" />
    <path d="M10.5 10.5L14 14" />
  </Icon>
);

/** Send in the composer: an arrow up, as Claude's. */
export const ArrowUpIcon = () => (
  <Icon>
    <path d="M8 13.5v-11M3.5 7L8 2.5 12.5 7" />
  </Icon>
);

/** An artifact: a page with a corner and a spark, made by the agent. */
export const ArtifactIcon = () => (
  <Icon>
    <rect x="2" y="2" width="12" height="12" rx="2" />
    <path d="M5 11l2-2.5 1.5 1.5L11 6.5" />
  </Icon>
);

/** A notebook: a bound book with lines. */
export const NotebookIcon = () => (
  <Icon>
    <rect x="3" y="1.75" width="10.5" height="12.5" rx="1.5" />
    <path d="M6 1.75v12.5M8.5 5h3M8.5 7.5h3" />
  </Icon>
);

/** Git: three commits on two branches. */
export const BranchIcon = () => (
  <Icon>
    <circle cx="4.5" cy="3.5" r="1.5" />
    <circle cx="4.5" cy="12.5" r="1.5" />
    <circle cx="11.5" cy="5.5" r="1.5" />
    <path d="M4.5 5v6M11.5 7c0 2.5-2 3.5-7 4" />
  </Icon>
);

export const SendIcon = () => (
  <Icon>
    <path d="M14 2L2 6.5 7 9l2.5 5zM14 2L7 9" />
  </Icon>
);

export const RemoteIcon = () => (
  <Icon>
    <rect x="4.5" y="1.75" width="7" height="12.5" rx="1.5" />
    <path d="M7 11.75h2" />
  </Icon>
);

export const TeamIcon = () => (
  <Icon>
    <circle cx="6" cy="5.5" r="2.25" />
    <path d="M2 13.5a4 4 0 0 1 8 0" />
    <circle cx="11.25" cy="6.25" r="1.75" />
    <path d="M11.5 10a3 3 0 0 1 2.75 3" />
  </Icon>
);

/** A chip with pins on two sides: an ESP device. */
/** The field: a map pin. */
export const FieldIcon = () => (
  <Icon>
    <path d="M8 14.5s4.5-4.1 4.5-7.75a4.5 4.5 0 0 0-9 0C3.5 10.4 8 14.5 8 14.5z" />
    <circle cx="8" cy="6.75" r="1.6" />
  </Icon>
);

export const OperationsIcon = () => (
  <Icon>
    <rect x="2" y="2.5" width="5" height="5" rx="1" />
    <rect x="9" y="2.5" width="5" height="5" rx="1" />
    <rect x="2" y="9.5" width="5" height="4" rx="1" />
    <path d="M9 11.5h1.5l1-2 1 4 .75-2H14" />
  </Icon>
);

export const ChipIcon = () => (
  <Icon>
    <rect x="4.25" y="4.25" width="7.5" height="7.5" rx="1.25" />
    <rect x="6.5" y="6.5" width="3" height="3" rx="0.5" />
    <path d="M6.5 1.75v2.5M9.5 1.75v2.5M6.5 11.75v2.5M9.5 11.75v2.5M1.75 6.5h2.5M1.75 9.5h2.5M11.75 6.5h2.5M11.75 9.5h2.5" />
  </Icon>
);

/** A cube: designs and the CAD pane. */
export const CubeIcon = () => (
  <Icon>
    <path d="M8 1.75l5.5 3v6.5L8 14.25l-5.5-3v-6.5z" />
    <path d="M2.5 4.75L8 7.75l5.5-3M8 7.75v6.5" />
  </Icon>
);

/** A cog: the Settings place. */
export const SettingsIcon = () => (
  <Icon>
    <circle cx="8" cy="8" r="2" />
    <path d="M8 1.75v1.5M8 12.75v1.5M14.25 8h-1.5M3.25 8h-1.5M12.4 3.6l-1.06 1.06M4.66 11.34L3.6 12.4M12.4 12.4l-1.06-1.06M4.66 4.66L3.6 3.6" />
    <circle cx="8" cy="8" r="4.5" />
  </Icon>
);

/** A small downward chevron: the chip opens a list. */
export const ChevronIcon = () => (
  <Icon>
    <path d="M5 6.5l3 3 3-3" />
  </Icon>
);

export const CheckIcon = () => (
  <Icon>
    <path d="M3.5 8.5l3 3 6-7" />
  </Icon>
);

/** Two arrows chasing each other: sync now. */
export const SyncIcon = () => (
  <Icon>
    <path d="M13 6.5A5.25 5.25 0 0 0 3.6 4.4M3 9.5a5.25 5.25 0 0 0 9.4 2.1" />
    <path d="M3.25 2v2.75H6M12.75 14v-2.75H10" />
  </Icon>
);

/** A tilted square split by a line: Jira, an issue tracker outside cockpit. */
export const JiraIcon = () => (
  <Icon>
    <path d="M8 1.75L14.25 8 8 14.25 1.75 8z" />
    <path d="M8 5.25L10.75 8 8 10.75" />
  </Icon>
);

/** cockpit's own agent: a dial's needle in a circle, the mark without its frame. */
/** A bot: a rounded head with an antenna and two eyes. */
export const BotIcon = () => (
  <Icon>
    <rect x="2.5" y="5" width="11" height="8.5" rx="2.5" />
    <path d="M8 5V2.5M6.5 13.5v1M9.5 13.5v1" />
    <circle cx="8" cy="2" r="0.6" />
    <circle cx="5.75" cy="9" r="0.75" />
    <circle cx="10.25" cy="9" r="0.75" />
  </Icon>
);

export const AgentIcon = () => (
  <Icon>
    <circle cx="8" cy="8" r="6" />
    <path d="M8 9.5l3-3.5" />
    <circle cx="8" cy="9.5" r="0.75" />
  </Icon>
);

/** Angle brackets: Claude Code. */
export const CodeIcon = () => (
  <Icon>
    <path d="M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5M9 3l-2 10" />
  </Icon>
);

/** A prompt and a cursor: omp, which grew out of a terminal agent. */
export const TerminalIcon = () => (
  <Icon>
    <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.5" />
    <path d="M4.5 6.5L6.5 8l-2 1.5M8 10.5h3.5" />
  </Icon>
);

/**
 * The cockpit mark: a gauge dial with its needle — the product's one drawn object.
 * The needle takes the signal hue; the dial is ink.
 */
export function Mark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 28 28" aria-hidden="true">
      <rect width="28" height="28" rx="7" fill="var(--primary)" />
      <path
        d="M7 18a7 7 0 1 1 14 0"
        fill="none"
        stroke="var(--on-primary)"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <path d="M14 18l4.5-5.5" stroke="var(--signal)" strokeWidth="2.25" strokeLinecap="round" />
      <circle cx="14" cy="18" r="1.75" fill="var(--on-primary)" />
    </svg>
  );
}

/** Fetch: a cloud with an arrow coming down, as Fork's toolbar. */
export const FetchIcon = () => (
  <Icon>
    <path d="M4.5 11.5a3 3 0 0 1-.4-6A4 4 0 0 1 11.9 5a2.75 2.75 0 0 1 .1 5.5" />
    <path d="M8 8v6M6 12l2 2 2-2" />
  </Icon>
);

/** Pull: an arrow down onto a line. */
export const PullIcon = () => (
  <Icon>
    <path d="M8 2v9M4.5 7.5L8 11l3.5-3.5M3 14h10" />
  </Icon>
);

/** Push: an arrow up from a line. */
export const PushIcon = () => (
  <Icon>
    <path d="M8 13V4M4.5 7.5L8 4l3.5 3.5M3 2h10" />
  </Icon>
);

/** Stash: a box with a lid. */
export const StashIcon = () => (
  <Icon>
    <rect x="2" y="3" width="12" height="3" rx="0.75" />
    <path d="M3 6v6.5a.5.5 0 0 0 .5.5h9a.5.5 0 0 0 .5-.5V6M6.5 9h3" />
  </Icon>
);

/** Three sliders: the conversation's options (account, thinking, approvals, profile). */
export const SlidersIcon = () => (
  <Icon>
    <path d="M2.5 4h6M11.5 4h2M2.5 8h2M7.5 8h6M2.5 12h7M12.5 12h1" />
    <circle cx="10" cy="4" r="1.5" />
    <circle cx="6" cy="8" r="1.5" />
    <circle cx="11" cy="12" r="1.5" />
  </Icon>
);

export const InfoIcon = () => (
  <Icon>
    <circle cx="8" cy="8" r="6" />
    <path d="M8 7.25v3.5M8 5.25v.01" />
  </Icon>
);

/** A browser window: the UI preview pane (ADR 0026). */
export const PreviewIcon = () => (
  <Icon>
    <rect x="2" y="3" width="12" height="10" rx="1.5" />
    <path d="M2 6h12M4 4.5h.01M5.75 4.5h.01" />
  </Icon>
);

export const BackIcon = () => (
  <Icon>
    <path d="M13 8H3.5M7.5 4l-4 4 4 4" />
  </Icon>
);

export const ForwardIcon = () => (
  <Icon>
    <path d="M3 8h9.5M8.5 4l4 4-4 4" />
  </Icon>
);

/** An arrow coming round: load the page again. */
export const ReloadIcon = () => (
  <Icon>
    <path d="M12.75 8a4.75 4.75 0 1 1-1.4-3.36" />
    <path d="M12.5 2.25v2.75H9.75" />
  </Icon>
);

/** A box with an arrow leaving it: open outside the app. */
export const ExternalIcon = () => (
  <Icon>
    <path d="M9.5 2.5h4v4M13.5 2.5 7.5 8.5M11.5 9.5v3a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3" />
  </Icon>
);

/** An arrow pointer with a target: pick an element. */
export const PickIcon = () => (
  <Icon>
    <path d="M3 3l3.6 9.5 1.5-4 4-1.5z" />
    <path d="M8.5 8.5l4 4" />
  </Icon>
);

export const PlayIcon = () => (
  <Icon>
    <path d="M5 3.5v9l7-4.5z" />
  </Icon>
);

export const RecordIcon = () => (
  <Icon>
    <circle cx="8" cy="8" r="4" />
  </Icon>
);
