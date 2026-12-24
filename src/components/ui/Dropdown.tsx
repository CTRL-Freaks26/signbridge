import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

export type DropdownOption<T extends string | number> = { value: T; label: string };

type DropdownProps<T extends string | number> = {
  /** Shown above the button (or beside it with `compact`). Also the name a screen reader reads. */
  label: ReactNode;
  value: T;
  options: DropdownOption<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  /** A small button in a row of controls, like the signing speed. */
  compact?: boolean;
  /** Hide the label on narrow screens; it is still read out. */
  hideLabelOnPhone?: boolean;
};

/** Room kept between the list and the edge of the screen. */
const EDGE = 12;
/** Typing letters quickly jumps to the option that starts with them. */
const TYPE_AHEAD_MS = 600;

/**
 * Our own dropdown, drawn like the rest of the app instead of the browser's.
 * It follows the WAI-ARIA "select-only combobox" pattern: a button that opens a list, arrow keys
 * to move, Enter or Space to choose, Escape to close, Home and End, and typing to jump.
 * The list is placed on the screen itself (position: fixed), so a sheet or a scrolling area never
 * cuts it off, and it opens upwards when there is no room below.
 */
export function Dropdown<T extends string | number>({
  label,
  value,
  options,
  onChange,
  disabled = false,
  compact = false,
  hideLabelOnPhone = false,
}: DropdownProps<T>) {
  const id = useId();
  const button = useRef<HTMLButtonElement | null>(null);
  const list = useRef<HTMLUListElement | null>(null);
  const [open, setOpen] = useState(false);
  /** The option the keyboard is on while the list is open. */
  const [active, setActive] = useState(0);
  const [place, setPlace] = useState<{ left: number; width: number; top?: number; bottom?: number; maxHeight: number } | null>(null);
  const typed = useRef({ text: "", at: 0 });

  const chosen = Math.max(0, options.findIndex((o) => o.value === value));
  const current = options[chosen];

  const show = (at = chosen) => {
    if (disabled || options.length === 0) return;
    setActive(at);
    setOpen(true);
  };
  const hide = useCallback((focusButton = true) => {
    setOpen(false);
    if (focusButton) button.current?.focus();
  }, []);
  const choose = (at: number) => {
    const option = options[at];
    if (option && option.value !== value) onChange(option.value);
    hide();
  };

  // Place the list under the button, or above it when there is more room there.
  const measure = useCallback(() => {
    const box = button.current?.getBoundingClientRect();
    if (!box) return;
    const below = window.innerHeight - box.bottom - EDGE;
    const above = box.top - EDGE;
    const width = Math.max(box.width, compact ? 160 : 0);
    const left = Math.min(Math.max(EDGE, box.left), window.innerWidth - width - EDGE);
    const wanted = Math.min(options.length * 48 + 12, 320);
    if (below >= Math.min(wanted, 200) || below >= above) {
      setPlace({ left, width, top: box.bottom + 6, maxHeight: Math.max(below - 6, 120) });
    } else {
      setPlace({ left, width, bottom: window.innerHeight - box.top + 6, maxHeight: Math.max(above - 6, 120) });
    }
  }, [compact, options.length]);

  useLayoutEffect(() => {
    if (!open) return;
    measure();
  }, [open, measure]);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!button.current?.contains(target) && !list.current?.contains(target)) hide(false);
    };
    // Scrolling the page moves the button; scrolling inside the list does not.
    const scrolled = (e: Event) => {
      if (!list.current?.contains(e.target as Node)) measure();
    };
    document.addEventListener("pointerdown", away, true);
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", scrolled, true);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", scrolled, true);
    };
  }, [open, hide, measure]);

  // Keep the option the keyboard is on in view.
  useEffect(() => {
    if (!open) return;
    list.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [open, active, place]);

  const jumpTo = (key: string) => {
    const now = Date.now();
    const text = (now - typed.current.at < TYPE_AHEAD_MS ? typed.current.text : "") + key.toLowerCase();
    typed.current = { text, at: now };
    const from = open ? active : chosen;
    const order = [...options.keys()].map((i) => (from + (text.length === 1 ? 1 : 0) + i) % options.length);
    const found = order.find((i) => options[i].label.toLowerCase().startsWith(text));
    if (found === undefined) return;
    if (open) setActive(found);
    else if (options[found].value !== value) onChange(options[found].value);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    const last = options.length - 1;
    const move = (to: number) => {
      e.preventDefault();
      if (!open) show(to);
      else setActive(to);
    };
    switch (e.key) {
      case "ArrowDown":
        if (e.altKey) return move(chosen);
        return move(open ? Math.min(active + 1, last) : chosen);
      case "ArrowUp":
        if (e.altKey && open) {
          e.preventDefault();
          return choose(active);
        }
        return move(open ? Math.max(active - 1, 0) : chosen);
      case "Home":
        return move(0);
      case "End":
        return move(last);
      case "PageDown":
        return open ? move(Math.min(active + 10, last)) : undefined;
      case "PageUp":
        return open ? move(Math.max(active - 10, 0)) : undefined;
      case "Enter":
      case " ":
        e.preventDefault();
        if (e.key === " " && Date.now() - typed.current.at < TYPE_AHEAD_MS) return jumpTo(" ");
        return open ? choose(active) : show();
      case "Escape":
        if (!open) return;
        // Close only the list, not the sheet around it.
        e.preventDefault();
        e.stopPropagation();
        return hide();
      case "Tab":
        if (open) choose(active);
        return;
      default:
        if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) jumpTo(e.key);
    }
  };

  const labelId = `${id}-label`;
  const listId = `${id}-list`;
  const optionId = (i: number) => `${id}-option-${i}`;

  return (
    <div className={compact ? "dropdown is-compact" : "field dropdown"}>
      {/* Like a real label: clicking it moves to the button. */}
      <span
        id={labelId}
        className={hideLabelOnPhone ? "dropdown-label is-phone-hidden" : "dropdown-label"}
        onClick={() => button.current?.focus()}
      >
        {label}
      </span>
      <button
        ref={button}
        type="button"
        role="combobox"
        className="dropdown-button"
        aria-labelledby={labelId}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open ? optionId(active) : undefined}
        disabled={disabled}
        onClick={() => (open ? hide() : show())}
        onKeyDown={onKeyDown}
      >
        <span className="dropdown-value">{current?.label ?? ""}</span>
        <svg className="dropdown-arrow" viewBox="0 0 12 8" aria-hidden="true">
          <path d="M1.5 1.5 6 6l4.5-4.5" />
        </svg>
      </button>
      <ul
        ref={list}
        id={listId}
        role="listbox"
        aria-labelledby={labelId}
        className="dropdown-list"
        hidden={!open || !place}
        style={place ? { left: place.left, width: place.width, top: place.top, bottom: place.bottom, maxHeight: place.maxHeight } : undefined}
        tabIndex={-1}
      >
        {options.map((option, i) => (
          <li
            key={String(option.value)}
            id={optionId(i)}
            role="option"
            aria-selected={i === chosen}
            className={i === active ? "dropdown-option is-active" : "dropdown-option"}
            // Keep focus on the button, so the keyboard and the screen reader stay with it.
            onPointerDown={(e) => e.preventDefault()}
            onPointerMove={() => i !== active && setActive(i)}
            onClick={() => choose(i)}
          >
            <span>{option.label}</span>
            {i === chosen && (
              <svg className="dropdown-check" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M5 12.5l4.5 4.5L19 7.5" />
              </svg>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
