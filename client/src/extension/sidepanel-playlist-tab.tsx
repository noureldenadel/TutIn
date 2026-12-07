import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Minus, Plus } from "lucide-react";
import { toast } from "sonner";

import { openBrowserTab } from "@/extension/bridge";
import { apiRequest } from "@/lib/api";
import {
  fetchCourseCurriculum,
  markVideoComplete,
  subscribeCourseCurriculumChanged,
  type CourseCurriculumData,
  type CourseLessonItem,
} from "@/lib/course-lessons";
import { isDirectLinkCourse, type Course } from "@/lib/courses";
import { cn } from "@/lib/utils";

interface SidePanelPlaylistTabProps {
  course: Course;
  onCourseUpdated: (updated: Course) => void;
  isVisible: boolean;
}

function resolveCheckedLessons(course: Course): number[] {
  const total = Math.max(0, course.totalVideos || course.lessons || 0);
  const completedCount = Math.min(total, Math.max(0, course.completedVideos || 0));
  const rawArr = course.customMetadata?.["externalCheckedLessons"];

  if (Array.isArray(rawArr)) {
    const unique = Array.from(
      new Set(
        rawArr
          .map((item) => Math.floor(Number(item)))
          .filter((n) => Number.isFinite(n) && n >= 1 && n <= total),
      ),
    ).sort((a, b) => a - b);
    if (unique.length === completedCount) {
      return unique;
    }
  }

  return Array.from({ length: completedCount }, (_, idx) => idx + 1);
}

function resolveExternalLessonTargetUrl(lesson: CourseLessonItem): string | null {
  if (lesson.url && /^https?:\/\//i.test(lesson.url.trim())) {
    return lesson.url.trim();
  }
  if (lesson.youtubeId) {
    return `https://www.youtube.com/watch?v=${encodeURIComponent(lesson.youtubeId)}`;
  }
  return null;
}

