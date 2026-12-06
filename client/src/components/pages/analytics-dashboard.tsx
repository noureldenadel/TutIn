import { useEffect, useMemo, useState, type ReactNode } from "react";
import { BookOpen, CheckCircle2, Clock, Flame } from "lucide-react";

import { AnalyticsSkeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { apiJson } from "@/lib/api";
import {
  readAppSettings,
  SETTINGS_CHANGED_EVENT,
  writeAppSettings,
  type AnalyticsRangePreference,
} from "@/lib/app-settings";
import { useCoursesList, type Course } from "@/lib/courses";
import { formatDurationLabel, toLocalDateKey } from "@/lib/format";
import { cn } from "@/lib/utils";

interface AnalyticsDayRow {
  date: string;
  watch_time_seconds: number;
  sessions_count: number;
}

interface AnalyticsCourseWatchRow {
  courseId: string;
  seconds: number;
}

interface AnalyticsSummaryResponse {
  days: AnalyticsDayRow[];
  watchTimeByCourse: AnalyticsCourseWatchRow[];
  completedTimestamps: string[];
}

interface DayActivity {
  secs: number;
  min: number;
  sessions: number;
  completed: number;
}

function Card({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <section className={cn("min-w-0 rounded-xl bg-card p-4 shadow-card sm:p-6", className)}>
      {children}
    </section>
  );
}

function Metric({
  icon,
  label,
  value,
  children,
  warm,
}: {
  icon: ReactNode;
  label: string;
  value: string;
  children: ReactNode;
  warm?: boolean;
}) {
  return (
    <Card className="flex flex-col gap-3 sm:gap-4">
      <div className="flex items-center gap-2 sm:gap-2.5">
        <span
          className={cn(
            "shrink-0 text-muted-foreground [&_svg]:size-4 sm:[&_svg]:size-5",
            warm && "text-streak",
          )}
        >
          {icon}
        </span>
        <span className="truncate text-xs font-medium text-muted-foreground sm:text-sm">
          {label}
        </span>
      </div>
      <p className="text-xl font-bold tracking-tight text-foreground sm:text-2xl">{value}</p>
      <div className="text-xs text-muted-foreground">{children}</div>
    </Card>
  );
}

function Heatmap({ byDate }: { byDate: Map<string, DayActivity> }) {
  const [range, setRange] = useState<AnalyticsRangePreference>(
    () => readAppSettings().analyticsRange,
  );

  useEffect(() => {
    const syncRange = () => {
      setRange(readAppSettings().analyticsRange);
    };
    window.addEventListener(SETTINGS_CHANGED_EVENT, syncRange);
    return () => window.removeEventListener(SETTINGS_CHANGED_EVENT, syncRange);
  }, []);

  const days = useMemo(() => {
    const end = new Date();
    end.setHours(0, 0, 0, 0);
    const total = range === "1y" ? 52 * 7 : 13 * 7;
    const start = new Date(end);
    start.setDate(end.getDate() - total + 1);
    start.setDate(start.getDate() - start.getDay());
    const out: {
      key: string;
      date: Date;
      secs: number;
      min: number;
      sessions: number;
      completed: number;
    }[] = [];
    for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
      const key = toLocalDateKey(d);
      const entry = byDate.get(key);
      out.push({
        key,
        date: new Date(d),
        secs: entry?.secs ?? 0,
        min: entry?.min ?? 0,
        sessions: entry?.sessions ?? 0,
        completed: entry?.completed ?? 0,
      });
    }
    return out;
  }, [byDate, range]);

  const weeks: (typeof days)[] = [];
  for (let i = 0; i < days.length; i += 7) weeks.push(days.slice(i, i + 7));

  const level = (m: number, completed: number) =>
    m === 0 && completed === 0
      ? "bg-secondary"
      : m < 30
        ? "bg-chart-4/25"
        : m < 60
          ? "bg-chart-4/50"
          : m < 100
            ? "bg-chart-4/75"
            : "bg-chart-4";

  return (
    <Card>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold">Study consistency</h2>
        <div className="flex rounded-lg bg-secondary/75 p-1 text-xs font-medium">
          {(
            [
              ["1y", "Past Year"],
              ["3m", "Past 3 Months"],
            ] as const
          ).map(([k, l]) => (
            <button
              key={k}
              type="button"
              onClick={() => {
                setRange(k);
                writeAppSettings({ ...readAppSettings(), analyticsRange: k });
              }}
              className={cn(
                "rounded-sm px-3 py-1.5 text-muted-foreground transition",
                range === k && "bg-card text-foreground shadow-card dark:bg-accent",
              )}
            >
              {l}
            </button>
          ))}
        </div>
      </div>
      <div className="custom-scrollbar-sm overflow-x-auto pb-2">
        <div className="flex w-max gap-[3px]">
          {weeks.map((w, wi) => (
            <div key={wi} className="flex flex-col gap-[3px]">
              {w.map((d) => {
                const activityParts = [
                  d.secs > 0 ? formatDurationLabel(d.secs) : null,
                  d.completed > 0
                    ? `${d.completed} ${d.completed === 1 ? "lesson" : "lessons"}`
                    : d.sessions > 0
                      ? `${d.sessions} ${d.sessions === 1 ? "session" : "sessions"}`
                      : null,
                ].filter(Boolean);

                return (
                  <Tooltip key={d.key}>
                    <TooltipTrigger asChild>
                      <span
                        className={cn(
                          "block size-3 rounded-[2px] transition hover:ring-2 hover:ring-ring/40",
                          level(d.min, d.completed),
                        )}
                      />
                    </TooltipTrigger>
                    <TooltipContent>
                      {d.date.toLocaleDateString("en-US", {
                        month: "short",
                        day: "numeric",
                        year: "numeric",
                      })}
                      : {activityParts.length > 0 ? activityParts.join(" • ") : "No activity"}
                    </TooltipContent>
                  </Tooltip>
                );
              })}
            </div>
          ))}
        </div>
      </div>
      <div className="mt-4 flex items-center justify-end gap-1.5 text-xs text-muted-foreground">
        Less{" "}
        {[0, 20, 50, 80, 120].map((m) => (
          <span key={m} className={cn("size-3 rounded-[2px]", level(m, 0))} />
        ))}{" "}
        More
      </div>
    </Card>
  );
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

function Velocity({ weekdaySeconds }: { weekdaySeconds: number[] }) {
  const list = WEEKDAYS.map((label, idx) => [label, weekdaySeconds[idx] ?? 0] as const);
  const peak = Math.max(...list.map((v) => v[1]), 0);
  const max = Math.max(peak, 1);

  return (
    <Card>
      <h2 className="text-base font-semibold">Study velocity</h2>
      <p className="mt-1 text-xs text-muted-foreground">Total study time by weekday</p>
      <div className="mt-6 flex h-52 items-end gap-3">
        {list.map(([d, secs]) => {
          const pct = peak > 0 ? Math.max(secs > 0 ? 8 : 3, (secs / max) * 80) : 3;
          const label = formatDurationLabel(secs);
          return (
            <Tooltip key={d}>
              <TooltipTrigger asChild>
                <div className="group flex h-full flex-1 flex-col items-center justify-end gap-2">
                  <span className="text-[11px] font-semibold text-muted-foreground opacity-0 transition group-hover:opacity-100">
                    {label}
                  </span>
                  <div
                    className={cn(
                      "w-full max-w-10 rounded-t transition-all",
                      peak > 0 && secs === peak
                        ? "bg-chart-2 shadow-xs group-hover:opacity-90"
                        : "bg-secondary hover:bg-foreground/30",
                    )}
                    style={{ height: `${pct}%` }}
                  />
                  <span className="text-xs text-muted-foreground">{d}</span>
                </div>
              </TooltipTrigger>
              <TooltipContent>
                {d}: {label}
              </TooltipContent>
            </Tooltip>
          );
        })}
      </div>
    </Card>
  );
}

interface TagFocus {
  label: string;
  shortLabel: string;
  meta: string;
  pct: number;
  cls: string;
}

const CHART_CLASSES = [
  "stroke-chart-1 bg-chart-1",
  "stroke-chart-2 bg-chart-2",
  "stroke-chart-3 bg-chart-3",
  "stroke-chart-4 bg-chart-4",
] as const;

function LearningFocus({
  courses,
  watchTimeByCourse,
}: {
  courses: Course[];
  watchTimeByCourse: Map<string, number>;
}) {
  const { fields, mode } = useMemo<{
    fields: TagFocus[];
    mode: "watchTime" | "library";
  }>(() => {
    if (courses.length === 0) return { fields: [], mode: "library" };

    const hasWatchTime = courses.some((c) => (watchTimeByCourse.get(c.id) ?? 0) > 0);
    const activeMode: "watchTime" | "library" = hasWatchTime ? "watchTime" : "library";
    const tagStats = new Map<string, { weight: number; courseTitles: string[] }>();

    for (const c of courses) {
      const weight = hasWatchTime ? (watchTimeByCourse.get(c.id) ?? 0) : 1;
      if (weight <= 0) continue;

      const tags = (c.tags ?? []).map((t) => t.trim()).filter(Boolean);
      const keys = tags.length > 0 ? tags : ["Untagged"];

      for (const key of keys) {
        const prev = tagStats.get(key);
        if (prev) {
          prev.weight += weight / keys.length;
          if (prev.courseTitles.length < 3) prev.courseTitles.push(c.title);
        } else {
          tagStats.set(key, {
            weight: weight / keys.length,
            courseTitles: [c.title],
          });
        }
      }
    }

    if (tagStats.size === 0) return { fields: [], mode: activeMode };

    const sorted = Array.from(tagStats.entries()).sort((a, b) => b[1].weight - a[1].weight);
    const top = sorted.slice(0, 4);
    const rest = sorted.slice(4);
    if (rest.length > 0) {
      const otherWeight = rest.reduce((acc, [, v]) => acc + v.weight, 0);
      top.push([
        "Other",
        {
          weight: otherWeight,
          courseTitles: rest.map(([k]) => k).slice(0, 3),
        },
      ]);
    }

    const total = top.reduce((acc, [, v]) => acc + v.weight, 0) || 1;
    const exactPcts = top.map(([, v]) => (v.weight / total) * 100);
    const floors = exactPcts.map((p) => Math.floor(p));
    const remainder = 100 - floors.reduce((a, b) => a + b, 0);
    const byFrac = exactPcts
      .map((p, idx) => ({ idx, frac: p - (floors[idx] ?? 0) }))
      .sort((a, b) => b.frac - a.frac);
    for (let i = 0; i < remainder && i < byFrac.length; i++) {
      const target = byFrac[i];
      if (target) floors[target.idx] = (floors[target.idx] ?? 0) + 1;
    }

    const items = top.map(([label, data], idx) => ({
      label,
      shortLabel: label.length > 14 ? `${label.slice(0, 12)}…` : label,
      meta: data.courseTitles.join(" · "),
      pct: floors[idx] ?? 0,
      cls: CHART_CLASSES[idx] ?? "stroke-foreground/40 bg-foreground/40",
    }));

    return { fields: items, mode: activeMode };
  }, [courses, watchTimeByCourse]);

  const r = 52;
  const c = 2 * Math.PI * r;
  let offset = 0;
  const topField = fields[0] ?? { pct: 0, shortLabel: "Tags" };
  const nonZeroCount = fields.filter((u) => u.pct > 0).length;
  const gap = nonZeroCount > 1 ? 2 : 0;

  return (
    <Card>
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold">Learning focus</h2>
        <span className="shrink-0 text-xs text-muted-foreground">
          {mode === "watchTime" ? "Watch time by tag" : "Courses by tag"}
        </span>
      </div>

      {fields.length === 0 ? (
        <div className="mt-8 flex h-44 items-center justify-center text-sm text-muted-foreground">
          Add courses or tags to see focus breakdown.
        </div>
      ) : (
        <div className="mt-6 flex flex-col items-center gap-8 sm:flex-row">
          <div className="relative size-44 shrink-0">
            <svg viewBox="0 0 128 128" className="size-full -rotate-90">
              {fields.map((u) => {
                const len = (u.pct / 100) * c;
                const el =
                  u.pct > 0 ? (
                    <circle
                      key={u.label}
                      cx="64"
                      cy="64"
                      r={r}
                      fill="none"
                      strokeWidth="16"
                      className={u.cls.split(" ")[0]}
                      strokeDasharray={`${Math.max(0, len - gap)} ${c - len + gap}`}
                      strokeDashoffset={-offset}
                    />
                  ) : null;
                offset += len;
                return el;
              })}
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center px-2 text-center">
              <span className="text-2xl font-bold">{topField.pct}%</span>
              <span className="max-w-[100px] truncate text-[11px] font-medium text-muted-foreground">
                {topField.shortLabel}
              </span>
            </div>
          </div>
          <ul className="min-w-0 w-full space-y-3 sm:w-auto sm:flex-1">
            {fields.map((u) => (
              <li key={u.label} className="flex items-start gap-3 text-sm">
                <span
                  className={cn("mt-1.5 size-2.5 shrink-0 rounded-full", u.cls.split(" ")[1])}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium text-foreground">{u.label}</span>
                    <span className="shrink-0 font-semibold text-foreground/85">{u.pct}%</span>
                  </div>
                  <p className="truncate text-xs text-muted-foreground">{u.meta}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}

const EMPTY_SUMMARY: AnalyticsSummaryResponse = {
  days: [],
  watchTimeByCourse: [],
  completedTimestamps: [],
};

export function AnalyticsDashboard() {
  const { courses, isLoading: coursesLoading } = useCoursesList();
  const [summary, setSummary] = useState<AnalyticsSummaryResponse>(EMPTY_SUMMARY);
  const [totalNotes, setTotalNotes] = useState<number>(0);
  const [coursesWithNotes, setCoursesWithNotes] = useState<number>(0);
  const [dataLoading, setDataLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [summaryRes, notesStats] = await Promise.all([
          apiJson<AnalyticsSummaryResponse>("/api/analytics/summary").catch(() => EMPTY_SUMMARY),
          apiJson<{ totalNotes?: number; coursesWithNotes?: number }>("/api/notes/stats").catch(
            () => ({ totalNotes: 0, coursesWithNotes: 0 }),
          ),
        ]);
        if (cancelled) return;
        setSummary({
          days: Array.isArray(summaryRes?.days) ? summaryRes.days : [],
          watchTimeByCourse: Array.isArray(summaryRes?.watchTimeByCourse)
            ? summaryRes.watchTimeByCourse
            : [],
          completedTimestamps: Array.isArray(summaryRes?.completedTimestamps)
            ? summaryRes.completedTimestamps
            : [],
        });
        setTotalNotes(Number(notesStats?.totalNotes) || 0);
        setCoursesWithNotes(Number(notesStats?.coursesWithNotes) || 0);
      } finally {
        if (!cancelled) setDataLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const computed = useMemo(() => {
    const byDate = new Map<string, DayActivity>();
    const weekdaySeconds = [0, 0, 0, 0, 0, 0, 0]; // Mon..Sun
    let totalWatchSeconds = 0;
    let weekWatchSeconds = 0;

    const now = new Date();
    now.setHours(0, 0, 0, 0);
    const weekAgo = new Date(now);
    weekAgo.setDate(weekAgo.getDate() - 6);

    for (const row of summary.days) {
      const secs = Math.max(0, Number(row.watch_time_seconds) || 0);
      const sessions = Math.max(0, Number(row.sessions_count) || 0);
      totalWatchSeconds += secs;

      if (row.date) {
        const parsed = new Date(`${row.date}T00:00:00`);
        if (!Number.isNaN(parsed.getTime())) {
          if (parsed >= weekAgo && parsed <= now) weekWatchSeconds += secs;
          const jsDay = parsed.getDay(); // 0=Sun..6=Sat
          const monIdx = jsDay === 0 ? 6 : jsDay - 1;
          weekdaySeconds[monIdx] = (weekdaySeconds[monIdx] ?? 0) + secs;
        }
        const prev = byDate.get(row.date);
        const totalDaySecs = (prev?.secs ?? 0) + secs;
        byDate.set(row.date, {
          secs: totalDaySecs,
          min: Math.round(totalDaySecs / 60),
          sessions: (prev?.sessions ?? 0) + sessions,
          completed: prev?.completed ?? 0,
        });
      }
    }

    for (const ts of summary.completedTimestamps) {
      const d = new Date(ts);
      if (Number.isNaN(d.getTime())) continue;
      const key = toLocalDateKey(d);
      const prev = byDate.get(key);
      if (prev) {
        prev.completed += 1;
      } else {
        byDate.set(key, { secs: 0, min: 0, sessions: 0, completed: 1 });
      }
    }

    const watchTimeByCourse = new Map<string, number>();
    for (const entry of summary.watchTimeByCourse) {
      if (!entry.courseId) continue;
      const secs = Math.max(0, Number(entry.seconds) || 0);
      if (secs > 0) {
        watchTimeByCourse.set(entry.courseId, (watchTimeByCourse.get(entry.courseId) ?? 0) + secs);
      }
    }

    // Current & best consecutive-day streaks
    const activeDates = Array.from(byDate.entries())
      .filter(([, v]) => v.secs > 0 || v.completed > 0)
      .map(([k]) => k)
      .sort();
    const activeSet = new Set(activeDates);

    let currentStreak = 0;
    const cursor = new Date(now);
    if (!activeSet.has(toLocalDateKey(cursor))) {
      cursor.setDate(cursor.getDate() - 1);
    }
    while (activeSet.has(toLocalDateKey(cursor))) {
      currentStreak += 1;
      cursor.setDate(cursor.getDate() - 1);
    }

    let bestStreak = 0;
    let run = 0;
    let prevTime: number | null = null;
    for (const dateKey of activeDates) {
      const t = new Date(`${dateKey}T00:00:00`).getTime();
      if (prevTime !== null && Math.round((t - prevTime) / 864e5) === 1) {
        run += 1;
      } else {
        run = 1;
      }
      if (run > bestStreak) bestStreak = run;
      prevTime = t;
    }

    const completedCourses = courses.filter(
      (c) => c.completionPercentage >= 100 || c.progress >= 100,
    ).length;
    const completionPct =
      courses.length > 0 ? Math.round((completedCourses / courses.length) * 100) : 0;

    return {
      byDate,
      weekdaySeconds,
      watchTimeByCourse,
      totalWatchSeconds,
      weekWatchSeconds,
      currentStreak,
      bestStreak,
      completedCourses,
      completionPct,
    };
  }, [summary, courses]);

  return (
    <div className="mx-auto w-full max-w-[1440px] px-4 pb-8 pt-4 sm:px-8 sm:pb-12 sm:pt-8 lg:px-10">
      <header className="mb-4 flex items-center justify-between gap-4 sm:mb-6">
        <h1 className="text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
          Statistics
        </h1>
      </header>

      {coursesLoading || dataLoading ? (
        <AnalyticsSkeleton />
      ) : (
        <div className="space-y-4 sm:space-y-6">
          <div className="grid grid-cols-2 gap-3 sm:gap-5 xl:grid-cols-4">
            <Metric
              icon={<Clock className="size-5 text-chart-2" />}
              label="Watch time"
              value={formatDurationLabel(computed.totalWatchSeconds)}
            >
              <span className="rounded bg-chart-4/10 px-2 py-1 font-semibold text-chart-4">
                +{formatDurationLabel(computed.weekWatchSeconds)} last 7 days
              </span>
            </Metric>
            <Metric
              warm
              icon={<Flame className="size-5" />}
              label="Streak"
              value={`${computed.currentStreak} ${computed.currentStreak === 1 ? "day" : "days"}`}
            >
              Personal best: {computed.bestStreak} {computed.bestStreak === 1 ? "day" : "days"}
            </Metric>
            <Metric
              icon={<CheckCircle2 className="size-5 text-chart-4" />}
              label="Completed courses"
              value={`${computed.completedCourses} / ${courses.length}`}
            >
              <div className="h-1.5 overflow-hidden rounded-full bg-secondary">
                <div
                  className="h-full rounded-full bg-chart-4"
                  style={{ width: `${computed.completionPct}%` }}
                />
              </div>
            </Metric>
            <Metric
              icon={<BookOpen className="size-5 text-chart-1" />}
              label="Notes"
              value={String(totalNotes)}
            >
              Across {coursesWithNotes} {coursesWithNotes === 1 ? "course" : "courses"}
            </Metric>
          </div>
          <Heatmap byDate={computed.byDate} />
          <div className="grid gap-6 lg:grid-cols-2">
            <Velocity weekdaySeconds={computed.weekdaySeconds} />
            <LearningFocus courses={courses} watchTimeByCourse={computed.watchTimeByCourse} />
          </div>
        </div>
      )}
    </div>
  );
}
