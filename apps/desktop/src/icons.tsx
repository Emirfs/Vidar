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

/** Home: a small house. */
export const HomeIcon = () => (
  <Icon>
    <path d="M2.5 7.25L8 2.5l5.5 4.75V13a.5.5 0 0 1-.5.5H3a.5.5 0 0 1-.5-.5z" />
    <path d="M6.5 13.5v-3.5h3v3.5" />
  </Icon>
);

export const RunsIcon = () => (
  <Icon>
    <path d="M4 3l8 5-8 5z" />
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

/** The right panel: a window with its right part set apart. */
export const RightPanelIcon = () => (
  <Icon>
    <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
    <path d="M10 2.5v11" />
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

/** A pushpin: a tab kept at the left of the tab bar. */
export const PinIcon = () => (
  <Icon>
    <path d="M9.5 2l4.5 4.5-1.75.5-2.5 2.5-.25 3L8 11 4.5 14.5M8 11 5 8l3-.25 2.5-2.5.5-1.75" />
  </Icon>
);

/** Two windows, the front one out of the back one: a tab in a window of its own. */
export const NewWindowIcon = () => (
  <Icon>
    <rect x="5" y="2" width="9" height="8" rx="1.25" />
    <path d="M5 4.75h9M11 10v2.75a1.25 1.25 0 0 1-1.25 1.25H3.25A1.25 1.25 0 0 1 2 12.75V7.25A1.25 1.25 0 0 1 3.25 6H5" />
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

/** The composer's icons, drawn on a 24px grid and scaled to 16 with the same 1.5px stroke. */
function Icon24({ children }: { children: ReactNode }) {
  return (
    <Icon>
      <g transform="scale(0.6667)" strokeWidth="2.25">
        {children}
      </g>
    </Icon>
  );
}

/** Attach a file: a paper clip. */
export const ClipIcon = () => (
  <Icon24>
    <path d="m20 11-8.5 8.5a5 5 0 0 1-7-7L13 4a3.5 3.5 0 0 1 5 5l-8.5 8.5a2 2 0 0 1-3-3L14 7" />
  </Icon24>
);

/** A picture. */
export const ImageIcon = () => (
  <Icon24>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <circle cx="9" cy="10" r="1.6" />
    <path d="m21 16-5-5-9 9" />
  </Icon24>
);

/** A screenshot: the four corners of a capture. */
export const ScreenIcon = () => (
  <Icon24>
    <path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3" />
  </Icon24>
);

/** A box (a device). */
export const BoxIcon = () => (
  <Icon24>
    <rect x="3" y="4" width="18" height="16" rx="3" />
    <path d="M8 10h.01M16 10h.01M9 15c1.5 1 4.5 1 6 0" />
  </Icon24>
);

/** A text file. */
export const NoteIcon = () => (
  <Icon24>
    <path d="M6 3h9l4 4v14H6z" />
    <path d="M14 3v5h5M9 13h7M9 17h5" />
  </Icon24>
);

/** A queued message: a clock. */
export const ClockIcon = () => (
  <Icon24>
    <circle cx="12" cy="12" r="8" />
    <path d="M12 8v4l3 2" />
  </Icon24>
);

/** Plan first: a list. */
export const ListIcon = () => (
  <Icon24>
    <path d="M10 6h10M10 12h10M10 18h10M5 6h.01M5 12h.01M5 18h.01" />
  </Icon24>
);

/** Write: a pen. */
export const PenIcon = () => (
  <Icon24>
    <path d="M4 20h4L19 9l-4-4L4 16z" />
  </Icon24>
);

/** Always ask: a question mark in a circle. */
export const AskIcon = () => (
  <Icon24>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .9-1 1.7M12 16.5h.01" />
  </Icon24>
);

/** Without asking: a bolt. */
export const BoltIcon = () => (
  <Icon24>
    <path d="M13 3 5 14h6l-1 7 8-11h-6z" />
  </Icon24>
);

/** A slash command. */
export const SlashIcon = () => (
  <Icon24>
    <path d="M15 4 9 20" />
  </Icon24>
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

/** A tilted square split by a line: Jira, an issue tracker outside Vidar. */
export const JiraIcon = () => (
  <Icon>
    <path d="M8 1.75L14.25 8 8 14.25 1.75 8z" />
    <path d="M8 5.25L10.75 8 8 10.75" />
  </Icon>
);

/** An envelope: mail accounts. */
export const MailIcon = () => (
  <Icon>
    <rect x="1.75" y="3.5" width="12.5" height="9" rx="1.5" />
    <path d="M2.25 4.5L8 8.75l5.75-4.25" />
  </Icon>
);

/** Vidar's own agent: a dial's needle in a circle, the mark without its frame. */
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

/** Two faces side by side: the crew (the Crew page). */
export const CrewIcon = () => (
  <Icon>
    <rect x="1.75" y="6" width="6" height="6" rx="1.9" />
    <rect x="8.25" y="4" width="6" height="6" rx="1.9" />
    <path d="M3.75 8.6v.7M5.75 8.6v.7M10.25 6.6v.7M12.25 6.6v.7" />
  </Icon>
);

/** A target: a bot's goal. */
export const TargetIcon = () => (
  <Icon>
    <circle cx="8" cy="8" r="5.5" />
    <circle cx="8" cy="8" r="2.75" />
    <circle cx="8" cy="8" r="0.4" />
  </Icon>
);

/** A crescent moon: put a bot to sleep. */
export const MoonIcon = () => (
  <Icon>
    <path d="M13.5 9.75A5.5 5.5 0 0 1 6.25 2.5a5.5 5.5 0 1 0 7.25 7.25z" />
  </Icon>
);

/** A sun: wake a bot. */
export const SunIcon = () => (
  <Icon>
    <circle cx="8" cy="8" r="2.75" />
    <path d="M8 1.5v1.25M8 13.25v1.25M1.5 8h1.25M13.25 8h1.25M3.4 3.4l.9.9M11.7 11.7l.9.9M3.4 12.6l.9-.9M11.7 4.3l.9-.9" />
  </Icon>
);

/** Two bars: held, waiting for the owner. */
export const PauseIcon = () => (
  <Icon>
    <path d="M6 4v8M10 4v8" />
  </Icon>
);

/** Two speech bubbles: agents talking to each other (the Conversations page). */
export const TalkIcon = () => (
  <Icon>
    <path d="M1.75 3.25A1.25 1.25 0 0 1 3 2h6a1.25 1.25 0 0 1 1.25 1.25v3.5A1.25 1.25 0 0 1 9 8H5.5L3 10V8a1.25 1.25 0 0 1-1.25-1.25z" />
    <path d="M12.5 6h.5a1.25 1.25 0 0 1 1.25 1.25v3.5A1.25 1.25 0 0 1 13 12v2l-2.5-2H7a1.25 1.25 0 0 1-1.25-1.25V10.5" />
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
 * The Vidar mark: a gauge dial with its needle — the product's one drawn object.
 * The needle takes the signal hue; the dial is ink.
 */
/** Vidar's fang V (`docs/brand`), in a 100-unit box: y 0 is the top of the serifs, y 100 the vertex. */
export const VIDAR_MARK_PATHS = [
  "M-2 0H35V4.5H-2Z",
  "M71 0H101V4.5H71Z",
  "M6.5 4.5H27C26 38 33 68 51.2 100C34 80 15.5 50 6.5 4.5Z",
  "M82.5 4.5H88.4L52.6 100H49.4Z",
] as const;

/** The mark alone, in the current text colour. */
export function Mark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="-3 -2 104 104" fill="currentColor" aria-hidden="true">
      {VIDAR_MARK_PATHS.map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

/** `IDAR` outlined from Cinzel 600, placed after the mark as the wordmark's construction says. */
const IDAR_PATH =
  "M127.5 0L127.5 70L115.3 70L115.3 0L127.5 0ZM115.6 62.7L115.6 70L107.6 70L107.6 69Q107.6 69 108.25 69Q108.9 69 108.9 69Q111.5 69 113.35 67.15Q115.2 65.3 115.3 62.7L115.6 62.7ZM115.6 7.3L115.3 7.3Q115.2 4.7 113.35 2.85Q111.5 1 108.9 1Q108.9 1 108.25 1Q107.6 1 107.6 1L107.6 0L115.6 0L115.6 7.3ZM127.2 62.7L127.5 62.7Q127.6 65.3 129.45 67.15Q131.3 69 133.9 69Q133.9 69 134.5 69Q135.1 69 135.2 69L135.2 70L127.2 70L127.2 62.7ZM127.2 7.3L127.2 0L135.2 0L135.2 1Q135.1 1 134.5 1Q133.9 1 133.9 1Q131.3 1 129.45 2.85Q127.6 4.7 127.5 7.3L127.2 7.3ZM210.1 0Q221.5 0 229.95 4.25Q238.4 8.5 243 16.4Q247.6 24.3 247.6 35Q247.6 45.7 243 53.55Q238.4 61.4 229.95 65.7Q221.5 70 210.1 70L187.1 70L187 66.2Q188.9 66.2 191.75 66.2Q194.6 66.2 197.65 66.2Q200.7 66.2 203.35 66.2Q206 66.2 207.65 66.2Q209.3 66.2 209.3 66.2Q217 66.2 222.55 62.35Q228.1 58.5 231.2 51.5Q234.3 44.5 234.3 35Q234.3 25.5 231.2 18.5Q228.1 11.5 222.5 7.65Q216.9 3.8 209.3 3.8Q209.3 3.8 207.55 3.8Q205.8 3.8 203.05 3.8Q200.3 3.8 197.1 3.8Q193.9 3.8 190.95 3.8Q188 3.8 186 3.8L186 0L210.1 0ZM194.5 0L194.5 70L182.3 70L182.3 0L194.5 0ZM182.6 62.7L182.6 70L174.6 70L174.6 69Q174.6 69 175.25 69Q175.9 69 175.9 69Q178.5 69 180.35 67.15Q182.2 65.3 182.3 62.7L182.6 62.7ZM182.6 7.3L182.3 7.3Q182.3 4.7 180.4 2.85Q178.5 1 175.9 1Q175.9 1 175.3 1Q174.7 1 174.7 1L174.6 0L182.6 0L182.6 7.3ZM317.5 -1.8L349.1 69.4L334.3 69.4L312.8 14.2L317.5 -1.8ZM296 62.7Q295.2 64.7 295.7 66.1Q296.2 67.5 297.4 68.25Q298.6 69 299.8 69L300.7 69L300.7 70L279.7 70L279.7 69Q279.7 69 280.15 69Q280.6 69 280.6 69Q282.9 69 285.35 67.55Q287.8 66.1 289.4 62.7L296 62.7ZM317.5 -1.8L318 8.7L293.1 69.7L286.3 69.7L312.1 10.4Q312.3 10 312.95 8.45Q313.6 6.9 314.45 4.9Q315.3 2.9 315.9 1.05Q316.5 -0.8 316.6 -1.8L317.5 -1.8ZM329.2 45L329.2 48.8L299.1 48.8L299.1 45L329.2 45ZM331.7 62.7L346.1 62.7Q347.7 66.1 350.15 67.55Q352.6 69 354.9 69Q354.9 69 355.3 69Q355.7 69 355.7 69L355.7 70L327 70L327 69L327.9 69Q329.8 69 331.3 67.35Q332.8 65.7 331.7 62.7ZM407 0L420.3 0Q424.8 0 428.85 1.1Q432.9 2.2 436 4.5Q439.1 6.8 440.85 10.35Q442.6 13.9 442.6 18.8Q442.6 23.2 440.7 27.5Q438.8 31.8 435.1 34.65Q431.4 37.5 426 37.9Q428.7 38.8 431.15 41.25Q433.6 43.7 435.2 46.1Q435.3 46.2 436.45 47.95Q437.6 49.7 439.3 52.2Q441 54.7 442.85 57.2Q444.7 59.7 446.1 61.4Q448.3 64 450.15 65.65Q452 67.3 454.1 68.15Q456.2 69 458.9 69L458.9 70L450.6 70Q445.4 70 441.35 68.9Q437.3 67.8 434.3 65.6Q431.3 63.4 429.1 60.1Q428.5 59.2 427.4 57.35Q426.3 55.5 425 53.2Q423.7 50.9 422.45 48.75Q421.2 46.6 420.35 44.9Q419.5 43.2 419.2 42.5Q417.6 39.6 415.7 37.8Q413.8 36 411.6 35.8L411.6 34.8Q411.8 34.8 412.9 34.85Q414 34.9 415.4 34.8Q418.1 34.7 420.85 33.8Q423.6 32.9 425.8 30.45Q428 28 429 23.6Q429.2 22.7 429.4 21.3Q429.6 19.9 429.5 18.4Q429.2 11.4 425.9 7.8Q422.6 4.2 417.5 4Q415.6 3.9 413.5 3.95Q411.4 4 409.85 4Q408.3 4 408 4Q408 3.9 407.75 2.9Q407.5 1.9 407.25 0.95Q407 0 407 0ZM408.3 0L408.3 70L396.1 70L396.1 0L408.3 0ZM396.4 62.7L396.4 70L388.4 70L388.4 69Q388.5 69 389.05 69Q389.6 69 389.7 69Q392.3 69 394.15 67.15Q396 65.3 396.1 62.7L396.4 62.7ZM396.4 7.3L396.1 7.3Q396 4.7 394.15 2.85Q392.3 1 389.7 1Q389.6 1 389.05 1Q388.5 1 388.4 1L388.4 0L396.4 0L396.4 7.3ZM408 62.7L408.3 62.7Q408.3 65.3 410.2 67.15Q412.1 69 414.7 69Q414.8 69 415.35 69Q415.9 69 415.9 69L415.9 70L408 70L408 62.7Z";

/** The wordmark: the mark as the V of `VIDAR` in Cinzel, in the current text colour. */
export function Wordmark({ height = 16, title = "Vidar" }: { height?: number; title?: string }) {
  return (
    <svg
      height={height}
      width={(height * 458) / 75}
      viewBox="0 -3 458 75"
      fill="currentColor"
      role="img"
      aria-label={title}
    >
      <g className="wordmark-mark" transform="scale(.7) translate(3 0)">
        {VIDAR_MARK_PATHS.map((d) => (
          <path key={d} d={d} />
        ))}
      </g>
      <path d={IDAR_PATH} />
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

/** Memory cards: a card with another behind it. */
export const CardsIcon = () => (
  <Icon24>
    <rect x="4" y="8" width="12" height="12" rx="2.5" />
    <path d="M8 4.5h9.5A2.5 2.5 0 0 1 20 7v9.5M7.5 12.5h5M7.5 16h3" />
  </Icon24>
);

/** Private: a padlock. */
export const LockIcon = () => (
  <Icon24>
    <rect x="5" y="11" width="14" height="9" rx="2" />
    <path d="M8 11V8a4 4 0 0 1 8 0v3" />
  </Icon24>
);

/** About this: an i in a circle. */
export const InfoIcon = () => (
  <Icon24>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 11v5M12 8h.01" />
  </Icon24>
);

/** Order: an arrow down beside shrinking lines. */
export const SortIcon = () => (
  <Icon24>
    <path d="M7 4v16M3 16l4 4 4-4M14 6h7M14 12h5M14 18h3" />
  </Icon24>
);

/** A link: two chain rings. */
export const LinkIcon = () => (
  <Icon24>
    <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" />
    <path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />
  </Icon24>
);

/** Take back: an arrow turning back. */
export const UndoIcon = () => (
  <Icon24>
    <path d="M9 14 4 9l5-5" />
    <path d="M4 9h10a6 6 0 0 1 0 12h-3" />
  </Icon24>
);

/** A table: a grid. */
export const TableIcon = () => (
  <Icon24>
    <rect x="3" y="5" width="18" height="14" rx="2" />
    <path d="M3 10h18M3 15h18M9 5v14M15 5v14" />
  </Icon24>
);

/** A photo: a camera. */
export const CameraIcon = () => (
  <Icon24>
    <path d="M4 8h3l2-3h6l2 3h3v11H4z" />
    <circle cx="12" cy="13" r="3.5" />
  </Icon24>
);

/** Text formatting: a large and a small a. */
export const FormatIcon = () => (
  <Icon24>
    <path d="M3 18 8 6l5 12M5 14h6M15 12.5a2.5 2.5 0 1 1 5 0V18M20 15.5a2.5 2.5 0 1 1-2.5-2.5" />
  </Icon24>
);

/** Linked cards: three dots joined. */
export const GraphIcon = () => (
  <Icon24>
    <circle cx="6" cy="7" r="2.5" />
    <circle cx="18" cy="6" r="2.5" />
    <circle cx="12" cy="18" r="2.5" />
    <path d="M8.3 8.2 10.8 15.8M15.8 7.3 13.2 15.9M8.5 6.8h7" />
  </Icon24>
);

/** A pull request: a branch's commits with an arrow back into the line they leave. */
export const PullRequestIcon = () => (
  <Icon>
    <circle cx="4" cy="3.5" r="1.5" />
    <circle cx="4" cy="12.5" r="1.5" />
    <circle cx="12" cy="12.5" r="1.5" />
    <path d="M4 5v6M12 11V6.5a1.5 1.5 0 0 0-1.5-1.5H7.5M9 3.25 7.25 5 9 6.75" />
  </Icon>
);

/** A merge: a branch joining the line again. */
export const MergeIcon = () => (
  <Icon>
    <circle cx="4" cy="3.5" r="1.5" />
    <circle cx="4" cy="12.5" r="1.5" />
    <circle cx="12" cy="8" r="1.5" />
    <path d="M4 5v6M4 5c0 2.5 2.5 3 6.5 3" />
  </Icon>
);

/** A release on its way: a small truck. */
export const TruckIcon = () => (
  <Icon>
    <path d="M1.5 4h8v7h-8zM9.5 6.5h2.75l2.25 2.25V11H9.5" />
    <circle cx="4.5" cy="12" r="1.25" />
    <circle cx="11.5" cy="12" r="1.25" />
  </Icon>
);
