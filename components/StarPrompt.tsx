"use client";
import { APP_NAME } from "@/lib/brand.ts";
import { starsText } from "@/lib/starprompt.ts";
import { Icon } from "./icons.tsx";

// The card that asks for a GitHub star once you've got a few things done (lib/starprompt.ts says when).
// Bottom right, clear of the toast. Star opens the repository in the browser (the Mac app hands it to
// the system browser), where the star is one click.
export function StarPrompt({ url, stars, onStar, onLater }: { url: string; stars: number; onStar: () => void; onLater: () => void }) {
  return (
    <div className="star-prompt" role="dialog" aria-label="Star on GitHub">
      <button className="star-close" onClick={onLater} aria-label="Not now" title="Not now">
        <Icon name="close" size={12} />
      </button>
      <div className="star-head">
        <span className="star-badge" aria-hidden>
          <Icon name="star" size={15} fill />
        </span>
        <strong>Enjoying {APP_NAME}?</strong>
      </div>
      <p>It&rsquo;s open source. A star on GitHub helps other people find it.</p>
      <div className="star-actions">
        <a className="btn primary star-btn" href={url} target="_blank" rel="noopener noreferrer" onClick={onStar}>
          <Icon name="star" size={13} fill />
          Star on GitHub
          {stars > 0 && <span className="star-count">{starsText(stars)}</span>}
        </a>
        <button className="link-btn" onClick={onLater}>
          Not now
        </button>
      </div>
    </div>
  );
}

// The box that stays at the bottom of the right-hand panel (and of the phone's folder drawer) until a
// star is given on this device. Quieter than the card: one line and the button.
export function StarBox({ url, stars, onStar, className = "" }: { url: string; stars: number; onStar: () => void; className?: string }) {
  return (
    <div className={`star-box ${className}`.trim()}>
      <p>
        <Icon name="star" size={13} fill />
        <span>{APP_NAME} is open source. A star helps other people find it.</span>
      </p>
      <a className="btn star-btn star-box-btn" href={url} target="_blank" rel="noopener noreferrer" onClick={onStar}>
        <Icon name="star" size={13} fill />
        Star on GitHub
        {stars > 0 && <span className="star-count">{starsText(stars)}</span>}
      </a>
    </div>
  );
}
