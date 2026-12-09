import type { Mood } from "../lib/types";

const PALETTE: Record<Mood, { outer: string; inner: string; glow: string }> = {
  calm: { outer: "#ff8a3d", inner: "#ffc46b", glow: "rgba(255,138,61,.35)" },
  alert: { outer: "#ff4d3d", inner: "#ff9a3d", glow: "rgba(255,77,61,.55)" },
  focused: { outer: "#ff7a2f", inner: "#ffb347", glow: "rgba(255,122,47,.4)" },
  relieved: { outer: "#ffa94d", inner: "#ffe08a", glow: "rgba(255,169,77,.35)" },
  celebrating: { outer: "#ffb020", inner: "#fff1a8", glow: "rgba(255,200,40,.6)" },
  thinking: { outer: "#ff8f45", inner: "#ffd08a", glow: "rgba(255,143,69,.4)" },
};

function Face({ mood }: { mood: Mood }) {
  const ink = "#2a1408";
  switch (mood) {
    case "alert":
      return (
        <g fill={ink}>
          <ellipse cx="40" cy="62" rx="5" ry="6.5" />
          <ellipse cx="60" cy="62" rx="5" ry="6.5" />
          <circle cx="41.5" cy="60" r="1.6" fill="#fff" />
          <circle cx="61.5" cy="60" r="1.6" fill="#fff" />
          <ellipse cx="50" cy="77" rx="4" ry="4.5" />
        </g>
      );
    case "focused":
      return (
        <g fill={ink} stroke={ink} strokeLinecap="round">
          <path d="M34 57 L46 60" strokeWidth="2.5" fill="none" />
          <path d="M66 57 L54 60" strokeWidth="2.5" fill="none" />
          <ellipse cx="40" cy="64" rx="4" ry="4.5" stroke="none" />
          <ellipse cx="60" cy="64" rx="4" ry="4.5" stroke="none" />
          <path d="M44 77 L56 77" strokeWidth="3" fill="none" />
        </g>
      );
    case "relieved":
      return (
        <g stroke={ink} strokeWidth="3" fill="none" strokeLinecap="round">
          <path d="M35 63 Q40 59 45 63" />
          <path d="M55 63 Q60 59 65 63" />
          <path d="M43 74 Q50 80 57 74" />
        </g>
      );
    case "celebrating":
      return (
        <g stroke={ink} strokeWidth="3" fill="none" strokeLinecap="round">
          <path d="M35 64 L40 59 L45 64" />
          <path d="M55 64 L60 59 L65 64" />
          <path d="M41 72 Q50 84 59 72 Z" fill={ink} />
        </g>
      );
    case "thinking":
      return (
        <g fill={ink}>
          <ellipse cx="43" cy="61" rx="4.5" ry="5.5" />
          <ellipse cx="62" cy="61" rx="4.5" ry="5.5" />
          <circle cx="45" cy="58.5" r="1.5" fill="#fff" />
          <circle cx="64" cy="58.5" r="1.5" fill="#fff" />
          <path d="M45 77 Q52 74 57 77" stroke={ink} strokeWidth="2.5" fill="none" strokeLinecap="round" />
        </g>
      );
    default:
      return (
        <g fill={ink}>
          <ellipse cx="40" cy="63" rx="4.5" ry="5.5" />
          <ellipse cx="60" cy="63" rx="4.5" ry="5.5" />
          <circle cx="41.5" cy="61" r="1.5" fill="#fff" />
          <circle cx="61.5" cy="61" r="1.5" fill="#fff" />
          <path d="M44 74 Q50 79 56 74" stroke={ink} strokeWidth="2.5" fill="none" strokeLinecap="round" />
          <ellipse cx="33" cy="72" rx="4" ry="2.4" fill="#ff5d5d" opacity=".35" />
          <ellipse cx="67" cy="72" rx="4" ry="2.4" fill="#ff5d5d" opacity=".35" />
        </g>
      );
  }
}

/** Ember, Pulse's AI teammate: a small flame whose face and motion show the room's state. */
export function Ember({ mood, size = 96 }: { mood: Mood; size?: number }) {
  const c = PALETTE[mood];
  return (
    <div
      className="relative inline-block shrink-0"
      style={{ width: size, height: size * 1.1 }}
      role="img"
      aria-label={`Ember is ${mood}`}
      title={`Ember · ${mood}`}
    >
      <div
        className="absolute inset-x-[12%] bottom-[2%] top-[30%] rounded-full blur-xl ember-glow"
        style={{ background: c.glow }}
      />
      <svg viewBox="0 0 100 110" className={`relative h-full w-full ember-${mood}`}>
        <path
          className="ember-outer"
          d="M50 4 C58 22 84 36 84 70 A34 34 0 0 1 16 70 C16 52 26 42 32 32 C33 44 38 50 44 52 C40 34 44 18 50 4 Z"
          fill={c.outer}
        />
        <path d="M50 40 C56 52 70 58 70 76 A20 20 0 0 1 30 76 C30 64 40 58 44 50 C46 56 48 58 50 40 Z" fill={c.inner} opacity=".9" />
        <Face mood={mood} />
        {mood === "celebrating" && (
          <g fill="#ffe27a" className="ember-sparkles">
            <path d="M12 20 l2 5 5 2 -5 2 -2 5 -2 -5 -5 -2 5 -2z" />
            <path d="M88 16 l1.5 4 4 1.5 -4 1.5 -1.5 4 -1.5 -4 -4 -1.5 4 -1.5z" />
            <path d="M90 52 l1.2 3 3 1.2 -3 1.2 -1.2 3 -1.2 -3 -3 -1.2 3 -1.2z" />
          </g>
        )}
      </svg>
      {mood === "thinking" && (
        <div className="absolute -right-3 top-0 flex gap-1 rounded-full bg-zinc-800 px-2 py-1 ring-1 ring-zinc-700">
          {[0, 1, 2].map((i) => (
            <span key={i} className="thinking-dot h-1.5 w-1.5 rounded-full bg-orange-300" style={{ animationDelay: `${i * 0.15}s` }} />
          ))}
        </div>
      )}
    </div>
  );
}
