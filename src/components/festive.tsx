import { useEffect, useState } from "react";

/**
 * Seasonal Christmas decoration: a string of lights under the menu bar, a Santa
 * hat on the logo, light snowfall and a greeting in the footer.
 *
 * It switches itself on from 1 December to 5 January and off again afterwards,
 * so nobody has to remember to remove it. It is decoration only: no tracking,
 * no network requests, and nothing here can be clicked except the on/off
 * switch in the footer. A visitor's choice to turn it off is remembered in
 * their own browser. Movement is disabled for people who ask their device for
 * reduced motion (see styles.css).
 */

const STORAGE_KEY = "tf-festive";
const CHANGE_EVENT = "tf-festive-change";

/** 1 December to 5 January inclusive, in the visitor's own time zone. */
export function isFestiveSeason(now: Date = new Date()): boolean {
  const month = now.getMonth();
  const day = now.getDate();
  return month === 11 || (month === 0 && day <= 5);
}

function readOff(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "off";
  } catch {
    return false;
  }
}

/**
 * `season` is whether it is Christmas time; `on` is whether to decorate.
 * Both start false and are worked out in the browser after the page loads, so
 * the server and the browser always render the same first page.
 */
export function useFestive(): { season: boolean; on: boolean; toggle: () => void } {
  const [season, setSeason] = useState(false);
  const [off, setOff] = useState(false);

  useEffect(() => {
    setSeason(isFestiveSeason());
    setOff(readOff());
    const sync = () => setOff(readOff());
    window.addEventListener(CHANGE_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(CHANGE_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  const toggle = () => {
    try {
      if (readOff()) window.localStorage.removeItem(STORAGE_KEY);
      else window.localStorage.setItem(STORAGE_KEY, "off");
    } catch {
      // Storage unavailable (private window): the switch works until reload.
      setOff((v) => !v);
      return;
    }
    window.dispatchEvent(new Event(CHANGE_EVENT));
  };

  return { season, on: season && !off, toggle };
}

const BULB_COLOURS = ["#d9382b", "#e8a917", "#2f9e52", "#2f7fd1"] as const;
const BULBS = Array.from({ length: 48 }, (_, i) => i);

/** String of lights hanging just under the sticky menu bar. */
export function FestiveLights() {
  const { on } = useFestive();
  if (!on) return null;
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-x-0 top-full h-7 overflow-hidden"
    >
      <div className="festive-wire absolute inset-x-0 top-0 h-px" />
      <div className="flex justify-between gap-6 px-3">
        {BULBS.map((i) => (
          <span
            key={i}
            className="festive-bulb"
            style={{
              backgroundColor: BULB_COLOURS[i % BULB_COLOURS.length],
              color: BULB_COLOURS[i % BULB_COLOURS.length],
              animationDelay: `-${(i % 4) * 0.4}s`,
              marginTop: i % 2 === 0 ? 3 : 6,
            }}
          />
        ))}
      </div>
    </div>
  );
}

/** Santa hat that sits on the top-left corner of the logo. */
export function FestiveHat() {
  const { on } = useFestive();
  if (!on) return null;
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 48 40"
      className="pointer-events-none absolute -left-2.5 -top-3 h-7 w-8 -rotate-[18deg] drop-shadow-sm"
    >
      <path d="M7 30C9 15 19 4 34 5c5 .4 9 4 10 9-5-3-9-2-11 1 3 4 5 9 5 15z" fill="#d9382b" />
      <path d="M33 15c2-3 6-4 11-1" fill="none" stroke="#b02a20" strokeWidth="1.2" />
      <rect x="3" y="27" width="38" height="9" rx="4.5" fill="#ffffff" stroke="#e7dccd" />
      <circle cx="44" cy="15" r="4" fill="#ffffff" stroke="#e7dccd" />
    </svg>
  );
}

// Fixed values rather than random ones, so the pattern is the same every visit.
const FLAKES = [
  { left: 4, size: 22, time: 15, delay: 0, drift: 18 },
  { left: 11, size: 14, time: 21, delay: 6, drift: -12 },
  { left: 19, size: 26, time: 17, delay: 2, drift: 22 },
  { left: 27, size: 18, time: 24, delay: 9, drift: -16 },
  { left: 34, size: 14, time: 19, delay: 4, drift: 10 },
  { left: 42, size: 22, time: 16, delay: 11, drift: -20 },
  { left: 49, size: 18, time: 23, delay: 1, drift: 14 },
  { left: 57, size: 26, time: 18, delay: 7, drift: -10 },
  { left: 64, size: 14, time: 22, delay: 3, drift: 20 },
  { left: 72, size: 22, time: 15, delay: 12, drift: -18 },
  { left: 79, size: 18, time: 20, delay: 5, drift: 12 },
  { left: 86, size: 26, time: 25, delay: 8, drift: -14 },
  { left: 92, size: 14, time: 17, delay: 10, drift: 16 },
  { left: 97, size: 18, time: 21, delay: 13, drift: -8 },
] as const;

/**
 * A six-armed snowflake drawn with lines: one arm with two side branches,
 * repeated every 60 degrees. A deeper blue line underneath the pale icy-blue one keeps it
 * visible on the pale light theme and on white cards.
 */
function Snowflake() {
  const arms = [0, 60, 120, 180, 240, 300];
  const arm = "M12 12V1.5M12 4.6 9.6 2.4M12 4.6l2.4-2.2M12 8 9.2 5.6M12 8l2.8-2.4";
  return (
    <svg viewBox="0 0 24 24" className="block h-full w-full" fill="none" strokeLinecap="round">
      <g className="festive-flake-edge" strokeWidth="3">
        {arms.map((deg) => (
          <path key={deg} d={arm} transform={`rotate(${deg} 12 12)`} />
        ))}
      </g>
      <g className="festive-flake-line" strokeWidth="1.5">
        {arms.map((deg) => (
          <path key={deg} d={arm} transform={`rotate(${deg} 12 12)`} />
        ))}
      </g>
    </svg>
  );
}

/** A light fall of snow over the page. Never blocks clicks or typing. */
export function FestiveSnow() {
  const { on } = useFestive();
  if (!on) return null;
  return (
    <div
      aria-hidden="true"
      className="festive-snow pointer-events-none fixed inset-0 z-40 overflow-hidden"
    >
      {FLAKES.map((f, i) => (
        <span
          key={i}
          className="festive-flake"
          style={
            {
              left: `${f.left}%`,
              width: f.size,
              height: f.size,
              animationDuration: `${f.time}s`,
              animationDelay: `-${f.delay}s`,
              "--festive-drift": `${f.drift}px`,
              "--festive-spin": `${f.drift > 0 ? 220 : -220}deg`,
            } as React.CSSProperties
          }
        >
          <Snowflake />
        </span>
      ))}
    </div>
  );
}

/** Footer greeting with the on/off switch. Shown only at Christmas time. */
export function FestiveGreeting() {
  const { season, on, toggle } = useFestive();
  if (!season) return null;
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
      {on && (
        <span className="font-medium text-foreground">Merry Christmas from TradesmanFinder.</span>
      )}
      <button
        type="button"
        onClick={toggle}
        aria-pressed={on}
        className="underline underline-offset-2 hover:text-foreground"
      >
        {on ? "Turn off Christmas decorations" : "Turn on Christmas decorations"}
      </button>
    </p>
  );
}
