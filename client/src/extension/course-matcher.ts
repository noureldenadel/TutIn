import type { Course } from "@/lib/courses";

export type CourseMatchSource = "binding" | "slug" | "prefix" | null;

export interface CourseMatchResult {
  course: Course | null;
  matchType: CourseMatchSource;
}

const TRACKING_PARAM_RE = /^(?:utm_|fbclid$|gclid$|ref$|t$|time_continue$|feature$|si$)/i;

/**
 * Strips protocol differences, `www.`, hashes, trailing slashes, and tracking query params
 * so course landing URLs and lesson URLs share a stable comparison base.
 */
export function normalizeCourseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.replace(/^www\./i, "").toLowerCase();
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    const kept = new URLSearchParams();
    parsed.searchParams.forEach((value, key) => {
      if (!TRACKING_PARAM_RE.test(key)) {
        kept.append(key, value);
      }
    });
    const qs = kept.toString();
    return `${host}${cleanPath}${qs ? `?${qs}` : ""}`;
  } catch {
    return trimmed
      .replace(/^https?:\/\//i, "")
      .replace(/^www\./i, "")
      .replace(/#.*$/, "")
      .replace(/\/+$/, "")
      .toLowerCase();
  }
}

/**
 * Normalizes an HTTP(S) URL for saving as a clean external course URL.
 */
export function deriveCanonicalCourseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    const parts = parsed.pathname.split("/").filter(Boolean);

    if (host.includes("udemy.com") && parts[0] === "course" && parts[1]) {
      return `${parsed.origin}/course/${parts[1]}`;
    }
    if (host.includes("coursera.org") && parts[0] === "learn" && parts[1]) {
      return `${parsed.origin}/learn/${parts[1]}`;
    }
    if (host.includes("frontendmasters.com") && parts[0] === "courses" && parts[1]) {
      return `${parsed.origin}/courses/${parts[1]}`;
    }
    if (host.includes("skillshare.com")) {
      const classesIdx = parts.indexOf("classes");
      if (classesIdx !== -1 && parts[classesIdx + 1]) {
        return `${parsed.origin}/${parts.slice(0, classesIdx + 2).join("/")}`;
      }
    }
    if (host.includes("youtube.com")) {
      const listId = parsed.searchParams.get("list");
      if (listId) return `https://www.youtube.com/playlist?list=${listId}`;
      const vid = parsed.searchParams.get("v");
      if (vid) return `https://www.youtube.com/watch?v=${vid}`;
    }
    parsed.hash = "";
    const drop: string[] = [];
    parsed.searchParams.forEach((_v, key) => {
      if (TRACKING_PARAM_RE.test(key)) drop.push(key);
    });
    for (const key of drop) parsed.searchParams.delete(key);
    return parsed.toString().replace(/\/+$/, "");
  } catch {
    return trimmed;
  }
}

/**
 * Extracts platform-canonical course identity keys (e.g. `udemy:react-guide`,
 * `coursera:ml-specialization`, `yt-list:PL...`) across any lesson sub-URL.
 */
