// Small line icons drawn for Sterling Mail (16px, currentColor), used where an icon stands
// instead of a word: row actions, the conversation header, the top bar and the rail.

const paths = {
  copy: "M6 6h7.5v8H6zM3 10H2.5V2H10v1.5",
  minus: "M3 8h10",
  check: "M3.5 8.5l3 3 6-7",
  bolt: "M9 1.5L3.5 9H8l-1 5.5L12.5 7H8z",
  star: "M8 1.8l1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.6l-3.8 2 .7-4.3-3.1-3 4.3-.6z",
  up: "M3.5 10l4.5-4.5 4.5 4.5",
  down: "M3.5 6l4.5 4.5 4.5-4.5",
  back: "M13 8H3m4-4.5L2.5 8 7 12.5",
  compose: "M11 2.5l2.5 2.5L7 11.5H4.5V9zM2.5 14h11",
  search: "M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10zm3.6-1.4L14 14",
  menu: "M2.5 4h11M2.5 8h11M2.5 12h11",
  mail: "M2 3.5h12v9H2zm0 .5l6 4.5L14 4",
  braces: "M5.5 2.5C4 2.5 4 3.5 4 5s-.5 3-2 3c1.5 0 2 1.5 2 3s0 2.5 1.5 2.5m5-11C12 2.5 12 3.5 12 5s.5 3 2 3c-1.5 0-2 1.5-2 3s0 2.5-1.5 2.5",
  link: "M6.5 9.5l3-3M7 4.5l1-1a2.8 2.8 0 0 1 4 4l-1 1m-6 0l-1 1a2.8 2.8 0 0 0 4 4l1-1",
  inbox: "M2 9.5l2-6h8l2 6v3.5H2zm0 0h3.5l1 1.5h3l1-1.5H14",
  trash: "M2.5 4.5h11M6 4.5V2.5h4v2M4 4.5l.7 9h6.6l.7-9",
  reply: "M6.5 3.5L2.5 7.5l4 4M2.5 7.5h6.5a4.5 4.5 0 0 1 4.5 4.5",
  replyAll: "M8.5 3.5l-4 4 4 4M5 3.5l-4 4 4 4M4.5 7.5h5a4.5 4.5 0 0 1 4.5 4.5",
  forward: "M9.5 3.5l4 4-4 4M13.5 7.5H7A4.5 4.5 0 0 0 2.5 12",
  send: "M2.5 8l11-5.5-4 11-2-4.5zm5 1l6-6.5",
  close: "M4 4l8 8M12 4l-8 8",
  unsubscribe: "M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM3.4 3.4l9.2 9.2",
  calendar: "M2.5 3.5h11v10h-11zm0 3h11M5.5 2v3m5-3v3",
  clock: "M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2zm0 2.5V8l2.5 1.5",
  download: "M8 2.5v8m-3.5-3.5L8 10.5l3.5-3.5M3 13.5h10",
  external: "M9.5 2.5h4v4m0-4L7.5 8.5M12 9.5v4H2.5V4h4",
  left: "M10 3.5L5.5 8l4.5 4.5",
  right: "M6 3.5L10.5 8 6 12.5",
  person: "M8 8a2.75 2.75 0 1 0 0-5.5A2.75 2.75 0 0 0 8 8zm-5 5.5c.6-2.6 2.6-4 5-4s4.4 1.4 5 4",
  video: "M2 4.5h8.5v7H2zm8.5 2.5L14 5v6l-3.5-2",
  pin: "M8 14.5s4.5-4.2 4.5-8a4.5 4.5 0 0 0-9 0c0 3.8 4.5 8 4.5 8zM8 8a1.6 1.6 0 1 0 0-3.2A1.6 1.6 0 0 0 8 8z",
  notes: "M2.5 4h11M2.5 7h11M2.5 10h7M2.5 13h5",
  paperclip: "M13 7.5l-5.3 5.3a3.2 3.2 0 0 1-4.5-4.5L8.7 2.8a2.1 2.1 0 0 1 3 3L6.3 11.2a1.1 1.1 0 0 1-1.5-1.5L9.5 5",
  gear: "M8 10.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4zM6.9 1.5h2.2l.4 1.9 1.3.7 1.8-.7 1.1 1.9-1.4 1.3v1.6l1.4 1.3-1.1 1.9-1.8-.7-1.3.7-.4 1.9H6.9l-.4-1.9-1.3-.7-1.8.7-1.1-1.9 1.4-1.3V7.2L2.3 5.9l1.1-1.9 1.8.7 1.3-.7z",
  keyboard: "M1.5 4h13v8h-13zM4 6.5h1m2 0h1m2 0h1m2 0h0M4 9.5h8",
  signout: "M9.5 3.5V2.5h-7v11h7v-1M6.5 8h8m-2.5-2.5L14.5 8 12 10.5",
  spark: "M8 1.5l1.5 4.2 4.2 1.5-4.2 1.5L8 12.9 6.5 8.7 2.3 7.2l4.2-1.5zM12.5 11.5l.6 1.4 1.4.6-1.4.6-.6 1.4-.6-1.4-1.4-.6 1.4-.6z",
  key: "M10 9.5a3.5 3.5 0 1 0-3.3-2.3L2 11.9V14h2.1v-1.5h1.5V11h1.4l.8-.8c.7.2 1.4.3 2.2.3zM11 5.5h0",
  chart: "M2.5 13.5h11M4.5 11V8m3.5 3V4.5m3.5 6.5V6.5",
  sparkle: "M7 1.5l1.3 3.7L12 6.5 8.3 7.8 7 11.5 5.7 7.8 2 6.5l3.7-1.3zM12.5 10l.6 1.4 1.4.6-1.4.6-.6 1.4-.6-1.4-1.4-.6 1.4-.6z",
  signature: "M2 12.5c2-3 3-7 4.5-7S6 10 7.5 10s1.5-2 3-2 .5 3 3.5 3M2 14.5h12",
  shred: "M4 6.5V2.5h8v4M2 6.5h12v3H2zM4 9.5v4m2-4v2.5m2-2.5v4m2-4v2.5m2-2.5v4",
  broom: "M10.5 1.5l-3 6M5 7.5h5l1.5 2-1 4.5H4.5L3.5 9.5zM6 11v3m2.5-3v3",
} as const;

export type IconName = keyof typeof paths;
// For names that come as data (an edition's Settings sections, lib/edition.ts).
export const isIcon = (name: string): name is IconName => Object.hasOwn(paths, name);

export function Icon({ name, size = 16, fill = false }: { name: IconName; size?: number; fill?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden className="icon">
      <path d={paths[name]} fill={fill ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