export function SidePanelPlaylistTab({
  course,
  onCourseUpdated,
  isVisible,
}: SidePanelPlaylistTabProps) {
  const isExternal = isDirectLinkCourse(course);
  const initialTotal = Math.max(0, course.totalVideos || course.lessons || 0);

  const [totalLessons, setTotalLessons] = useState<number>(initialTotal);
  const [totalDraft, setTotalDraft] = useState<string>(String(initialTotal));
  const [checkedSet, setCheckedSet] = useState<Set<number>>(
    () => new Set(resolveCheckedLessons(course)),
  );
  const [curriculum, setCurriculum] = useState<CourseCurriculumData | null>(null);
  const [loadingCurriculum, setLoadingCurriculum] = useState(false);
  const [openModules, setOpenModules] = useState<Record<string, boolean>>({});
  const [togglingIds, setTogglingIds] = useState<Set<string>>(() => new Set());
  const [dragState, setDragState] = useState<{
    mode: "external" | "structured";
    startIdx: number;
    targetValue: boolean;
  } | null>(null);

  const courseRef = useRef(course);
  courseRef.current = course;
  const totalLessonsRef = useRef(totalLessons);
  totalLessonsRef.current = totalLessons;
  const checkedSetRef = useRef(checkedSet);
  checkedSetRef.current = checkedSet;
  const curriculumRef = useRef(curriculum);
  curriculumRef.current = curriculum;
  const isDragOrBulkRef = useRef(false);
  isDragOrBulkRef.current = Boolean(dragState);
  const isBulkSavingRef = useRef(false);
  const dragInitialExternalRef = useRef<Set<number>>(new Set());
  const dragInitialStructuredRef = useRef<Array<{ lessonId: string; isCompleted: boolean }>>([]);

  // Sync external playlist counters when course changes or updates externally
  useEffect(() => {
    if (!isExternal) return;
    const nextTotal = Math.max(0, course.totalVideos || course.lessons || 0);
    setTotalLessons(nextTotal);
    setTotalDraft(String(nextTotal));
    setCheckedSet(new Set(resolveCheckedLessons(course)));
  }, [
    isExternal,
    course,
    course.id,
    course.totalVideos,
    course.lessons,
    course.completedVideos,
    course.customMetadata,
  ]);

  // Fetch & subscribe to structured curriculum for YouTube / Drive / Local courses
  useEffect(() => {
    if (isExternal) {
      setCurriculum(null);
      return;
    }

    let cancelled = false;
    setLoadingCurriculum(true);
    void fetchCourseCurriculum(course.id, true)
      .then((data) => {
        if (!cancelled) setCurriculum(data);
      })
      .finally(() => {
        if (!cancelled) setLoadingCurriculum(false);
      });

    const unsub = subscribeCourseCurriculumChanged(course.id, (data) => {
      if (!cancelled && !isDragOrBulkRef.current && !isBulkSavingRef.current) {
        setCurriculum(data);
      }
    });
    return () => {
      cancelled = true;
      unsub();
    };
  }, [course.id, isExternal]);

  useEffect(() => {
    if (!isExternal && isVisible && !isDragOrBulkRef.current && !isBulkSavingRef.current) {
      void fetchCourseCurriculum(course.id, true).then((data) => {
        if (!isDragOrBulkRef.current && !isBulkSavingRef.current) {
          setCurriculum(data);
        }
      });
    }
  }, [course.id, isExternal, isVisible]);

  const persistExternalProgress = useCallback(
    async (nextTotal: number, nextChecked: Set<number>, rollbackChecked?: Set<number>) => {
      const snapshotCourse = courseRef.current;
      const prevTotal = totalLessonsRef.current;
      const prevChecked = new Set(rollbackChecked ?? checkedSetRef.current);

      const clampedTotal = Math.max(0, Math.min(999, Math.floor(nextTotal)));
      const sortedChecked = Array.from(nextChecked)
        .filter((n) => n >= 1 && n <= clampedTotal)
        .sort((a, b) => a - b);
      const completedVideos = sortedChecked.length;
      const completionPercentage =
        clampedTotal > 0 ? Math.round((completedVideos / clampedTotal) * 1000) / 10 : 0;
      const progress =
        completionPercentage >= 100
          ? 100
          : Math.min(99, Math.max(0, Math.round(completionPercentage)));

      const nextCustomMeta = {
        ...(snapshotCourse.customMetadata ?? {}),
        externalCheckedLessons: sortedChecked,
      };

      setTotalLessons(clampedTotal);
      setTotalDraft(String(clampedTotal));
      setCheckedSet(new Set(sortedChecked));
      onCourseUpdated({
        ...snapshotCourse,
        totalVideos: clampedTotal,
        lessons: clampedTotal,
        completedVideos,
        completionPercentage,
        progress,
        customMetadata: nextCustomMeta,
      });

      const res = await apiRequest(`/api/courses/${encodeURIComponent(snapshotCourse.id)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          totalVideos: clampedTotal,
          completedVideos,
          completionPercentage,
          customMetadata: nextCustomMeta,
        }),
      });

      if (!res.ok) {
        setTotalLessons(prevTotal);
        setTotalDraft(String(prevTotal));
        setCheckedSet(prevChecked);
        onCourseUpdated(snapshotCourse);
        toast.error("Failed to save progress");
      }
    },
    [onCourseUpdated],
  );

  const handleToggleExternalLesson = (lessonNum: number) => {
    const next = new Set(checkedSet);
    if (next.has(lessonNum)) next.delete(lessonNum);
    else next.add(lessonNum);
    void persistExternalProgress(totalLessons, next);
  };

  const commitExternalTotal = (rawValue: string) => {
    const parsed = parseInt(rawValue, 10);
    if (!Number.isFinite(parsed)) {
      setTotalDraft(String(totalLessons));
      return;
    }
    const clamped = Math.max(0, Math.min(999, parsed));
    if (clamped === totalLessons) {
      setTotalDraft(String(totalLessons));
      return;
    }
    void persistExternalProgress(clamped, checkedSet);
  };

  const handleToggleStructuredLesson = async (lesson: CourseLessonItem) => {
    if (togglingIds.has(lesson.lessonId) || !curriculum) return;
    const nextDone = !lesson.isCompleted;
    const prevCurriculum = curriculum;
    const prevCourse = courseRef.current;

    const nextLessons = curriculum.lessons.map((l) =>
      l.lessonId === lesson.lessonId ? { ...l, isCompleted: nextDone } : l,
    );
    const doneCount = nextLessons.filter((l) => l.isCompleted).length;
    const totalCount = nextLessons.length;
    const pct = totalCount > 0 ? Math.round((doneCount / totalCount) * 1000) / 10 : 0;
    const progress = pct >= 100 ? 100 : Math.min(99, Math.max(0, Math.round(pct)));

    setCurriculum({ ...curriculum, lessons: nextLessons });
    onCourseUpdated({
      ...prevCourse,
      totalVideos: totalCount,
      lessons: totalCount,
      completedVideos: doneCount,
      completionPercentage: pct,
      progress,
    });
    setTogglingIds((prev) => new Set(prev).add(lesson.lessonId));

    try {
      await markVideoComplete(lesson.lessonId, nextDone, prevCourse.id);
    } catch {
      setCurriculum(prevCurriculum);
      onCourseUpdated(prevCourse);
      toast.error("Failed to update lesson");
    } finally {
      setTogglingIds((prev) => {
        const next = new Set(prev);
        next.delete(lesson.lessonId);
        return next;
      });
    }
  };

  const commitBulkStructuredLessons = useCallback(
    async (
      updates: Array<{ lessonId: string; done: boolean }>,
      prevLessonsSnapshot: CourseLessonItem[],
    ) => {
      if (updates.length === 0 || !curriculumRef.current) return;
      const prevCourse = courseRef.current;
      const cur = curriculumRef.current;
      const doneCount = cur.lessons.filter((l) => l.isCompleted).length;
      const totalCount = cur.lessons.length;
      const pct = totalCount > 0 ? Math.round((doneCount / totalCount) * 1000) / 10 : 0;
      const progress = pct >= 100 ? 100 : Math.min(99, Math.max(0, Math.round(pct)));

      onCourseUpdated({
        ...prevCourse,
        totalVideos: totalCount,
        lessons: totalCount,
        completedVideos: doneCount,
        completionPercentage: pct,
        progress,
      });

      isBulkSavingRef.current = true;
      try {
        await Promise.all(updates.map((u) => markVideoComplete(u.lessonId, u.done)));
        const refreshed = await fetchCourseCurriculum(prevCourse.id, true);
        setCurriculum(refreshed);
      } catch {
        setCurriculum((curr) => (curr ? { ...curr, lessons: prevLessonsSnapshot } : curr));
        onCourseUpdated(prevCourse);
        toast.error("Failed to update lessons");
      } finally {
        isBulkSavingRef.current = false;
      }
    },
    [onCourseUpdated],
  );

  // Drag-to-multicheck matching CoursePlayer's PlaylistTab
  useEffect(() => {
    if (!dragState) return;

    const handlePointerMove = (e: PointerEvent) => {
      const el = document.elementFromPoint(e.clientX, e.clientY);
      const row = el?.closest<HTMLElement>("[data-lesson-idx]");
      if (!row) return;
      const hoverIdx = Number(row.dataset["lessonIdx"]);
      if (!Number.isInteger(hoverIdx)) return;

      const min = Math.min(dragState.startIdx, hoverIdx);
      const max = Math.max(dragState.startIdx, hoverIdx);

      if (dragState.mode === "external") {
        const next = new Set(dragInitialExternalRef.current);
        for (let i = min; i <= max; i += 1) {
          const lessonNum = i + 1;
          if (dragState.targetValue) next.add(lessonNum);
          else next.delete(lessonNum);
        }
        setCheckedSet(next);
        return;
      }

      const cur = curriculumRef.current;
      if (!cur) return;
      const initial = dragInitialStructuredRef.current;
      let changed = false;
      const nextLessons = cur.lessons.map((l, idx) => {
        const origDone = initial[idx]?.isCompleted ?? l.isCompleted;
        const targetDone = idx >= min && idx <= max ? dragState.targetValue : origDone;
        if (l.isCompleted !== targetDone) {
          changed = true;
          return { ...l, isCompleted: targetDone };
        }
        return l;
      });
      if (changed) {
        setCurriculum({ ...cur, lessons: nextLessons });
      }
    };

    const stopDrag = () => {
      if (dragState.mode === "external") {
        const initial = dragInitialExternalRef.current;
        const current = checkedSetRef.current;
        const changed =
          initial.size !== current.size || Array.from(current).some((item) => !initial.has(item));
        setDragState(null);
        if (changed) {
          void persistExternalProgress(totalLessonsRef.current, current, initial);
        }
        return;
      }

      const cur = curriculumRef.current;
      const initial = dragInitialStructuredRef.current;
      setDragState(null);
      if (!cur) return;

      const updates: Array<{ lessonId: string; done: boolean }> = [];
      const prevLessonsSnapshot = cur.lessons.map((l, idx) => ({
        ...l,
        isCompleted: initial[idx]?.isCompleted ?? l.isCompleted,
      }));
      cur.lessons.forEach((l, idx) => {
        const origDone = initial[idx]?.isCompleted ?? l.isCompleted;
        if (l.isCompleted !== origDone) {
          updates.push({ lessonId: l.lessonId, done: l.isCompleted });
        }
      });
      if (updates.length > 0) {
        void commitBulkStructuredLessons(updates, prevLessonsSnapshot);
      }
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", stopDrag);
    window.addEventListener("pointercancel", stopDrag);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", stopDrag);
      window.removeEventListener("pointercancel", stopDrag);
    };
  }, [commitBulkStructuredLessons, dragState, persistExternalProgress]);

  const lessonsByModule = useMemo(() => {
    if (!curriculum) return [];
    const grouped = new Map<string, CourseLessonItem[]>();
    for (const l of curriculum.lessons) {
      const list = grouped.get(l.moduleId) ?? [];
      list.push(l);
      grouped.set(l.moduleId, list);
    }
    return curriculum.modules.map((mod) => ({
      mod,
      lessons: grouped.get(mod.id) ?? [],
    }));
  }, [curriculum]);

  const lessonIndexById = useMemo(() => {
    const map = new Map<string, number>();
    if (!curriculum) return map;
    curriculum.lessons.forEach((l, idx) => {
      map.set(l.lessonId, idx);
    });
    return map;
  }, [curriculum]);

  if (isExternal) {
    const doneCount = checkedSet.size;
    const pct = totalLessons > 0 ? Math.round((doneCount / totalLessons) * 100) : 0;

    return (
      <div className={cn("flex h-full flex-col", dragState && "select-none")}>
        <div className="space-y-2 border-b border-border/50 px-3 py-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-mono text-xs tabular-nums">
              <span className="font-semibold text-foreground">
                {doneCount} / {totalLessons}
              </span>
              <span className="text-muted-foreground">{pct}%</span>
            </div>

            <div className="flex items-center rounded-lg bg-secondary/75 p-0.5">
              <button
                type="button"
                aria-label="Decrease total lessons"
                onClick={() =>
                  void persistExternalProgress(Math.max(0, totalLessons - 1), checkedSet)
                }
                className="flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"
              >
                <Minus className="size-3" />
              </button>
              <input
                type="number"
                min={0}
                max={999}
                aria-label="Total lessons"
                value={totalDraft}
                onChange={(e) => setTotalDraft(e.target.value)}
                onBlur={(e) => commitExternalTotal(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.currentTarget.blur();
                  }
                }}
                className="w-10 bg-transparent text-center font-mono text-xs font-semibold tabular-nums text-foreground focus-visible:outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
              />
              <button
                type="button"
                aria-label="Increase total lessons"
                onClick={() =>
                  void persistExternalProgress(Math.min(999, totalLessons + 1), checkedSet)
                }
                className="flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"
              >
                <Plus className="size-3" />
              </button>
            </div>
          </div>

          <div className="h-1.5 w-full overflow-hidden rounded-full bg-secondary">
            <div
              className="h-full rounded-full bg-chart-4 transition-[width] duration-200"
              style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
            />
          </div>
        </div>

        {totalLessons === 0 ? (
          <div className="flex flex-1 items-center justify-center px-6 text-center">
            <p className="text-xs text-muted-foreground">Set lesson count above.</p>
          </div>
        ) : (
          <ol className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2.5 py-2.5 custom-scrollbar-sm">
            {Array.from({ length: totalLessons }, (_, idx) => {
              const lessonNum = idx + 1;
              const isChecked = checkedSet.has(lessonNum);
              return (
                <li key={lessonNum} data-lesson-idx={idx}>
                  <button
                    type="button"
                    title="Click or drag to mark lessons"
                    onPointerDown={(e) => {
                      if (e.button !== 0) return;
                      e.preventDefault();
                      const initial = new Set(checkedSet);
                      dragInitialExternalRef.current = initial;
                      const targetValue = !isChecked;
                      const next = new Set(initial);
                      if (targetValue) next.add(lessonNum);
                      else next.delete(lessonNum);
                      setDragState({ mode: "external", startIdx: idx, targetValue });
                      setCheckedSet(next);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === " " || e.key === "Enter") {
                        e.preventDefault();
                        handleToggleExternalLesson(lessonNum);
                      }
                    }}
                    className="flex w-full touch-none items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs transition-colors hover:bg-secondary/75"
                  >
                    <span
                      className={cn(
                        "flex size-4.5 shrink-0 items-center justify-center rounded-full border-2 border-border transition-colors",
                        isChecked && "border-chart-4 bg-chart-4 text-primary-foreground",
                      )}
                    >
                      {isChecked && <Check className="size-2.5" strokeWidth={3} />}
                    </span>
                    <span
                      className={cn(
                        "min-w-0 flex-1 truncate",
                        isChecked
                          ? "text-muted-foreground line-through"
                          : "font-medium text-foreground",
                      )}
                    >
                      Lesson {lessonNum}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    );
  }

  const allLessons = curriculum?.lessons ?? [];
  const doneCount = allLessons.filter((l) => l.isCompleted).length;
  const totalCount = allLessons.length;
  const pct = totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : 0;
  const multiModule = lessonsByModule.length > 1;

  return (
    <div className={cn("flex h-full flex-col", dragState && "select-none")}>
      <div className="space-y-2 border-b border-border/50 px-3 py-2.5">
        <div className="flex items-center justify-between font-mono text-xs tabular-nums">
          <span className="font-semibold text-foreground">
            {doneCount} / {totalCount}
          </span>
          <span className="text-muted-foreground">{pct}%</span>
        </div>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-secondary">
          <div
            className="h-full rounded-full bg-chart-4 transition-[width] duration-200"
            style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
          />
        </div>
      </div>

      {loadingCurriculum && !curriculum ? (
        <div className="flex flex-1 items-center justify-center text-xs text-muted-foreground">
          Loading…
        </div>
      ) : totalCount === 0 ? (
        <div className="flex flex-1 items-center justify-center px-6 text-center">
          <p className="text-xs text-muted-foreground">No lessons in this course.</p>
        </div>
      ) : (
        <div className="min-h-0 flex-1 divide-y divide-border/50 overflow-y-auto px-2.5 py-2 custom-scrollbar-sm">
          {lessonsByModule.map(({ mod, lessons }) => {
            const isOpen = openModules[mod.id] ?? true;
            const modDone = lessons.filter((l) => l.isCompleted).length;
            return (
              <div key={mod.id} className="py-1.5 first:pt-0 last:pb-0">
                {multiModule && (
                  <button
                    type="button"
                    onClick={() =>
                      setOpenModules((prev) => ({ ...prev, [mod.id]: !(prev[mod.id] ?? true) }))
                    }
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs transition-colors hover:bg-secondary/60"
                  >
                    <ChevronDown
                      className={cn(
                        "size-3.5 shrink-0 text-muted-foreground transition-transform duration-200",
                        !isOpen && "-rotate-90",
                      )}
                    />
                    <span className="min-w-0 flex-1 truncate font-semibold text-foreground">
                      {mod.title}
                    </span>
                    <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                      {modDone}/{lessons.length}
                    </span>
                  </button>
                )}

                {(!multiModule || isOpen) && (
                  <ol className={cn("space-y-1", multiModule && "mt-1")}>
                    {lessons.map((lesson, idx) => {
                      const targetUrl = resolveExternalLessonTargetUrl(lesson);
                      const flatIdx = lessonIndexById.get(lesson.lessonId) ?? idx;
                      return (
                        <li
                          key={lesson.lessonId}
                          data-lesson-idx={flatIdx}
                          className="flex items-center gap-2 rounded-lg px-2 py-1.5 transition-colors hover:bg-secondary/60"
                        >
                          <button
                            type="button"
                            aria-label={lesson.isCompleted ? "Mark as not done" : "Mark as done"}
                            title="Click or drag to mark lessons"
                            onPointerDown={(e) => {
                              if (e.button !== 0 || !curriculum) return;
                              e.preventDefault();
                              dragInitialStructuredRef.current = curriculum.lessons.map((l) => ({
                                lessonId: l.lessonId,
                                isCompleted: Boolean(l.isCompleted),
                              }));
                              const targetValue = !lesson.isCompleted;
                              setDragState({
                                mode: "structured",
                                startIdx: flatIdx,
                                targetValue,
                              });
                              setCurriculum({
                                ...curriculum,
                                lessons: curriculum.lessons.map((l, j) =>
                                  j === flatIdx ? { ...l, isCompleted: targetValue } : l,
                                ),
                              });
                            }}
                            onKeyDown={(e) => {
                              if (e.key === " " || e.key === "Enter") {
                                e.preventDefault();
                                void handleToggleStructuredLesson(lesson);
                              }
                            }}
                            className={cn(
                              "flex size-4.5 shrink-0 touch-none items-center justify-center rounded-full border-2 border-border transition-colors hover:border-chart-4/60",
                              lesson.isCompleted &&
                                "border-chart-4 bg-chart-4 text-primary-foreground",
                            )}
                          >
                            {lesson.isCompleted && <Check className="size-2.5" strokeWidth={3} />}
                          </button>

                          <button
                            type="button"
                            disabled={!targetUrl}
                            onClick={() => {
                              if (targetUrl) openBrowserTab(targetUrl);
                            }}
                            className={cn(
                              "flex min-w-0 flex-1 items-center gap-2 text-left text-xs",
                              targetUrl ? "cursor-pointer" : "cursor-default",
                            )}
                          >
                            <span className="w-4 shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                              {String(idx + 1).padStart(2, "0")}
                            </span>
                            <span
                              className={cn(
                                "min-w-0 flex-1 truncate",
                                lesson.isCompleted ? "text-muted-foreground" : "text-foreground",
                              )}
                            >
                              {lesson.title}
                            </span>
                            {lesson.durationSec > 0 && (
                              <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                                {lesson.duration}
                              </span>
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ol>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
