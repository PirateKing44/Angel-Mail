"use client";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Person } from "@/lib/types.ts";
import { FIELD_LABEL, RECIPIENT_FIELDS, openQuote, personText, textPeople, type RecipientField } from "@/lib/recipient.ts";
import { highlight, matchContacts } from "@/lib/contacts.ts";
import { copyText } from "./clipboard.ts";
import { useRecipientDrag } from "./RecipientDrag.tsx";

type Props = {
  guests: Person[];
  onChange: (guests: Person[]) => void;
  // Offered while typing (lib/contacts.ts matchContacts): the composer's contacts ranked by `score`,
  // or a meeting's people from the thread, offered again after they are removed.
  suggestions: (Person & { score?: number })[];
  variant?: "guest" | "recipient"; // recipient: the composer's bubble (name, outline, ×), no avatar
  placeholder?: string;
  onText?: (text: string) => void; // what's typed but not yet a bubble, so Send can include it
  inputRef?: React.Ref<HTMLInputElement>;
  onNotice?: (msg: string) => void; // a toast, e.g. after copying an address
  onNewEmail?: (p: Person) => void; // the bubble card's "New email": a fresh composer to this person
  // The composer's To, Cc or Bcc: inside a RecipientDrag its bubbles can be dragged to another field,
  // and the card offers "Move to …".
  field?: RecipientField;
};

export const validEmail = (e: string) => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(e);
const label = (p: Person) => p.name || p.email;
const initial = (p: Person) => (p.name || p.email).trim().charAt(0).toUpperCase();

