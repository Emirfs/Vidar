/**
 * Turkish text for the app, by its English source text (see `i18n.tsx`). One file per area of the app so
 * each stays small; `i18n.test.ts` checks every `t("…")` in the code has its line here and that the
 * placeholders match. This and the files beside it are the only Turkish in the repo: product text the user
 * reads, not code or docs. The sidebar's and the CAD pane's lines come last, so their names win.
 */
import { CAD } from "./tr/cad.ts";
import { CONVERSATION } from "./tr/conversation.ts";
import { CREW } from "./tr/crew.ts";
import { DEVICES } from "./tr/devices.ts";
import { FIELD } from "./tr/field.ts";
import { GITHUB } from "./tr/github.ts";
import { IMPORTS } from "./tr/imports.ts";
import { MAIL } from "./tr/mail.ts";
import { NOTES } from "./tr/notes.ts";
import { PCB } from "./tr/pcb.ts";
import { PLACES } from "./tr/places.ts";
import { PREVIEW } from "./tr/preview.ts";
import { SETTINGS } from "./tr/settings.ts";
import { SHELL } from "./tr/shell.ts";
import { TODAY } from "./tr/today.ts";
import { USAGE } from "./tr/usage.ts";
import { WORK } from "./tr/work.ts";

export const TR: Readonly<Record<string, string>> = {
  ...SHELL,
  ...CONVERSATION,
  ...WORK,
  ...SETTINGS,
  ...FIELD,
  ...DEVICES,
  ...IMPORTS,
  ...MAIL,
  ...GITHUB,
  ...CAD,
  ...PCB,
  ...PREVIEW,
  ...CREW,
  ...TODAY,
  ...NOTES,
  ...USAGE,
  ...PLACES,
};
