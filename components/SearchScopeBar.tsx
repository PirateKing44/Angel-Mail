"use client";

// Where a search looks (UI.18, lib/searchscope.ts): a row of chips under the search box while
// typing, and above the results, so a search that started in Spam can widen to Everywhere.

import { scopeChoices, scopeLabel, type SearchScope } from "@/lib/searchscope.ts";

export function SearchScopeBar({ start, value, onPick, hint }: { start: SearchScope; value: SearchScope; onPick: (s: SearchScope) => void; hint?: string }) {
  return (
    <div className="search-scope" role="radiogroup" aria-label="Search in">
      <span className="search-scope-label">Search in</span>
      {scopeChoices(start).map((s) => (
        <button
          key={s}
          type="button"
          role="radio"
          aria-checked={s === value}
          className={s === value ? "chip on" : "chip"}
          // Keeps the search box focused while typing.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onPick(s)}
        >
          {scopeLabel(s)}
        </button>
      ))}
      {hint && <span className="search-scope-hint">{hint}</span>}
    </div>
  );
}