// Guests as bubbles: each person is a chip with an × to remove,
// and typing (or pasting a list) adds more. Enter, Tab, comma or semicolon turns the text into a
// chip; Backspace in the empty box removes the last one.
// Clicking (or tapping) a bubble selects it and opens its card: the full address, Edit, Copy,
// New email and Remove. Double-click or Enter edits it in place as "Name <email>" text. With a
// bubble selected, ← → move between bubbles, Backspace/Delete remove it, ⌘C copies the address.
// In the composer a bubble can be dragged to another of To, Cc and Bcc (components/RecipientDrag.tsx).
export function GuestInput({ guests, onChange, suggestions, variant = "guest", placeholder, onText, inputRef, onNotice, onNewEmail, field }: Props) {
  const ctx = useRecipientDrag();
  const drag = field ? ctx : null;
  const [text, setTextState] = useState("");
  const setText = (v: string) => {
    setTextState(v);
    onText?.(v);
  };
  const [pick, setPick] = useState(0);
  const [moved, setMoved] = useState(false); // ↑ ↓ used: Enter takes the highlighted row even over a typed address
  const [hidden, setHidden] = useState(false); // Escape closed the list until the text changes
  const input = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const chips = useRef(new Map<string, HTMLSpanElement>());
  const [card, setCard] = useState<string | null>(null); // email of the bubble whose card is open
  const [cardPos, setCardPos] = useState({ x: 0, y: 0 });
  const cardEl = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);
  // One bubble at a time turns back into text; the original stays in the list until it's done.
  const [editing, setEditingState] = useState<{ email: string; text: string } | null>(null);
  const editingRef = useRef(editing);
  const setEditing = (v: typeof editing) => {
    editingRef.current = v;
    setEditingState(v);
  };

  const matches = useMemo(() => {
    if (hidden || editing) return [];
    return matchContacts(suggestions, text, new Set(guests.map((g) => g.email.toLowerCase())));
  }, [text, suggestions, guests, hidden, editing]);

  const add = (people: Person[]) => {
    const next = [...guests];
    for (const p of people) if (p.email && !next.some((g) => g.email === p.email)) next.push(p);
    onChange(next);
    setText("");
    setPick(0);
    setMoved(false);
    setHidden(false);
  };
  // Enter, Tab, comma: the highlighted suggestion, unless a whole address was typed that isn't it
  // (and the arrows weren't used), which goes in as typed.
  const commit = () => {
    const typedAddress = textPeople(text).length === 1 && validEmail(text.trim()) ? text.trim().toLowerCase() : "";
    const m = matches[pick];
    if (m && (moved || !typedAddress || m.email.toLowerCase() === typedAddress)) return add([m]);
    if (text.trim()) add(textPeople(text));
  };
  const focusInput = () => input.current?.focus();
  const focusChip = (email: string | undefined) => (email ? chips.current.get(email)?.focus() : focusInput());
  const remove = (email: string) => {
    onChange(guests.filter((g) => g.email !== email));
    setCard(null);
    focusInput();
  };

  // ---- the card ----
  const openCard = (email: string) => {
    setCopied(false);
    setCard(email);
  };
  // Placed under its bubble, kept inside the field (the phone layout shows it as a bottom sheet).
  useLayoutEffect(() => {
    if (!card) return;
    const chip = chips.current.get(card);
    const b = box.current;
    if (!chip || !b) return setCard(null);
    const w = cardEl.current?.offsetWidth || 340;
    setCardPos({ x: Math.max(0, Math.min(chip.offsetLeft, b.clientWidth - w)), y: chip.offsetTop + chip.offsetHeight + 6 });
  }, [card, guests]);
  // A bubble being dragged: no card in the way, or it would cover the field below and take the drop.
  const dragging = !!drag?.dragging;
  useEffect(() => {
    if (dragging) setCard(null);
  }, [dragging]);
  // A tap or click anywhere else closes it.
  useEffect(() => {
    if (!card) return;
    const away = (e: PointerEvent) => {
      const t = e.target as Node;
      if (cardEl.current?.contains(t) || chips.current.get(card)?.contains(t)) return;
      setCard(null);
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [card]);

  const copy = async (p: Person) => {
    const ok = await copyText(p.email);
    if (!ok) return onNotice ? onNotice("Couldn't copy the address") : undefined;
    if (onNotice) {
      onNotice(`Copied ${p.email}`);
      setCard(null);
      focusChip(p.email);
    } else setCopied(true);
  };

  // ---- editing in place ----
  const startEdit = (p: Person) => {
    setCard(null);
    setEditing({ email: p.email, text: personText(p) });
  };
  const finishEdit = (keep = true) => {
    const e = editingRef.current;
    if (!e) return;
    setEditing(null);
    if (keep) {
      const people = textPeople(e.text);
      const i = guests.findIndex((g) => g.email === e.email);
      const others = guests.filter((g) => g.email !== e.email);
      const fresh = people.filter((p, k) => !others.some((g) => g.email === p.email) && people.findIndex((q) => q.email === p.email) === k);
      const next = [...others];
      next.splice(i < 0 ? next.length : i, 0, ...fresh);
      onChange(next);
    }
    requestAnimationFrame(focusInput);
  };

  const chipKey = (e: React.KeyboardEvent, g: Person, i: number) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "c") {
      e.preventDefault();
      copy(g);
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return; // ⌘Enter still sends
    const done = () => (e.preventDefault(), e.stopPropagation());
    if (e.key === "ArrowLeft") (done(), setCard(null), focusChip(guests[Math.max(0, i - 1)].email));
    else if (e.key === "ArrowRight") (done(), setCard(null), focusChip(guests[i + 1]?.email));
    else if (e.key === "Backspace" || e.key === "Delete") (done(), remove(g.email));
    else if (e.key === "Enter") (done(), startEdit(g));
    else if (e.key === " ") (done(), card === g.email ? setCard(null) : openCard(g.email));
    else if (e.key === "Escape") {
      done(); // the composer must not close
      if (card) setCard(null);
      else focusInput();
    } else if (e.key.length === 1) {
      // Typing with a bubble selected goes back to the text box.
      setCard(null);
      focusInput();
    }
  };

  const shown = card ? guests.find((g) => g.email === card) : undefined;

  return (
    <div
      ref={box}
      className={variant === "recipient" ? "guest-box recipients" : "guest-box"}
      onMouseDown={(e) => e.target === e.currentTarget && (e.preventDefault(), focusInput())}
    >
      {guests.map((g, i) =>
        editing?.email === g.email ? (
          <input
            key={g.email}
            className="chip-edit"
            autoFocus
            value={editing.text}
            size={Math.max(10, editing.text.length + 1)}
            inputMode="email"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            aria-label="Edit recipient"
            onChange={(e) => {
              const v = e.target.value;
              editingRef.current = { email: g.email, text: v };
              setEditingState(editingRef.current);
            }}
            onBlur={() => finishEdit()}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                // Finish the edit first so Send can't go to the old address; press ⌘Enter again to send.
                e.preventDefault();
                e.stopPropagation();
                finishEdit();
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                finishEdit(false);
              } else if (e.key === "Enter" || e.key === "Tab" || e.key === ";" || (e.key === "," && !openQuote(editing.text))) {
                e.preventDefault();
                finishEdit();
              }
            }}
          />
        ) : (
          <span
            key={g.email}
            ref={(el) => {
              if (el) chips.current.set(g.email, el);
              else chips.current.delete(g.email);
            }}
            className={`guest-chip${validEmail(g.email) ? "" : " invalid"}${card === g.email ? " open" : ""}${drag ? " movable" : ""}${
              drag?.dragging?.field === field && drag?.dragging?.email === g.email ? " lifted" : ""
            }`}
            data-email={g.name ? g.email : undefined}
            data-chip=""
            onPointerDown={drag && field ? (e) => drag.begin(e, field, g) : undefined}
            tabIndex={-1}
            role="button"
            aria-haspopup="dialog"
            aria-expanded={card === g.email}
            aria-label={`${personText(g)}${validEmail(g.email) ? "" : ", not a valid address"}`}
            onClick={(e) => {
              if ((e.target as HTMLElement).closest("button")) return;
              if (card === g.email) setCard(null);
              else openCard(g.email);
            }}
            onDoubleClick={(e) => {
              if ((e.target as HTMLElement).closest("button")) return;
              startEdit(g);
            }}
            onKeyDown={(e) => chipKey(e, g, i)}
          >
            {variant === "guest" && <span className="guest-avatar">{initial(g)}</span>}
            <span className="guest-name">{label(g)}</span>
            <button type="button" tabIndex={-1} aria-label={`Remove ${label(g)}`} onClick={() => remove(g.email)}>
              ×
            </button>
          </span>
        ),
      )}
      {shown && (
        <div
          ref={cardEl}
          className="chip-card"
          role="dialog"
          aria-label={personText(shown)}
          style={{ "--x": `${cardPos.x}px`, "--y": `${cardPos.y}px` } as React.CSSProperties}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              setCard(null);
              focusChip(shown.email);
            }
          }}
        >
          <div className="chip-card-who">
            <span className="guest-avatar">{initial(shown)}</span>
            <span className="chip-card-text">
              {shown.name && <span className="chip-card-name">{shown.name}</span>}
              <span className="chip-card-email">{shown.email}</span>
            </span>
          </div>
          {!validEmail(shown.email) && <div className="chip-card-warn">This isn't a valid email address. Edit it before sending.</div>}
          <div className="chip-card-actions">
            <button type="button" onClick={() => startEdit(shown)}>
              Edit
            </button>
            <button type="button" onClick={() => copy(shown)}>
              {copied ? "Copied" : "Copy email"}
            </button>
            {drag &&
              field &&
              RECIPIENT_FIELDS.filter((f) => f !== field).map((f) => (
                <button
                  type="button"
                  key={f}
                  onClick={() => {
                    setCard(null);
                    drag.move(shown.email, field, f);
                  }}
                >
                  Move to {FIELD_LABEL[f]}
                </button>
              ))}
            {onNewEmail && validEmail(shown.email) && (
              <button
                type="button"
                onClick={() => {
                  setCard(null);
                  onNewEmail(shown);
                }}
              >
                New email
              </button>
            )}
            <button type="button" className="danger" onClick={() => remove(shown.email)}>
              Remove
            </button>
          </div>
        </div>
      )}
      <span className="guest-entry">
        <input
          ref={(el) => {
            input.current = el;
            if (typeof inputRef === "function") inputRef(el);
            else if (inputRef) (inputRef as React.MutableRefObject<HTMLInputElement | null>).current = el;
          }}
          value={text}
          inputMode="email"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder={placeholder ?? (guests.length ? "Add guest" : "Add guests by name or email")}
          onChange={(e) => {
            const v = e.target.value;
            if (/[,;]\s*$/.test(v) && v.replace(/[,;\s]/g, "") && !openQuote(v)) return add(textPeople(v));
            // A space after a whole address makes the bubble too (the iPhone keyboard has no comma key).
            if (/\s$/.test(v) && validEmail(v.trim())) return add(textPeople(v));
            setText(v);
            setPick(0);
            setMoved(false);
            setHidden(false);
          }}
          onBlur={() => text.trim() && validEmail(text.trim()) && commit()}
          onPaste={(e) => {
            const pasted = e.clipboardData.getData("text");
            if (/[,;\n]/.test(pasted)) {
              e.preventDefault();
              add(textPeople(pasted));
            }
          }}
          onKeyDown={(e) => {
            if (e.metaKey || e.ctrlKey) return; // Cmd+Enter creates the event
            const el = e.currentTarget;
            const atStart = el.selectionStart === 0 && el.selectionEnd === 0;
            if (e.key === "ArrowDown" && matches.length) (e.preventDefault(), setMoved(true), setPick((i) => (i + 1) % matches.length));
            else if (e.key === "ArrowUp" && matches.length) (e.preventDefault(), setMoved(true), setPick((i) => (i - 1 + matches.length) % matches.length));
            else if (e.key === "Escape" && matches.length) {
              // Close the list, not the composer.
              e.preventDefault();
              e.stopPropagation();
              setHidden(true);
            }
            else if ((e.key === "Enter" || e.key === ";" || (e.key === "," && !openQuote(text)) || (e.key === "Tab" && text.trim())) && (text.trim() || matches.length)) {
              e.preventDefault();
              commit();
            } else if (e.key === "ArrowLeft" && atStart && guests.length) (e.preventDefault(), focusChip(guests[guests.length - 1].email));
            else if (e.key === "Backspace" && !text && guests.length) remove(guests[guests.length - 1].email);
          }}
        />
        {matches.length > 0 && (
          <div className="guest-suggest" role="listbox" aria-label="Suggestions">
            {matches.map((p, i) => (
              <button
                type="button"
                role="option"
                aria-selected={i === pick}
                tabIndex={-1}
                key={p.email}
                className={i === pick ? "on" : ""}
                onMouseEnter={() => setPick(i)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  add([p]);
                }}
              >
                <span className="guest-avatar">{initial(p)}</span>
                <span className="guest-suggest-text">
                  <span className="guest-suggest-name">
                    <Marked text={p.name || p.email} query={text} />
                  </span>
                  {p.name && (
                    <span className="guest-suggest-email">
                      <Marked text={p.email} query={text} />
                    </span>
                  )}
                </span>
              </button>
            ))}
          </div>
        )}
      </span>
    </div>
  );
}

// The typed part in bold, where it starts a word.
function Marked({ text, query }: { text: string; query: string }) {
  return (
    <>
      {highlight(text, query).map((s, i) => (s.hit ? <b key={i}>{s.text}</b> : <span key={i}>{s.text}</span>))}
    </>
  );
}
