import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Camera, Check, Clock, ExternalLink, Pencil, Plus, Trash2, X } from "lucide-react";
import { toast } from "sonner";

import { RichNoteHtmlContent, RichNoteSurface } from "@/components/notes/rich-note-surface";
import { Button } from "@/components/ui/button";
import { NotesListSkeleton } from "@/components/ui/skeleton";
import {
  captureTabScreenshotForNote,
  navigateTabUrl,
  openBrowserTab,
  seekTabVideo,
  setTabVideoPlayback,
  type ActiveTabMetadata,
  type ExtensionSettingsState,
  type VideoPlayerState,
} from "@/extension/bridge";
import { normalizeCourseUrl } from "@/extension/course-matcher";
import { apiRequest } from "@/lib/api";
import {
  fetchCourseCurriculum,
  formatTimestamp,
  type CourseLessonItem,
} from "@/lib/course-lessons";
import {
  createNoteOnServer,
  deleteCourseNoteById,
  extractImagesFromHtml,
  fetchCourseNotes,
  hasMeaningfulHtmlContent,
  subscribeCourseNotesChanged,
  updateCourseNoteContent,
  type NoteItem,
} from "@/lib/course-notes";
import { generateId, type Course } from "@/lib/courses";
import { saveMediaDataUrl } from "@/lib/media-store";
import { cn } from "@/lib/utils";

export interface PendingScreenshotPayload {
  dataUrl: string;
  currentTime: number;
  pageUrl: string;
  title: string;
  token: number;
}

export interface PendingCuePayload {
  start: number;
  text: string;
  token: number;
}

interface SidePanelNotesTabProps {
  course: Course;
  tabId: number | null;
  tabMeta: ActiveTabMetadata;
  videoState: VideoPlayerState | null;
  settings: ExtensionSettingsState;
  pendingScreenshot: PendingScreenshotPayload | null;
  onClearPendingScreenshot: () => void;
  pendingCue: PendingCuePayload | null;
  onClearPendingCue: () => void;
}

type ScopeFilter = "lesson" | "all";

function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildImageBlockHtml(vaultUri: string): string {
  const escaped = escapeHtmlText(vaultUri);
  return `<div data-note-image-block="true"><img src="${escaped}" alt="Screenshot"></div>`;
}

