/**
 * A chip that opens a searchable list, built like the command palette:
 * focus stays in the search field (a combobox) while the arrow keys move through the options, Enter picks,
 * Escape closes and gives focus back to the chip. The list floats above or below the chip, whichever has
 * room, and is rendered into `<body>` so a pane's clipping never cuts it off.
 */
import {
  type InputHTMLAttributes,
  type ReactNode,
  type Ref,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { locale, t } from "./i18n.tsx";
import { CheckIcon, ChevronIcon } from "./icons.tsx";

export interface PickerOption {
  /** Unique in the list; also part of the option's DOM id. */
  id: string;
  /** The chosen value when it differs from the option's unique DOM id. */
  value?: string;
  label: string;
  /** The heading the option is listed under; options of one group must be next to each other. */
  group: string;
  /** Quiet text after the label: a path, "Needs login". */
  hint?: string;
  /** Listed but not pickable (a model the accounts no longer offer). */
  disabled?: boolean;
}

/**
 * The search field's wiring, for a caller that brings its own field (the folder picker's path input). The
 * caller adds the value and the change handler from the query it is given.
 */
export type PickerInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange"> & {
  ref: Ref<HTMLInputElement>;
};

/** True when every word of the query appears in the text, so "fab 5" finds "Claude Fable 5". */
export function matchesQuery(text: string, query: string): boolean {
  const haystack = text.toLocaleLowerCase();
  return query
    .toLocaleLowerCase()
    .split(/\s+/)
    .every((word) => haystack.includes(word));
}

interface Placement {
  left: number;
  width: number;
  maxHeight: number;
  top?: number;
  bottom?: number;
}

const GAP = 6;
const EDGE = 8;
const PREFERRED_HEIGHT = 380;

/** Below the chip when the list fits there or has more room there than above; above otherwise. */
function place(chip: DOMRect): Placement {
  const width = Math.min(340, window.innerWidth - EDGE * 2);
  const left = Math.max(EDGE, Math.min(chip.left, window.innerWidth - width - EDGE));
  const below = window.innerHeight - chip.bottom - GAP - EDGE;
  const above = chip.top - GAP - EDGE;
  if (below >= PREFERRED_HEIGHT || below >= above)
    return { left, width, top: chip.bottom + GAP, maxHeight: Math.min(PREFERRED_HEIGHT, below) };
  return {
    left,
    width,
    bottom: window.innerHeight - chip.top + GAP,
    maxHeight: Math.min(PREFERRED_HEIGHT, above),
  };
}

