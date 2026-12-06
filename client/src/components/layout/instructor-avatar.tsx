import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { Skeleton } from "@/components/ui/skeleton";
import { apiJson, apiRequest } from "@/lib/api";
import { getSavedCourses, type Course } from "@/lib/courses";
import { cn } from "@/lib/utils";

const AVATAR_HUES = [142, 265, 28, 8, 210, 340, 175, 45] as const;
const AVATAR_CONFIG = {
  hue: 150,
  drift: 25,
  contrast: 60,
  fontWeight: "500",
  fontSize: 8,
  bgTone: 3,
  fgTone: 1,
} as const;

interface PaletteResult {
  tones: [string, string, string, string, string];
  spark: string;
}

interface InstructorPalette {
  hue: number;
  bg: string;
  fg: string;
  tones: [string, string, string, string, string];
  spark: string;
}

function rng(a: number) {
  let state = a | 0;
  return function () {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hsl(h: number, s: number, l: number): string {
  const normH = (((h % 360) + 360) % 360).toFixed(0);
  const clampL = Math.max(4, Math.min(96, l)).toFixed(0);
  return `hsl(${normH},${s}%,${clampL}%)`;
}

function hashString(str: string): number {
  let hash = 5381;
  const s = (str || "").toLowerCase().trim();
  for (let i = 0; i < s.length; i++) {
    hash = (hash << 5) + hash + s.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash);
}

function getCourseSeed(course: Pick<Course, "id" | "title">): number {
  if (typeof course.id === "number") {
    return (Math.abs(Math.imul(course.id, 48213) ^ 0x5a17) % 90000) + 10000;
  }
  let h = 0;
  const s = String(course.title || course.id || "course");
  for (let i = 0; i < s.length; i++) {
    h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  }
  return Math.abs(h % 90000) + 10000;
}

function computePalette(
  hue: number,
  drift: number = AVATAR_CONFIG.drift,
  contrast: number = AVATAR_CONFIG.contrast,
): PaletteResult {
  const k = 0.5 + contrast / 100;
  const L = [13, 29, 46, 62, 88] as const;
  const tones: [string, string, string, string, string] = [
    hsl(hue, 42, 50 + (L[0] - 50) * k),
    hsl(hue + drift * 0.3, 46, 50 + (L[1] - 50) * k),
    hsl(hue + drift * 0.6, 55, 50 + (L[2] - 50) * k),
    hsl(hue + drift, 68, 50 + (L[3] - 50) * k),
    hsl(hue + drift * 0.5, 70, 50 + (L[4] - 50) * k),
  ];
  const spark = hsl(hue + 180, 75, 60);
  return { tones, spark };
}

function getAvatarColors(
  palette: PaletteResult | { tones: [string, string, string, string, string] },
): { bg: string; fg: string } {
  return {
    bg: palette.tones[AVATAR_CONFIG.bgTone],
    fg: palette.tones[AVATAR_CONFIG.fgTone],
  };
}

function getInstructorPalette(
  nameOrId: string,
  fallbackCourse?: Pick<Course, "id" | "title">,
): InstructorPalette {
  const normName = (nameOrId || "").toLowerCase().trim();
  const savedCourses = getSavedCourses();
  const matchedCourse =
    savedCourses.find((c) => {
      const inst = (c.instructor || "").toLowerCase().trim();
      return (
        Boolean(inst) && (inst === normName || inst.includes(normName) || normName.includes(inst))
      );
    }) ?? fallbackCourse;

  const seed = matchedCourse ? getCourseSeed(matchedCourse) : hashString(nameOrId);
  const hue = matchedCourse
    ? (AVATAR_HUES[Math.floor(rng(seed)() * AVATAR_HUES.length)] ?? AVATAR_CONFIG.hue)
    : (AVATAR_HUES[seed % AVATAR_HUES.length] ?? 142);

  const palette = computePalette(hue);
  const { bg, fg } = getAvatarColors(palette);

  return {
    hue,
    bg,
    fg,
    tones: palette.tones,
    spark: palette.spark,
  };
}

export const INSTRUCTOR_AVATAR_CHANGED_EVENT = "tutin:instructor_avatar_changed";

interface DbInstructor {
  id: string;
  name?: string | null;
  displayName?: string | null;
  avatarData?: string | null;
}

const avatarMemoryCache = new Map<string, string>();
let avatarsHydrated = false;
let inFlightAvatars: Promise<void> | null = null;

export function normalizeInstructorDbId(name: string): string {
  return `instructor_${name.toLowerCase().trim().replace(/\s+/g, "_")}`;
}

export function normalizeInstructorSlug(name: string): string {
  return (
    name
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "instructor"
  );
}

function getCachedAvatarForName(name: string): string | undefined {
  if (!name) return undefined;
  const dbId = normalizeInstructorDbId(name);
  const slug = normalizeInstructorSlug(name);
  const lower = name.toLowerCase().trim();
  return (
    avatarMemoryCache.get(dbId) ||
    avatarMemoryCache.get(lower) ||
    avatarMemoryCache.get(slug) ||
    undefined
  );
}

export async function hydrateInstructorAvatars(force = false): Promise<Map<string, string>> {
  if (avatarsHydrated && !force) return avatarMemoryCache;
  if (inFlightAvatars && !force) {
    await inFlightAvatars;
    return avatarMemoryCache;
  }

  inFlightAvatars = (async () => {
    try {
      const list = await apiJson<DbInstructor[]>("/api/instructors");
      avatarMemoryCache.clear();
      for (const item of list) {
        if (!item.avatarData) continue;
        if (item.id) avatarMemoryCache.set(item.id.toLowerCase(), item.avatarData);
        if (item.name) avatarMemoryCache.set(item.name.toLowerCase().trim(), item.avatarData);
        if (item.displayName) {
          avatarMemoryCache.set(item.displayName.toLowerCase().trim(), item.avatarData);
          avatarMemoryCache.set(normalizeInstructorSlug(item.displayName), item.avatarData);
        }
      }
      avatarsHydrated = true;
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent(INSTRUCTOR_AVATAR_CHANGED_EVENT));
      }
    } catch {
      // Keep current memory cache if server is offline
    } finally {
      inFlightAvatars = null;
    }
  })();

  await inFlightAvatars;
  return avatarMemoryCache;
}

