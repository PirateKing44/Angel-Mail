// What to press on a sender's unsubscribe page, decided from a snapshot of its controls. Pure, so it
// is unit-tested; lib/unsubclick.ts takes the snapshot in a headless browser and carries the plan out.
//
// The rules are the ones the MCP queue gives agents: press only the sender's own unsubscribe,
// confirm or "unsubscribe from all" control; if an email address is asked for, give the inbox's own
// address; never sign in, create an account, give other personal information or pay.

export type Control = {
  i: number; // index in the snapshot; the browser tags the element with it
  tag: "a" | "button" | "input" | "select" | "textarea";
  type: string; // input type, lowercased ("submit", "checkbox", "email", …); "" for a, select, textarea
  text: string; // visible text, value or label, lowercased and trimmed
  name: string; // name / id / placeholder / autocomplete, lowercased, for recognising fields
  form: number; // index of the enclosing form on the page, -1 if none
  required: boolean;
  checked: boolean;
  filled: boolean; // has a value already
};

export type Plan =
  | { kind: "click"; target: number; label: string; fill: number[]; check: number[] }
  | { kind: "blocked"; reason: string }
  | { kind: "nothing" };

const PRESS = /\bunsubscribe\b|\bunsub\b|opt[\s-]?out|remove me|confirm|^yes\b|stop (all )?(e-?mails|emails|receiving)/;
// Never pressed, whatever else the text says.
const NEVER = /(?<!un)subscri|sign[\s-]?(in|up)|log[\s-]?in|create|register|join|pay|buy|purchase|order|checkout|donate|cancel|keep me|stay|^no\b|don.?t|go back|undo|pause|snooze|less often|fewer|update profile|my account/;
// A preferences page is saved with this once "unsubscribe from all" is ticked.
const SAVE = /^(save|submit|update|apply|continue|done)\b|save (changes|preferences|settings)|update (preferences|settings)/;
const ALL = /unsubscribe (me )?(from )?all|opt[\s-]?out of all|(all|every) (e-?mails|emails|communications|lists|marketing|newsletters)|do not (send|email)|don.?t (send|email)|no (more )?(e-?mails|emails)|remove me from all/;
const REASON = /no longer|too (many|frequent|often)|not interested|never (signed|subscribed)|not relevant|other\b/;

const isPress = (c: Control) => c.tag === "a" || c.tag === "button" || (c.tag === "input" && /^(submit|button|image)$/.test(c.type));
const isEmail = (c: Control) => c.tag === "input" && (c.type === "email" || ((c.type === "text" || c.type === "") && /e-?mail/.test(c.name + " " + c.text)));
const isField = (c: Control) => (c.tag === "input" && !/^(submit|button|image|hidden|checkbox|radio|reset)$/.test(c.type)) || c.tag === "select" || c.tag === "textarea";

export function planUnsubscribe(controls: Control[], pageText: string): Plan {
  const text = pageText.toLowerCase();
  if (controls.some((c) => c.tag === "input" && c.type === "password")) return { kind: "blocked", reason: "The page wants a sign-in." };
  if (controls.some((c) => /cc-|card ?number|cardnumber|cvc|cvv/.test(c.name))) return { kind: "blocked", reason: "The page asks for payment details." };
  if (/captcha|not a robot|verify (that )?you are (a )?human/.test(text) || controls.some((c) => /captcha/.test(c.name))) return { kind: "blocked", reason: "The page has a CAPTCHA." };

  const allBoxes = controls.filter((c) => (c.type === "checkbox" || c.type === "radio") && ALL.test(c.text));
  const score = (c: Control) => {
    if (!isPress(c) || !c.text || c.text.length > 60 || NEVER.test(c.text)) return 0;
    if (ALL.test(c.text) && PRESS.test(c.text)) return 5;
    if (/\bunsubscribe\b|\bunsub\b/.test(c.text)) return 4;
    if (/opt[\s-]?out|remove me|stop (all )?(e-?mails|emails|receiving)/.test(c.text)) return 3;
    if (PRESS.test(c.text)) return 2;
    // "Save" only counts on a preferences page with an "unsubscribe from all" box in the same form.
    if (SAVE.test(c.text) && c.tag !== "a" && allBoxes.some((b) => b.form === c.form)) return 1;
    return 0;
  };
  // Buttons beat links of the same score: a link with "unsubscribe" text is often the one we came from.
  const ranked = controls.map((c) => ({ c, s: score(c) + (c.tag === "a" ? 0 : 0.5) })).filter((x) => x.s >= 1).sort((a, b) => b.s - a.s);
  if (!ranked.length) {
    if (/sign in|log in|create (an |your )?account/.test(text)) return { kind: "blocked", reason: "The page wants a sign-in." };
    return { kind: "nothing" };
  }
  const target = ranked[0].c;
  const inForm = (c: Control) => target.form >= 0 && c.form === target.form;

  const fill: number[] = [];
  const check: number[] = [];
  for (const c of controls.filter(inForm)) {
    if (isEmail(c)) {
      fill.push(c.i);
      continue;
    }
    if (c.type === "checkbox" && ALL.test(c.text) && !c.checked) check.push(c.i);
    if (isField(c) && c.required && !c.filled) {
      const what = /phone|tel|mobile/.test(c.name + c.text) ? "a phone number" : /name/.test(c.name + c.text) ? "a name" : /zip|postal|address/.test(c.name + c.text) ? "an address" : "information besides the email address";
      return { kind: "blocked", reason: `The page asks for ${what}.` };
    }
  }
  // A required "why are you leaving?" question: give the plainest true-enough answer, or stop.
  const radios = controls.filter((c) => inForm(c) && c.type === "radio" && c.required);
  const groups = new Set(radios.map((r) => r.name));
  for (const g of groups) {
    const opts = radios.filter((r) => r.name === g);
    if (opts.some((o) => o.checked)) continue;
    const pick = opts.find((o) => ALL.test(o.text)) || opts.find((o) => REASON.test(o.text));
    if (!pick) return { kind: "blocked", reason: "The page asks a required question with no plain answer." };
    check.push(pick.i);
  }
  if (target.form < 0) for (const b of allBoxes) if (!b.checked && b.type === "checkbox") check.push(b.i);
  return { kind: "click", target: target.i, label: target.text, fill, check: [...new Set(check)] };
}
