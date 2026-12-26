"use client";

import { useEffect, useState, useSyncExternalStore } from "react";

const WINDOW_HOURS = 48;
const WINDOW_MS = WINDOW_HOURS * 60 * 60 * 1000;

function formatRemaining(ms: number) {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${hours}h ${String(minutes).padStart(2, "0")}m ${String(seconds).padStart(2, "0")}s`;
}

// No external changes to subscribe to -- this just needs useSyncExternalStore's getSnapshot
// to read (and lazily initialize) localStorage without the hydration mismatch a plain
// `useState(() => window.localStorage...)` would risk, since the server has no localStorage
// to read during the initial render.
function subscribeToNothing() {
  return () => {};
}

function readOrStartClock(storageKey: string): number {
  const key = `masy-task-opened:${storageKey}`;
  try {
    const stored = window.localStorage.getItem(key);
    if (stored && !Number.isNaN(Number(stored))) return Number(stored);
    const openedAt = Date.now();
    window.localStorage.setItem(key, String(openedAt));
    return openedAt;
  } catch {
    // Private browsing / blocked storage -- just start the clock now, with no persistence.
    return Date.now();
  }
}

// Starts a 48-hour clock the first time this exact link is opened in this browser (persisted
// in localStorage so a reload or closing the tab doesn't reset it), and counts down live. The
// clock is per-browser by nature of localStorage, which is exactly right here: a shared role
// link opened by several different candidates gives each of them their own 48 hours from when
// THEY opened it, with no server-side tracking needed to tell them apart.
export function TaskDeadlineCountdown({
  storageKey,
  children,
}: {
  storageKey: string;
  children: (state: { expired: boolean }) => React.ReactNode;
}) {
  const openedAt = useSyncExternalStore(
    subscribeToNothing,
    () => readOrStartClock(storageKey),
    () => null,
  );
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, []);

  // Nothing to show until we know when the clock started (avoids a hydration mismatch / a
  // flash of an unknown countdown on first paint).
  if (openedAt === null) return null;

  const remainingMs = openedAt + WINDOW_MS - now;
  const expired = remainingMs <= 0;

  return (
    <div>
      <div
        className={`mb-6 rounded-card border px-4 py-3 text-sm ${
          expired ? "border-orange/30 bg-orange/5 text-orange" : "border-indigo/20 bg-indigo-tint/50 text-indigo"
        }`}
      >
        {expired ? (
          "The 48-hour window to submit this has passed."
        ) : (
          <>
            Please submit this within {WINDOW_HOURS} hours of opening it. Time remaining:{" "}
            <span className="font-mono font-semibold tabular-nums">{formatRemaining(remainingMs)}</span>
          </>
        )}
      </div>
      {children({ expired })}
    </div>
  );
}