export function extractCourseSlugKey(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.replace(/^www\./i, "").toLowerCase();
    const parts = parsed.pathname.split("/").filter(Boolean);

    if (host.endsWith("udemy.com") && parts[0] === "course" && parts[1]) {
      return `udemy:${parts[1].toLowerCase()}`;
    }
    if (host.endsWith("coursera.org") && parts[0] === "learn" && parts[1]) {
      return `coursera:${parts[1].toLowerCase()}`;
    }
    if (host.endsWith("frontendmasters.com") && parts[0] === "courses" && parts[1]) {
      return `fem:${parts[1].toLowerCase()}`;
    }
    if (host.endsWith("skillshare.com")) {
      const idx = parts.indexOf("classes");
      if (idx !== -1 && parts[idx + 1]) {
        return `skillshare:${parts[idx + 1]!.toLowerCase()}`;
      }
    }
    if (host.includes("teachable.com") && parts[0] === "courses" && parts[1]) {
      return `teachable:${host}:${parts[1].toLowerCase()}`;
    }
    if (host === "youtube.com" || host === "m.youtube.com") {
      const listId = parsed.searchParams.get("list");
      if (listId) return `yt-list:${listId}`;
      const videoId = parsed.searchParams.get("v");
      if (videoId) return `yt-video:${videoId}`;
    }
    if (host === "youtu.be" && parts[0]) {
      return `yt-video:${parts[0]}`;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Computes a clean `host/prefix` key used to persist manual course links per site/path.
 */
export function deriveBindingPrefix(rawUrl: string): string {
  const norm = normalizeCourseUrl(rawUrl);
  if (!norm) return "";
  const noQuery = norm.split("?")[0] || norm;
  const segments = noQuery.split("/").filter(Boolean);
  if (segments.length <= 1) return noQuery;
  const host = segments[0]!;
  const pathSegments = segments.slice(1);
  // Keep up to the course slug/root path rather than individual lecture IDs when long
  if (
    pathSegments.length >= 2 &&
    /^(?:courses?|course|learn|classes|series)$/i.test(pathSegments[0]!)
  ) {
    return `${host}/${pathSegments[0]}/${pathSegments[1]}`;
  }
  if (pathSegments.length > 2) {
    return `${host}/${pathSegments.slice(0, 2).join("/")}`;
  }
  return noQuery;
}

function isBoundaryPrefixMatch(fullNorm: string, prefixNorm: string): boolean {
  if (!fullNorm || !prefixNorm) return false;
  if (fullNorm === prefixNorm) return true;
  if (!fullNorm.startsWith(prefixNorm)) return false;
  const nextChar = fullNorm[prefixNorm.length];
  return nextChar === "/" || nextChar === "?" || nextChar === "&" || nextChar === undefined;
}

/**
 * Matches the current browser tab URL against TutIn courses using:
 * 1. Saved user URL-prefix bindings (`siteCourseBindings`)
 * 2. Platform-specific course slug extraction
 * 3. Longest normalized `courseUrl` boundary prefix match
 */
export function matchCourseForUrl(
  tabUrl: string,
  courses: Course[],
  siteBindings: Record<string, string>,
): CourseMatchResult {
  if (!tabUrl || courses.length === 0) {
    return { course: null, matchType: null };
  }

  const normalizedTab = normalizeCourseUrl(tabUrl);
  const normalizedTabNoQuery = normalizedTab.split("?")[0] || normalizedTab;
  const courseById = new Map(courses.map((c) => [c.id, c]));

  // Layer 1: Saved explicit bindings (longest matching prefix wins)
  let bestBindingCourse: Course | null = null;
  let bestBindingLen = -1;
  for (const [rawPrefix, courseId] of Object.entries(siteBindings)) {
    const boundCourse = courseById.get(courseId);
    if (!boundCourse) continue;
    const normPrefix = normalizeCourseUrl(rawPrefix).split("?")[0] || "";
    if (!normPrefix) continue;
    if (
      (isBoundaryPrefixMatch(normalizedTab, normPrefix) ||
        isBoundaryPrefixMatch(normalizedTabNoQuery, normPrefix)) &&
      normPrefix.length > bestBindingLen
    ) {
      bestBindingLen = normPrefix.length;
      bestBindingCourse = boundCourse;
    }
  }
  if (bestBindingCourse) {
    return { course: bestBindingCourse, matchType: "binding" };
  }

  // Layer 2: Platform slug exact match (e.g. Udemy/Coursera/FrontendMasters/YouTube playlist)
  const tabSlug = extractCourseSlugKey(tabUrl);
  if (tabSlug) {
    const slugMatch = courses.find(
      (c) => Boolean(c.courseUrl) && extractCourseSlugKey(c.courseUrl!) === tabSlug,
    );
    if (slugMatch) {
      return { course: slugMatch, matchType: "slug" };
    }
  }

  // Layer 3: Longest normalized courseUrl prefix match
  let bestPrefixCourse: Course | null = null;
  let bestPrefixLen = -1;
  for (const course of courses) {
    if (!course.courseUrl) continue;
    const normCourse = normalizeCourseUrl(course.courseUrl);
    const normCourseNoQuery = normCourse.split("?")[0] || normCourse;
    if (!normCourse) continue;

    if (
      (isBoundaryPrefixMatch(normalizedTab, normCourse) ||
        (normCourseNoQuery.includes("/") &&
          isBoundaryPrefixMatch(normalizedTabNoQuery, normCourseNoQuery))) &&
      normCourse.length > bestPrefixLen
    ) {
      bestPrefixLen = normCourse.length;
      bestPrefixCourse = course;
    }
  }
  if (bestPrefixCourse) {
    return { course: bestPrefixCourse, matchType: "prefix" };
  }

  return { course: null, matchType: null };
}
