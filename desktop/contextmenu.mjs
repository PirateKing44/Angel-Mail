// The right-click menu in the Mac app. Electron has none of its own, so a word underlined as
// misspelled offered no fix. Pure (no electron import, tested in test/desktop.test.ts): it turns
// Electron's context-menu params into a list of items; main.mjs makes them a Menu.

export const MAX_SUGGESTIONS = 6;
const LOOK_UP_MAX = 40;

const sep = { type: "separator" };

function decodeSafe(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** Items for one right-click. `action` items are run by main.mjs; `role` items are Electron's own. */
export function contextMenuItems(params = {}, { mac = true } = {}) {
  const flags = params.editFlags || {};
  const editable = !!params.isEditable;
  const selection = String(params.selectionText || "").trim();
  const groups = [];

  // Spelling first, where the click is on an underlined word.
  const word = editable ? String(params.misspelledWord || "") : "";
  if (word) {
    const guesses = [...new Set((params.dictionarySuggestions || []).filter((s) => typeof s === "string" && s && s !== word))].slice(0, MAX_SUGGESTIONS);
    groups.push([
      ...(guesses.length ? guesses.map((s) => ({ label: s, action: "replace", word: s })) : [{ label: "No suggestions", enabled: false }]),
      { label: "Add to Dictionary", action: "learn", word },
    ]);
  }

  const link = String(params.linkURL || "");
  if (/^(https?:|mailto:)/i.test(link)) {
    const mail = /^mailto:/i.test(link);
    // A mailto: link copies the address alone, without "mailto:" or a ?subject=.
    const url = mail ? decodeSafe(link.slice(7).split("?")[0]) : link;
    groups.push([{ label: mail ? "Copy Email Address" : "Copy Link", action: "copyLink", url }]);
  }

  if (editable) {
    groups.push([
      { role: "undo", enabled: flags.canUndo !== false },
      { role: "redo", enabled: flags.canRedo !== false },
    ]);
    groups.push([
      { role: "cut", enabled: flags.canCut !== false },
      { role: "copy", enabled: flags.canCopy !== false },
      { role: "paste", enabled: flags.canPaste !== false },
      { role: "pasteAndMatchStyle", enabled: flags.canPaste !== false },
      { role: "selectAll", enabled: flags.canSelectAll !== false },
    ]);
  } else if (selection) {
    groups.push([{ role: "copy" }]);
  }

  if (mac && selection && selection.length <= LOOK_UP_MAX && !selection.includes("\n")) {
    groups.push([{ label: `Look Up “${selection}”`, action: "lookUp" }]);
  }

  return groups.flatMap((g, i) => (i ? [sep, ...g] : g));
}