export async function saveInstructorAvatar(name: string, avatarData: string): Promise<boolean> {
  const trimmed = name.trim();
  if (!trimmed || !avatarData) return false;
  const id = normalizeInstructorDbId(trimmed);
  const normalizedName = trimmed.toLowerCase().replace(/\s+/g, "_");

  try {
    const res = await fetch(`/api/instructors`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id,
        name: normalizedName,
        displayName: trimmed,
        avatarData,
      }),
    });
    if (!res.ok) {
      await apiRequest(`/api/instructors/${encodeURIComponent(id)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ avatarData }),
      });
    }
    avatarMemoryCache.set(id.toLowerCase(), avatarData);
    avatarMemoryCache.set(trimmed.toLowerCase(), avatarData);
    avatarMemoryCache.set(normalizeInstructorSlug(trimmed), avatarData);
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(INSTRUCTOR_AVATAR_CHANGED_EVENT));
    }
    return true;
  } catch {
    return false;
  }
}

export interface InstructorAvatarProps {
  name: string;
  size?: "xs" | "sm" | "md" | "lg" | "xl";
  imageUrl?: string | undefined;
  showSpark?: boolean;
  className?: string;
  course?: Pick<Course, "id" | "title">;
}

const sizeClasses = {
  xs: "size-5",
  sm: "size-7",
  md: "size-9",
  lg: "size-12",
  xl: "size-16",
} as const;

function getInitials(name: string): string {
  if (!name) return "";
  return name
    .trim()
    .split(/\s+/)
    .map((part) => part[0])
    .filter(Boolean)
    .slice(0, 2)
    .join("")
    .toUpperCase();
}

export function InstructorAvatar({
  name,
  size = "md",
  imageUrl,
  showSpark = false,
  className,
  course,
}: InstructorAvatarProps) {
  const { colors, sparkColor } = useMemo(() => {
    const instPalette = getInstructorPalette(name || "User", course);
    return {
      colors: { bg: instPalette.bg, fg: instPalette.fg },
      sparkColor: instPalette.spark,
    };
  }, [name, course]);

  const initials = useMemo(() => getInitials(name), [name]);
  const [storedAvatar, setStoredAvatar] = useState<string | undefined>(() =>
    getCachedAvatarForName(name),
  );

  useEffect(() => {
    if (!name) {
      setStoredAvatar(undefined);
      return;
    }
    setStoredAvatar(getCachedAvatarForName(name));
    void hydrateInstructorAvatars().then(() => {
      setStoredAvatar(getCachedAvatarForName(name));
    });

    const handler = () => setStoredAvatar(getCachedAvatarForName(name));
    window.addEventListener(INSTRUCTOR_AVATAR_CHANGED_EVENT, handler);
    return () => {
      window.removeEventListener(INSTRUCTOR_AVATAR_CHANGED_EVENT, handler);
    };
  }, [name]);

  const effectiveImageUrl = imageUrl || storedAvatar;
  const imgRef = useRef<HTMLImageElement>(null);
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const [erroredUrl, setErroredUrl] = useState<string | null>(null);

  const isImgLoaded = Boolean(effectiveImageUrl && loadedUrl === effectiveImageUrl);
  const isImgErrored = Boolean(effectiveImageUrl && erroredUrl === effectiveImageUrl);

  useLayoutEffect(() => {
    if (!effectiveImageUrl) return;
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth > 0) {
      setLoadedUrl(effectiveImageUrl);
    }
  }, [effectiveImageUrl]);

  const fontFamily = "var(--font-sans), 'Plus Jakarta Sans', system-ui, sans-serif";
  const fontWeight = AVATAR_CONFIG.fontWeight;
  const fontSize = AVATAR_CONFIG.fontSize;

  return (
    <div
      aria-hidden="true"
      className={cn(
        "relative inline-flex shrink-0 select-none items-center justify-center",
        sizeClasses[size],
        className,
      )}
    >
      <div className="relative size-full overflow-hidden rounded-full">
        {effectiveImageUrl && !isImgErrored ? (
          <>
            {!isImgLoaded && <Skeleton className="absolute inset-0 rounded-full" />}
            <img
              ref={imgRef}
              src={effectiveImageUrl}
              alt={name}
              draggable={false}
              loading="lazy"
              decoding="async"
              onLoad={() => setLoadedUrl(effectiveImageUrl)}
              onError={() => setErroredUrl(effectiveImageUrl)}
              className={cn(
                "size-full select-none rounded-full object-cover transition-opacity duration-200",
                isImgLoaded ? "opacity-100" : "opacity-0",
              )}
            />
          </>
        ) : (
          <svg viewBox="0 0 24 24" className="block size-full" aria-hidden="true">
            <circle cx="12" cy="12" r="12" fill={colors.bg} />
            <text
              x="12"
              y="12"
              dy=".35em"
              textAnchor="middle"
              fill={colors.fg}
              fontFamily={fontFamily}
              fontSize={fontSize}
              fontWeight={fontWeight}
            >
              {initials}
            </text>
          </svg>
        )}
      </div>

      {showSpark && (
        <span
          className="absolute -bottom-0.5 -right-0.5 size-3 rounded-full border-2 border-card"
          style={{ backgroundColor: sparkColor }}
        />
      )}
    </div>
  );
}