export function Picker({
  label,
  showLabel,
  chip,
  chipTitle,
  icon,
  placeholder,
  emptyMessage,
  options,
  current,
  onPick,
  renderInput,
}: {
  /** What is being chosen, e.g. "Folder"; names the chip and the list for screen readers. */
  label: string;
  /** Show the field name beside its value when several choices share a toolbar. */
  showLabel?: boolean;
  /** The chip's text: the current choice. */
  chip: string;
  /** The tooltip of the chip, e.g. the full path. */
  chipTitle?: string;
  icon?: ReactNode;
  placeholder: string;
  emptyMessage?: string;
  /** The options for what is typed; the caller filters, so it can add its own (a typed path). */
  options: (query: string) => PickerOption[];
  /** The option shown as chosen. */
  current?: string;
  onPick: (option: PickerOption, query: string) => void;
  /** Replaces the plain search field; it must pass `field` on to an `<input>` showing `query`. */
  renderInput?: (field: PickerInputProps, query: string, search: (query: string) => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [at, setAt] = useState<Placement>();
  const chipRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();

  const list = open ? options(query) : [];
  const pickable = list.filter((option) => !option.disabled);
  const activeOption = pickable[Math.min(active, pickable.length - 1)];
  const isCurrent = (option: PickerOption) =>
    current !== undefined && (option.value ?? option.id) === current;

  const search = (text: string) => {
    setQuery(text);
    setActive(0);
  };

  const close = (refocus: boolean) => {
    setOpen(false);
    setQuery("");
    setActive(0);
    if (refocus) chipRef.current?.focus();
  };

  const pick = (option: PickerOption | undefined) => {
    if (!option || option.disabled) return;
    onPick(option, query);
    close(true);
  };

  useLayoutEffect(() => {
    if (open && chipRef.current) setAt(place(chipRef.current.getBoundingClientRect()));
  }, [open]);

  // Only once placed: a field that is still hidden cannot take focus.
  useEffect(() => {
    if (open && at) inputRef.current?.focus();
  }, [open, at]);

  // The chosen option is under the cursor when the list opens.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the list opens.
  useEffect(() => {
    if (!open) return;
    const index = pickable.findIndex(isCurrent);
    setActive(Math.max(0, index));
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const away = (event: Event) => {
      const target = event.target as Node;
      if (!popRef.current?.contains(target) && !chipRef.current?.contains(target)) close(false);
    };
    const resize = () => close(false);
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("resize", resize);
    return () => {
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("resize", resize);
    };
  });

  // The active option stays in view while the arrow keys move it.
  useEffect(() => {
    if (!activeOption) return;
    document.getElementById(`${listId}-${activeOption.id}`)?.scrollIntoView({ block: "nearest" });
  }, [activeOption, listId]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((index) => Math.min(index + 1, pickable.length - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((index) => Math.max(index - 1, 0));
    } else if (event.key === "Home" && pickable.length > 0 && !query) {
      event.preventDefault();
      setActive(0);
    } else if (event.key === "End" && pickable.length > 0 && !query) {
      event.preventDefault();
      setActive(pickable.length - 1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      pick(activeOption);
    }
  };

  const field: PickerInputProps = {
    ref: inputRef,
    placeholder,
    role: "combobox",
    "aria-label": t("Search {label}", { label: label.toLocaleLowerCase(locale()) }),
    "aria-expanded": true,
    "aria-controls": listId,
    "aria-autocomplete": "list",
    "aria-activedescendant": activeOption ? `${listId}-${activeOption.id}` : undefined,
    spellCheck: false,
    autoComplete: "off",
    className: "picker-search",
    onKeyDown,
  };

  const groups: { name: string; items: PickerOption[] }[] = [];
  for (const option of list) {
    const last = groups.at(-1);
    if (last?.name === option.group) last.items.push(option);
    else groups.push({ name: option.group, items: [option] });
  }

  return (
    <>
      <button
        ref={chipRef}
        type="button"
        className="chip chip-picker"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t("{label}: {chip}", { label, chip })}
        title={chipTitle}
        onClick={() => (open ? close(true) : setOpen(true))}
      >
        {icon}
        {showLabel && <span className="chip-field">{label}</span>}
        <span className="chip-label">{chip}</span>
        <ChevronIcon />
      </button>
      {open &&
        createPortal(
          <div
            ref={popRef}
            className="picker"
            role="dialog"
            aria-label={t("Choose {label}", { label: label.toLocaleLowerCase(locale()) })}
            data-side={at?.bottom !== undefined ? "above" : "below"}
            style={
              at
                ? { left: at.left, width: at.width, top: at.top, bottom: at.bottom, maxHeight: at.maxHeight }
                : { visibility: "hidden" }
            }
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                close(true);
              }
            }}
            // A click on the list's text keeps focus where it is; only fields and buttons take it.
            onMouseDown={(event) => {
              if (!(event.target as HTMLElement).closest("input, button")) event.preventDefault();
            }}
            // Tabbing out of the list closes it and lands on its chip, the place it was opened from.
            onBlur={(event) => {
              if (!popRef.current?.contains(event.relatedTarget as Node | null)) close(true);
            }}
          >
            {renderInput ? (
              renderInput(field, query, search)
            ) : (
              <input {...field} value={query} onChange={(event) => search(event.target.value)} />
            )}
            <div id={listId} role="listbox" aria-label={label} className="picker-list">
              {list.length === 0 && (
                <p className="picker-empty">
                  {!query.trim() && emptyMessage ? emptyMessage : t("Nothing matches “{query}”.", { query })}
                </p>
              )}
              {groups.map((group) => (
                // biome-ignore lint/a11y/useSemanticElements: a listbox's option groups are role="group"; a fieldset is for form controls.
                <div key={group.name} role="group" aria-label={group.name} className="picker-group">
                  <div className="picker-group-label" aria-hidden="true">
                    {group.name}
                  </div>
                  {group.items.map((option) => (
                    // biome-ignore lint/a11y/useKeyWithClickEvents: keyboard selection goes through the combobox input.
                    <div
                      key={option.id}
                      id={`${listId}-${option.id}`}
                      role="option"
                      tabIndex={-1}
                      className="picker-option"
                      aria-selected={option === activeOption}
                      aria-disabled={option.disabled || undefined}
                      data-current={isCurrent(option) || undefined}
                      onMouseMove={() => {
                        const index = pickable.indexOf(option);
                        if (index >= 0 && index !== active) setActive(index);
                      }}
                      onClick={() => pick(option)}
                    >
                      <span className="picker-option-label">{option.label}</span>
                      {option.hint && <span className="picker-option-hint">{option.hint}</span>}
                      {isCurrent(option) && (
                        <span className="picker-check">
                          <CheckIcon />
                          <span className="visually-hidden">{t("(current)")}</span>
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