export function SidePanelNotesTab({
  course,
  tabId,
  tabMeta,
  videoState,
  settings,
  pendingScreenshot,
  onClearPendingScreenshot,
  pendingCue,
  onClearPendingCue,
}: SidePanelNotesTabProps) {
  const [lessons, setLessons] = useState<CourseLessonItem[]>([]);
  const [notes, setNotes] = useState<NoteItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [scope, setScope] = useState<ScopeFilter>("lesson");

  const [showAddNote, setShowAddNote] = useState(false);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [noteContent, setNoteContent] = useState("");
  const [noteTimestamp, setNoteTimestamp] = useState<number | null>(null);
  const [editorKey, setEditorKey] = useState(0);
  const [saving, setSaving] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [previewSrc, setPreviewSrc] = useState<string | null>(null);

  const smartResumeTimerRef = useRef<number | null>(null);
  const smartPauseHeldRef = useRef(false);
  const processedScreenshotTokenRef = useRef<number>(0);
  const processedCueTokenRef = useRef<number>(0);
  const noteContentRef = useRef(noteContent);
  noteContentRef.current = noteContent;

  const currentPageUrl = videoState?.pageUrl || tabMeta.url;
  const currentPageTitle = videoState?.title || tabMeta.title || course.title;
  const currentTime = Math.max(0, Math.floor(videoState?.currentTime ?? 0));
  const normalizedCurrentUrl = useMemo(() => normalizeCourseUrl(currentPageUrl), [currentPageUrl]);

  const lessonById = useMemo(() => new Map(lessons.map((l) => [l.lessonId, l])), [lessons]);

  const currentLesson = useMemo(() => {
    if (!normalizedCurrentUrl) return null;
    return (
      lessons.find(
        (lesson) => Boolean(lesson.url) && normalizeCourseUrl(lesson.url!) === normalizedCurrentUrl,
      ) ?? null
    );
  }, [lessons, normalizedCurrentUrl]);

  const cancelSmartTimers = useCallback(
    (resumeIfPaused = false) => {
      if (smartResumeTimerRef.current !== null) {
        window.clearTimeout(smartResumeTimerRef.current);
        smartResumeTimerRef.current = null;
      }
      if (resumeIfPaused && smartPauseHeldRef.current && tabId) {
        smartPauseHeldRef.current = false;
        void setTabVideoPlayback(tabId, "resume");
      } else {
        smartPauseHeldRef.current = false;
      }
    },
    [tabId],
  );

  useEffect(() => {
    return () => {
      if (smartResumeTimerRef.current !== null) {
        window.clearTimeout(smartResumeTimerRef.current);
        smartResumeTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setShowAddNote(false);
    setEditingNoteId(null);
    setNoteContent("");
    setNoteTimestamp(null);
    cancelSmartTimers(false);

    const load = async () => {
      try {
        const curriculum = await fetchCourseCurriculum(course.id, true);
        if (!active) return;
        setLessons(curriculum.lessons);
        const loadedNotes = await fetchCourseNotes(course.id, curriculum.lessons);
        if (!active) return;
        setNotes(loadedNotes);
      } catch (err) {
        if (active) {
          toast.error(err instanceof Error ? err.message : "Failed to load notes");
        }
      } finally {
        if (active) setLoading(false);
      }
    };

    void load();
    const unsub = subscribeCourseNotesChanged(course.id, (nextNotes) => {
      if (active) setNotes(nextNotes);
    });

    return () => {
      active = false;
      unsub();
    };
  }, [cancelSmartTimers, course.id]);

  const ensureExternalLessonId = useCallback(
    async (pageUrl: string, title: string): Promise<string | null> => {
      const targetUrl = pageUrl.trim();
      if (!targetUrl) {
        return currentLesson?.lessonId ?? lessons[0]?.lessonId ?? null;
      }
      const targetNorm = normalizeCourseUrl(targetUrl);
      const existing = lessons.find(
        (lesson) => Boolean(lesson.url) && normalizeCourseUrl(lesson.url!) === targetNorm,
      );
      if (existing) return existing.lessonId;

      const res = await apiRequest<{
        video?: { id?: string; courseId?: string; moduleId?: string; title?: string; url?: string };
      }>(`/api/courses/${encodeURIComponent(course.id)}/external-lesson`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: targetUrl,
          title: title || course.title,
        }),
      });
      if (!res.ok || !res.data?.video?.id) {
        throw new Error(res.error || "Failed to link lesson");
      }
      const curriculum = await fetchCourseCurriculum(course.id, true);
      setLessons(curriculum.lessons);
      return res.data.video.id;
    },
    [course.id, course.title, currentLesson?.lessonId, lessons],
  );

  const handleWritingActivity = useCallback(() => {
    if (!settings.smartPauseEnabled || !tabId) return;
    if (!smartPauseHeldRef.current) {
      smartPauseHeldRef.current = true;
      void setTabVideoPlayback(tabId, "pause");
    }
    if (smartResumeTimerRef.current !== null) {
      window.clearTimeout(smartResumeTimerRef.current);
    }
    const delayMs = Math.max(500, Math.round(settings.smartPauseDelay * 1000));
    smartResumeTimerRef.current = window.setTimeout(() => {
      smartResumeTimerRef.current = null;
      if (smartPauseHeldRef.current) {
        smartPauseHeldRef.current = false;
        void setTabVideoPlayback(tabId, "resume");
      }
    }, delayMs);
  }, [settings.smartPauseDelay, settings.smartPauseEnabled, tabId]);

  const handleSurfaceScreenshot = useCallback(async (): Promise<string> => {
    if (!tabId) {
      throw new Error("No active video tab");
    }
    const shot = await captureTabScreenshotForNote(tabId);
    if (!shot) {
      throw new Error("No video frame available");
    }
    return saveMediaDataUrl(course.id, shot.dataUrl);
  }, [course.id, tabId]);

  const openComposerWithAddition = useCallback(
    (snippetHtml: string, stampedTime: number) => {
      if (editingNoteId) {
        setNoteContent((prev) => `${prev}${snippetHtml}`);
        setEditorKey((k) => k + 1);
        return;
      }
      if (showAddNote) {
        setNoteContent((prev) => `${prev}${snippetHtml}`);
        setEditorKey((k) => k + 1);
        return;
      }
      setNoteTimestamp(Math.max(0, Math.floor(stampedTime)));
      setNoteContent(snippetHtml);
      setEditingNoteId(null);
      setShowAddNote(true);
      setEditorKey((k) => k + 1);
    },
    [editingNoteId, showAddNote],
  );

  // Handle incoming camera screenshot sent from the player bar (`screenshotAction === 'note'`)
  useEffect(() => {
    if (!pendingScreenshot || pendingScreenshot.token === processedScreenshotTokenRef.current) {
      return;
    }
    processedScreenshotTokenRef.current = pendingScreenshot.token;
    let active = true;

    void (async () => {
      try {
        const vaultUri = await saveMediaDataUrl(course.id, pendingScreenshot.dataUrl);
        if (!active) return;
        openComposerWithAddition(buildImageBlockHtml(vaultUri), pendingScreenshot.currentTime);
      } catch {
        if (active) toast.error("Failed to save frame to note");
      } finally {
        onClearPendingScreenshot();
      }
    })();

    return () => {
      active = false;
    };
  }, [course.id, onClearPendingScreenshot, openComposerWithAddition, pendingScreenshot]);

  // Handle incoming transcript cue ("Add to note")
  useEffect(() => {
    if (!pendingCue || pendingCue.token === processedCueTokenRef.current) {
      return;
    }
    processedCueTokenRef.current = pendingCue.token;
    const escaped = escapeHtmlText(pendingCue.text);
    const quoteHtml = `<blockquote><p>${escaped}</p></blockquote><p></p>`;
    openComposerWithAddition(quoteHtml, pendingCue.start);
    onClearPendingCue();
  }, [onClearPendingCue, openComposerWithAddition, pendingCue]);

  const handleOpenAddComposer = () => {
    if (showAddNote && !editingNoteId) return;
    cancelSmartTimers(false);
    setEditingNoteId(null);
    setNoteTimestamp(currentTime);
    setNoteContent("");
    setShowAddNote(true);
    setEditorKey((k) => k + 1);
  };

  const handleToolbarCaptureFrame = async () => {
    if (!tabId || capturing) return;
    setCapturing(true);
    try {
      const shot = await captureTabScreenshotForNote(tabId);
      if (!shot) {
        toast.error("No video frame available");
        return;
      }
      const vaultUri = await saveMediaDataUrl(course.id, shot.dataUrl);
      openComposerWithAddition(buildImageBlockHtml(vaultUri), shot.currentTime);
    } catch {
      toast.error("Failed to capture frame");
    } finally {
      setCapturing(false);
    }
  };

  const handleCancelEditor = () => {
    cancelSmartTimers(true);
    setShowAddNote(false);
    setEditingNoteId(null);
    setNoteContent("");
    setNoteTimestamp(null);
  };

  const handleSaveNewNote = async () => {
    const html = noteContentRef.current;
    if (!hasMeaningfulHtmlContent(html) || saving) return;
    setSaving(true);
    try {
      const videoId = await ensureExternalLessonId(currentPageUrl, currentPageTitle);
      if (!videoId) {
        toast.error("Open a course page or video first");
        return;
      }
      const now = Date.now();
      const targetLessonIdx = lessons.findIndex((l) => l.lessonId === videoId);
      const newNote: NoteItem = {
        id: generateId("note_"),
        courseId: course.id,
        videoId,
        lessonIdx: targetLessonIdx >= 0 ? targetLessonIdx : 0,
        timestamp: noteTimestamp ?? currentTime,
        content: html,
        images: extractImagesFromHtml(html),
        createdAt: now,
        updatedAt: now,
      };
      await createNoteOnServer(course.id, newNote);
      cancelSmartTimers(true);
      setShowAddNote(false);
      setNoteContent("");
      setNoteTimestamp(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save note");
    } finally {
      setSaving(false);
    }
  };

  const handleSaveEditedNote = () => {
    if (!editingNoteId) return;
    const html = noteContentRef.current;
    if (!hasMeaningfulHtmlContent(html)) {
      toast.error("Note cannot be empty");
      return;
    }
    updateCourseNoteContent(course.id, editingNoteId, html, { source: "player" });
    cancelSmartTimers(true);
    setEditingNoteId(null);
    setNoteContent("");
  };

  const handleNoteTimestampClick = async (note: NoteItem) => {
    const noteLesson = note.videoId ? lessonById.get(note.videoId) : undefined;
    const noteUrl = noteLesson?.url ? normalizeCourseUrl(noteLesson.url) : "";
    const samePage = !noteUrl || (normalizedCurrentUrl !== "" && noteUrl === normalizedCurrentUrl);

    if (samePage && tabId) {
      await seekTabVideo(tabId, note.timestamp, true);
      return;
    }
    if (noteLesson?.url) {
      if (tabId) {
        navigateTabUrl(tabId, noteLesson.url);
      } else {
        openBrowserTab(noteLesson.url);
      }
    }
  };

  const filteredNotes = useMemo(() => {
    const base =
      scope === "lesson"
        ? currentLesson
          ? notes.filter((n) => n.videoId === currentLesson.lessonId)
          : []
        : notes;
    return [...base].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  }, [currentLesson, notes, scope]);

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 border-b border-border/50 px-3 py-2.5">
        <Button
          type="button"
          size="sm"
          onClick={handleOpenAddComposer}
          className="h-8 min-w-0 flex-1 justify-center gap-1.5 rounded-lg text-xs font-semibold"
        >
          <Plus className="size-3.5 shrink-0" />
          <span className="truncate font-mono tabular-nums">
            Add note · {formatTimestamp(currentTime)}
          </span>
        </Button>

        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={!tabId || capturing || !videoState?.hasVideo}
          onClick={() => void handleToolbarCaptureFrame()}
          title="Capture frame"
          aria-label="Capture frame"
          className="size-8 shrink-0 rounded-lg p-0"
        >
          <Camera className="size-3.5" />
        </Button>

        <div
          role="group"
          aria-label="Notes scope"
          className="flex shrink-0 items-center rounded-lg bg-secondary/75 p-0.5 text-[11px] font-medium"
        >
          <button
            type="button"
            onClick={() => setScope("lesson")}
            className={cn(
              "rounded-md px-2 py-1 transition-colors",
              scope === "lesson"
                ? "bg-card text-foreground shadow-card dark:bg-accent"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            Lesson
          </button>
          <button
            type="button"
            onClick={() => setScope("all")}
            className={cn(
              "rounded-md px-2 py-1 transition-colors",
              scope === "all"
                ? "bg-card text-foreground shadow-card dark:bg-accent"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            All
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-3 py-3 custom-scrollbar-sm">
        {showAddNote && !editingNoteId && (
          <div className="overflow-hidden rounded-xl border border-border bg-card shadow-card">
            <div className="flex items-center justify-between bg-secondary/35 px-3 py-2">
              <span className="inline-flex items-center gap-1 rounded-full bg-primary-soft px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-primary">
                <Clock className="size-3" /> {formatTimestamp(noteTimestamp ?? currentTime)}
              </span>
              <button
                type="button"
                aria-label="Cancel"
                onClick={handleCancelEditor}
                className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            </div>

            <RichNoteSurface
              key={`add-${course.id}-${editorKey}`}
              courseId={course.id}
              content={noteContent}
              onChange={setNoteContent}
              onSubmit={() => void handleSaveNewNote()}
              onCancel={handleCancelEditor}
              onCaptureScreenshot={
                tabId && videoState?.hasVideo ? handleSurfaceScreenshot : undefined
              }
              onOpenImage={setPreviewSrc}
              onWritingActivity={handleWritingActivity}
              onSuspendSmartTimers={() => cancelSmartTimers(false)}
              compactToolbar
              toolbarPlacement="docked"
              wrapperPaddingClassName="px-3 py-2"
              minHeightClassName="min-h-[84px]"
              maxHeightClassName="max-h-[260px]"
              placeholder="Write a note…"
              autoFocus
            />

            <div className="flex items-center justify-end gap-1.5 border-t border-border/60 bg-secondary/25 px-3 py-2">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={handleCancelEditor}
                className="h-7 px-2.5 text-xs"
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={saving || !hasMeaningfulHtmlContent(noteContent)}
                onClick={() => void handleSaveNewNote()}
                className="h-7 px-3 text-xs"
              >
                {saving ? "Saving…" : "Save"}
              </Button>
            </div>
          </div>
        )}

        {loading && notes.length === 0 && !showAddNote ? (
          <NotesListSkeleton count={3} />
        ) : filteredNotes.length === 0 && !showAddNote ? (
          <div className="flex flex-col items-center justify-center gap-2 py-12 text-center">
            <p className="text-xs text-muted-foreground">
              {scope === "lesson" ? "No notes for this lesson." : "No notes yet."}
            </p>
            {scope === "lesson" && notes.length > 0 && (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => setScope("all")}
                className="h-7 text-xs"
              >
                Show all ({notes.length})
              </Button>
            )}
          </div>
        ) : (
          filteredNotes.map((note) => {
            const isEditing = editingNoteId === note.id;
            const noteLesson = note.videoId ? lessonById.get(note.videoId) : undefined;
            const isOtherLesson =
              Boolean(noteLesson?.url) &&
              normalizedCurrentUrl !== "" &&
              normalizeCourseUrl(noteLesson!.url!) !== normalizedCurrentUrl;

            return (
              <div
                key={note.id}
                className="group overflow-hidden rounded-xl border border-border bg-card shadow-card"
              >
                {isEditing ? (
                  <>
                    <div className="flex items-center justify-between bg-secondary/35 px-3 py-2">
                      <span className="inline-flex items-center gap-1 rounded-full bg-primary-soft px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-primary">
                        <Clock className="size-3" /> {formatTimestamp(note.timestamp)}
                      </span>
                      <button
                        type="button"
                        aria-label="Cancel"
                        onClick={handleCancelEditor}
                        className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                      >
                        <X className="size-3.5" />
                      </button>
                    </div>

                    <RichNoteSurface
                      key={`edit-${note.id}-${editorKey}`}
                      courseId={course.id}
                      content={noteContent}
                      onChange={setNoteContent}
                      onSubmit={handleSaveEditedNote}
                      onCancel={handleCancelEditor}
                      onCaptureScreenshot={
                        tabId && videoState?.hasVideo ? handleSurfaceScreenshot : undefined
                      }
                      onOpenImage={setPreviewSrc}
                      onWritingActivity={handleWritingActivity}
                      onSuspendSmartTimers={() => cancelSmartTimers(false)}
                      compactToolbar
                      toolbarPlacement="docked"
                      wrapperPaddingClassName="px-3 py-2"
                      minHeightClassName="min-h-[84px]"
                      maxHeightClassName="max-h-[260px]"
                      autoFocus
                    />

                    <div className="flex items-center justify-end gap-1.5 border-t border-border/60 bg-secondary/25 px-3 py-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={handleCancelEditor}
                        className="h-7 px-2.5 text-xs"
                      >
                        Cancel
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        onClick={handleSaveEditedNote}
                        className="h-7 gap-1 px-2.5 text-xs"
                      >
                        <Check className="size-3.5" /> Save
                      </Button>
                    </div>
                  </>
                ) : (
                  <div className="p-3">
                    <div className="mb-1.5 flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleNoteTimestampClick(note)}
                          title={isOtherLesson ? "Open lesson" : "Seek to timestamp"}
                          className="inline-flex shrink-0 items-center gap-1 rounded-md bg-secondary px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-foreground transition-colors hover:bg-accent"
                        >
                          <Clock className="size-3 text-muted-foreground" />
                          {formatTimestamp(note.timestamp)}
                          {isOtherLesson && (
                            <ExternalLink className="ml-0.5 size-2.5 text-muted-foreground" />
                          )}
                        </button>

                        {scope === "all" && noteLesson?.title && (
                          <span className="truncate text-[11px] text-muted-foreground">
                            {noteLesson.title}
                          </span>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                        <button
                          type="button"
                          title="Edit note"
                          aria-label="Edit note"
                          onClick={() => {
                            setShowAddNote(false);
                            setEditingNoteId(note.id);
                            setNoteContent(note.content);
                            setEditorKey((k) => k + 1);
                          }}
                          className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                        >
                          <Pencil className="size-3.5" />
                        </button>
                        <button
                          type="button"
                          title="Delete note"
                          aria-label="Delete note"
                          onClick={() =>
                            deleteCourseNoteById(course.id, note.id, { source: "player" })
                          }
                          className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/15 hover:text-destructive"
                        >
                          <Trash2 className="size-3.5" />
                        </button>
                      </div>
                    </div>

                    <RichNoteHtmlContent
                      html={note.content}
                      onDoubleClick={() => {
                        setShowAddNote(false);
                        setEditingNoteId(note.id);
                        setNoteContent(note.content);
                        setEditorKey((k) => k + 1);
                      }}
                      onImageClick={(src) => setPreviewSrc(src)}
                      onHtmlChange={(nextHtml) =>
                        updateCourseNoteContent(course.id, note.id, nextHtml, { source: "player" })
                      }
                    />
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {previewSrc && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setPreviewSrc(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4"
        >
          <button
            type="button"
            aria-label="Close preview"
            onClick={() => setPreviewSrc(null)}
            className="absolute top-3 right-3 rounded-lg bg-card p-1.5 text-foreground shadow-card"
          >
            <X className="size-4" />
          </button>
          <img
            src={previewSrc}
            alt="Note preview"
            onClick={(e) => e.stopPropagation()}
            className="max-h-full max-w-full rounded-lg object-contain"
          />
        </div>
      )}
    </div>
  );
}
