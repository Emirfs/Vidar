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
