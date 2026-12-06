/** Shared duration and timestamp formatting helpers used across Player, Notes, Curriculum, and Analytics. */

export function parseTimestampToSeconds(label: string): number {
  const parts = label
    .trim()
    .split(":")
    .map((part) => Number(part));
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  if (parts.length === 3) {
    return (parts[0] ?? 0) * 3600 + (parts[1] ?? 0) * 60 + (parts[2] ?? 0);
  }
  if (parts.length === 2) {
    return (parts[0] ?? 0) * 60 + (parts[1] ?? 0);
  }
  return parts[0] ?? 0;
}

/** Pads minutes & seconds (`04:12` or `1:04:12`). */
export function formatTimestamp(seconds: number): string {
  if (!Number.isFinite(seconds)) return "00:00";
  const safe = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

/** Compact clock display without leading zero on single-digit minutes (`4:12` or `1:04:12`). */
export function formatClockShort(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const safe = Math.floor(seconds);
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

/** Human-readable duration (`1h 24m` or `18m`). */
export function formatDurationLabel(seconds?: number): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return "0m";
  const totalMins = Math.max(1, Math.round(seconds / 60));
  const hrs = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  return hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
}

/** Full padded clock duration (`02:33:00` or `00:18:45`). */
export function formatDurationClock(seconds?: number): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return "00:00:00";
  const safe = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

/** Compact hours-and-minutes clock duration (`01:24` or `00:18`, falling back to `00:00`). */
export function formatDurationHoursMinutes(seconds?: number): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return "00:00";
  const totalMins = Math.max(1, Math.round(seconds / 60));
  const hrs = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}`;
}

/** Parses `HH:MM` (hours:minutes), `HH:MM:SS`, or legacy `1h 30m` text into total seconds. */
export function parseHoursMinutesToSeconds(label: string): number {
  const trimmed = label.trim();
  if (!trimmed) return 0;

  if (trimmed.includes(":")) {
    const rawParts = trimmed.split(":").map((part) => part.trim());
    if (rawParts.some((part) => !part)) return 0;
    const parts = rawParts.map((part) => Number(part));
    if (parts.some((n) => !Number.isFinite(n) || n < 0)) return 0;
    if (parts.length === 3) {
      return Math.round((parts[0] ?? 0) * 3600 + (parts[1] ?? 0) * 60 + (parts[2] ?? 0));
    }
    if (parts.length === 2) {
      return Math.round((parts[0] ?? 0) * 3600 + (parts[1] ?? 0) * 60);
    }
    return 0;
  }

  const unitMatch = trimmed.match(/^(?:(\d+(?:\.\d+)?)\s*h)?\s*(?:(\d+(?:\.\d+)?)\s*m)?$/i);
  if (unitMatch && (unitMatch[1] || unitMatch[2])) {
    const hrs = Number(unitMatch[1] || 0);
    const mins = Number(unitMatch[2] || 0);
    if (Number.isFinite(hrs) && Number.isFinite(mins)) {
      return Math.round(hrs * 3600 + mins * 60);
    }
  }

  return 0;
}

export function formatMinutesLabel(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return "0m";
  const m = Math.round(minutes);
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
}

/** Local calendar date key (`YYYY-MM-DD`). */
export function toLocalDateKey(d: Date = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
