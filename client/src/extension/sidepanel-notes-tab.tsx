import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  Pencil,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";

import { noteHtmlToMarkdown } from "@/components/notes/note-markdown";
import { RichNoteHtmlContent, RichNoteSurface } from "@/components/notes/rich-note-surface";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { NotesListSkeleton } from "@/components/ui/skeleton";
import {
  captureTabScreenshotForNote,
  openBrowserTab,
  setTabVideoPlayback,
  type ActiveTabMetadata,
  type ExtensionSettingsState,
  type VideoPlayerState,
} from "@/extension/bridge";
import { apiRequest } from "@/lib/api";
import { copyTextToClipboard } from "@/lib/clipboard";
import { fetchCourseCurriculum, type CourseLessonItem } from "@/lib/course-lessons";
import {
  createNoteOnServer,
  deleteCourseNoteById,
  extractImagesFromHtml,
  fetchCourseNotes,
  hasMeaningfulHtmlContent,
  stripHtmlToText,
  subscribeCourseNotesChanged,
  updateCourseNoteContent,
  type NoteItem,
} from "@/lib/course-notes";
import { generateId, type Course } from "@/lib/courses";
import { saveMediaDataUrl } from "@/lib/media-store";
import { cn } from "@/lib/utils";

const LazyImageLightboxModal = lazy(() =>
  import("@/components/notes/image-lightbox-modal").then((m) => ({
    default: m.ImageLightboxModal,
  })),
);

export interface PendingScreenshotPayload {
  dataUrl: string;
  currentTime: number;
  pageUrl: string;
  title: string;
  token: number;
}

interface ExtNoteDraft {
  mode: "add" | "edit";
  editingNoteId: string | null;
  content: string;
  selectedSectionId: string | null;
}

const EXT_NOTE_DRAFTS_KEY = "tutin_ext_note_drafts_v1";

function readExtNoteDraft(courseId: string): ExtNoteDraft | null {
  if (!courseId || typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(EXT_NOTE_DRAFTS_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, unknown>;
    const entry = map?.[courseId];
    if (!entry || typeof entry !== "object") return null;
    const obj = entry as Record<string, unknown>;
    if (obj["mode"] !== "add" && obj["mode"] !== "edit") return null;
    return {
      mode: obj["mode"],
      editingNoteId: typeof obj["editingNoteId"] === "string" ? obj["editingNoteId"] : null,
      content: typeof obj["content"] === "string" ? obj["content"] : "",
      selectedSectionId:
        typeof obj["selectedSectionId"] === "string" ? obj["selectedSectionId"] : null,
    };
  } catch {
    return null;
  }
}

function writeExtNoteDraft(courseId: string, draft: ExtNoteDraft | null): void {
  if (!courseId || typeof window === "undefined") return;
  try {
    const raw = window.localStorage.getItem(EXT_NOTE_DRAFTS_KEY);
    const map = raw ? (JSON.parse(raw) as Record<string, ExtNoteDraft>) : {};
    if (!draft) {
      if (!(courseId in map)) return;
      delete map[courseId];
    } else {
      map[courseId] = draft;
    }
    window.localStorage.setItem(EXT_NOTE_DRAFTS_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota/serialization errors
  }
}

interface SidePanelNotesTabProps {
  course: Course;
  tabId: number | null;
  tabMeta: ActiveTabMetadata;
  videoState: VideoPlayerState | null;
  settings: ExtensionSettingsState;
  pendingScreenshot: PendingScreenshotPayload | null;
  onClearPendingScreenshot: () => void;
  onUpdateSettings: (patch: Partial<ExtensionSettingsState>) => Promise<void>;
}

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

function getAutoDefaultSection(mode: "day" | "general"): {
  sectionKey: string;
  title: string;
} {
  if (mode === "general") {
    return { sectionKey: "general", title: "General" };
  }
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  const title = now.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return { sectionKey: `day:${y}-${m}-${d}`, title };
}

function normalizeHttpUrl(rawUrl: string | undefined | null): string {
  const trimmed = (rawUrl || "").trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : "";
}

export function SidePanelNotesTab({
  course,
  tabId,
  tabMeta,
  videoState,
  settings,
  pendingScreenshot,
  onClearPendingScreenshot,
  onUpdateSettings,
}: SidePanelNotesTabProps) {
  const [lessons, setLessons] = useState<CourseLessonItem[]>([]);
  const [notes, setNotes] = useState<NoteItem[]>([]);
  const [loading, setLoading] = useState(true);

  const [selectedSectionId, setSelectedSectionId] = useState<string | null>(null);
  const [sectionMenuOpen, setSectionMenuOpen] = useState(false);
  const [newSectionTitle, setNewSectionTitle] = useState("");
  const [creatingSection, setCreatingSection] = useState(false);

  const [showAddNote, setShowAddNote] = useState(false);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [noteContent, setNoteContent] = useState("");
  const [editorKey, setEditorKey] = useState(0);
  const [saving, setSaving] = useState(false);
  const [previewSrc, setPreviewSrc] = useState<string | null>(null);

  const smartResumeTimerRef = useRef<number | null>(null);
  const smartPauseHeldRef = useRef(false);
  const processedScreenshotTokenRef = useRef<number>(0);
  const draftHydratedCourseRef = useRef<string | null>(null);
  const noteContentRef = useRef(noteContent);
  noteContentRef.current = noteContent;

  const currentPageUrl = videoState?.pageUrl || tabMeta.url;

  const lessonById = useMemo(() => new Map(lessons.map((l) => [l.lessonId, l])), [lessons]);

  const autoDefault = useMemo(
    () => getAutoDefaultSection(settings.externalNoteGroupMode),
    [settings.externalNoteGroupMode],
  );

  const autoDefaultLesson = useMemo(() => {
    const lowerTitle = autoDefault.title.toLowerCase();
    return (
      lessons.find(
        (l) =>
          (l.fileName && l.fileName === autoDefault.sectionKey) ||
          l.title.trim().toLowerCase() === lowerTitle,
      ) ?? null
    );
  }, [autoDefault.sectionKey, autoDefault.title, lessons]);

  const activeSection = useMemo(() => {
    if (selectedSectionId) {
      const explicit = lessonById.get(selectedSectionId);
      if (explicit) return explicit;
    }
    return autoDefaultLesson;
  }, [autoDefaultLesson, lessonById, selectedSectionId]);

  const activeSectionLabel = activeSection?.title || autoDefault.title;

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
  const cancelSmartTimersRef = useRef(cancelSmartTimers);
  cancelSmartTimersRef.current = cancelSmartTimers;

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
    setSectionMenuOpen(false);
    setNewSectionTitle("");
    cancelSmartTimersRef.current(false);

    const savedDraft = readExtNoteDraft(course.id);
    if (savedDraft) {
      setSelectedSectionId(savedDraft.selectedSectionId);
      setShowAddNote(savedDraft.mode === "add");
      setEditingNoteId(savedDraft.mode === "edit" ? savedDraft.editingNoteId : null);
      setNoteContent(savedDraft.content);
      setEditorKey((k) => k + 1);
    } else {
      setSelectedSectionId(null);
      setShowAddNote(false);
      setEditingNoteId(null);
      setNoteContent("");
    }
    draftHydratedCourseRef.current = course.id;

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
  }, [course.id]);

  useEffect(() => {
    if (draftHydratedCourseRef.current !== course.id) return;
    if (showAddNote && !editingNoteId) {
      writeExtNoteDraft(course.id, {
        mode: "add",
        editingNoteId: null,
        content: noteContent,
        selectedSectionId,
      });
    } else if (editingNoteId) {
      writeExtNoteDraft(course.id, {
        mode: "edit",
        editingNoteId,
        content: noteContent,
        selectedSectionId,
      });
    } else {
      writeExtNoteDraft(course.id, null);
    }
  }, [course.id, editingNoteId, noteContent, selectedSectionId, showAddNote]);

  const ensureSectionId = useCallback(
    async (opts: { sectionKey?: string; title: string; url?: string }): Promise<string> => {
      const res = await apiRequest<{
        video?: { id?: string };
      }>(`/api/courses/${encodeURIComponent(course.id)}/external-lesson`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(opts.sectionKey ? { sectionKey: opts.sectionKey } : {}),
          title: opts.title,
          ...(opts.url ? { url: opts.url } : {}),
        }),
      });
      if (!res.ok || !res.data?.video?.id) {
        throw new Error(res.error || "Failed to create section");
      }
      const curriculum = await fetchCourseCurriculum(course.id, true);
      setLessons(curriculum.lessons);
      return res.data.video.id;
    },
    [course.id],
  );

  const handleCreateSection = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newSectionTitle.trim();
    if (!clean || creatingSection) return;
    setCreatingSection(true);
    try {
      const id = await ensureSectionId({
        title: clean,
        url: currentPageUrl,
      });
      setSelectedSectionId(id);
      setNewSectionTitle("");
      setSectionMenuOpen(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to add section");
    } finally {
      setCreatingSection(false);
    }
  };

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

  // Return raw dataUrl because RichNoteSurface.handleImageInsert handles compression & vault upload.
  const handleSurfaceScreenshot = useCallback(async (): Promise<string> => {
    if (!tabId) {
      toast.error("No active video tab");
      return "";
    }
    const shot = await captureTabScreenshotForNote(tabId);
    if (!shot) {
      toast.error("No video frame available");
      return "";
    }
    return shot.dataUrl;
  }, [tabId]);

  const openComposerWithAddition = useCallback(
    (snippetHtml: string) => {
      if (editingNoteId || showAddNote) {
        setNoteContent((prev) => `${prev}${snippetHtml}`);
        setEditorKey((k) => k + 1);
        return;
      }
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
        const vaultUri = await saveMediaDataUrl(pendingScreenshot.dataUrl, course.id);
        if (!active) return;
        openComposerWithAddition(buildImageBlockHtml(vaultUri));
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

  const handleOpenAddComposer = () => {
    if (showAddNote && !editingNoteId) return;
    cancelSmartTimers(false);
    setEditingNoteId(null);
    setNoteContent("");
    setShowAddNote(true);
    setEditorKey((k) => k + 1);
  };

  const handleCancelEditor = () => {
    cancelSmartTimers(true);
    setShowAddNote(false);
    setEditingNoteId(null);
    setNoteContent("");
    writeExtNoteDraft(course.id, null);
  };

  const handleSaveNewNote = async () => {
    const html = noteContentRef.current;
    if (!hasMeaningfulHtmlContent(html) || saving) return;
    setSaving(true);
    try {
      let videoId =
        selectedSectionId && lessonById.has(selectedSectionId) ? selectedSectionId : null;
      if (!videoId) {
        videoId =
          autoDefaultLesson?.lessonId ??
          (await ensureSectionId({
            sectionKey: autoDefault.sectionKey,
            title: autoDefault.title,
            url: currentPageUrl,
          }));
      }

      const now = Date.now();
      const targetLessonIdx = lessons.findIndex((l) => l.lessonId === videoId);
      const sourceUrl = normalizeHttpUrl(currentPageUrl);
      const newNote: NoteItem = {
        id: generateId("note_"),
        courseId: course.id,
        videoId,
        lessonIdx: targetLessonIdx >= 0 ? targetLessonIdx : 0,
        timestamp: 0,
        content: html,
        images: extractImagesFromHtml(html),
        ...(sourceUrl ? { sourceUrl } : {}),
        createdAt: now,
        updatedAt: now,
      };
      await createNoteOnServer(course.id, newNote);
      cancelSmartTimers(true);
      setShowAddNote(false);
      setNoteContent("");
      writeExtNoteDraft(course.id, null);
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
    writeExtNoteDraft(course.id, null);
  };

  const handleCopyNote = async (html: string) => {
    const markdown = noteHtmlToMarkdown(html) || stripHtmlToText(html);
    if (!markdown) return;
    try {
      await copyTextToClipboard(markdown);
      toast("Note copied");
    } catch {
      toast.error("Failed to copy note");
    }
  };

  const sortOrder = settings.notesSortOrder;

  const sortedNotes = useMemo(() => {
    return [...notes].sort((a, b) =>
      sortOrder === "asc"
        ? (a.createdAt ?? 0) - (b.createdAt ?? 0)
        : (b.createdAt ?? 0) - (a.createdAt ?? 0),
    );
  }, [notes, sortOrder]);

  const otherSections = useMemo(() => {
    return lessons.filter((l) => l.lessonId !== autoDefaultLesson?.lessonId);
  }, [autoDefaultLesson?.lessonId, lessons]);

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-1.5 border-b border-border/50 px-3 py-2.5">
        <Button
          type="button"
          size="sm"
          onClick={handleOpenAddComposer}
          className="h-8 min-w-0 flex-1 justify-center gap-1.5 rounded-lg text-xs font-semibold"
        >
          <Plus className="size-3.5 shrink-0" />
          <span>Add note</span>
        </Button>

        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={() =>
            void onUpdateSettings({ notesSortOrder: sortOrder === "asc" ? "desc" : "asc" })
          }
          aria-label={sortOrder === "asc" ? "Oldest first" : "Latest first"}
          title={sortOrder === "asc" ? "Oldest first" : "Latest first"}
          className="size-8 shrink-0 rounded-md text-muted-foreground hover:text-foreground"
        >
          {sortOrder === "asc" ? (
            <ArrowDownWideNarrow className="size-4" />
          ) : (
            <ArrowUpNarrowWide className="size-4" />
          )}
        </Button>

        <Popover open={sectionMenuOpen} onOpenChange={setSectionMenuOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              title="Note section"
              className="flex h-8 max-w-[132px] shrink-0 items-center gap-1 rounded-lg bg-secondary/75 px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-secondary"
            >
              <span className="truncate">{activeSectionLabel}</span>
              <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
            </button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-60 rounded-xl p-2">
            <form
              onSubmit={(e) => void handleCreateSection(e)}
              className="mb-2 flex items-center gap-1.5 border-b border-border/60 pb-2"
            >
              <input
                type="text"
                value={newSectionTitle}
                onChange={(e) => setNewSectionTitle(e.target.value)}
                placeholder="New section..."
                className="h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none"
              />
              <Button
                type="submit"
                size="sm"
                variant="secondary"
                disabled={!newSectionTitle.trim() || creatingSection}
                className="h-7 shrink-0 px-2 text-xs"
              >
                Add
              </Button>
            </form>

            <div className="max-h-48 space-y-0.5 overflow-y-auto custom-scrollbar-sm">
              <button
                type="button"
                onClick={() => {
                  setSelectedSectionId(null);
                  setSectionMenuOpen(false);
                }}
                className={cn(
                  "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors",
                  selectedSectionId === null || selectedSectionId === autoDefaultLesson?.lessonId
                    ? "bg-primary-soft font-semibold text-foreground"
                    : "hover:bg-secondary",
                )}
              >
                <Check
                  className={cn(
                    "size-3.5 shrink-0 text-primary",
                    selectedSectionId !== null &&
                      selectedSectionId !== autoDefaultLesson?.lessonId &&
                      "opacity-0",
                  )}
                />
                <span className="min-w-0 flex-1 truncate">{autoDefault.title}</span>
                <span className="text-[10px] text-muted-foreground">Auto</span>
              </button>

              {otherSections.map((section) => {
                const isSelected = selectedSectionId === section.lessonId;
                return (
                  <button
                    key={section.lessonId}
                    type="button"
                    onClick={() => {
                      setSelectedSectionId(section.lessonId);
                      setSectionMenuOpen(false);
                    }}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors",
                      isSelected
                        ? "bg-primary-soft font-semibold text-foreground"
                        : "hover:bg-secondary",
                    )}
                  >
                    <Check
                      className={cn("size-3.5 shrink-0 text-primary", !isSelected && "opacity-0")}
                    />
                    <span className="min-w-0 flex-1 truncate">{section.title}</span>
                  </button>
                );
              })}
            </div>
          </PopoverContent>
        </Popover>
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 pt-1.5 pb-4 custom-scrollbar-sm">
        {showAddNote && !editingNoteId && (
          <div className="overflow-hidden rounded-xl bg-background ring-1 ring-primary/35 shadow-card">
            <div className="flex items-center justify-between bg-secondary/35 px-4 pb-2 pt-3">
              <span className="truncate text-[11px] font-semibold text-muted-foreground">
                {activeSectionLabel}
              </span>
              <button
                type="button"
                aria-label="Cancel"
                title="Close (Esc)"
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
              wrapperPaddingClassName="px-4 pt-3.5 pb-5"
              editorClassName="min-h-0"
              minHeightClassName=""
              maxHeightClassName=""
              placeholder="Write a note…"
              autoFocus
            />

            <div className="flex items-center justify-end gap-1.5 border-t border-border/50 bg-secondary/25 px-4 py-2">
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
        ) : sortedNotes.length === 0 && !showAddNote ? (
          <div className="flex flex-col items-center justify-center gap-2 py-12 text-center">
            <p className="text-xs text-muted-foreground">No notes yet.</p>
          </div>
        ) : (
          sortedNotes.map((note) => {
            const isEditing = editingNoteId === note.id;
            const noteLesson = note.videoId ? lessonById.get(note.videoId) : undefined;
            const sectionLabel = noteLesson?.title || "General";
            const safeSourceUrl = normalizeHttpUrl(note.sourceUrl || noteLesson?.url);

            return (
              <div
                key={note.id}
                className={cn(
                  "group overflow-hidden rounded-lg bg-secondary/55 transition-colors hover:bg-secondary/75",
                  isEditing &&
                    "rounded-xl bg-background ring-1 ring-primary/35 shadow-card hover:bg-background",
                )}
              >
                {isEditing ? (
                  <>
                    <div className="flex items-center justify-between bg-secondary/35 px-4 pb-2 pt-3">
                      <span className="truncate text-[11px] font-semibold text-muted-foreground">
                        {sectionLabel}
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
                      wrapperPaddingClassName="px-4 pt-3.5 pb-5"
                      editorClassName="min-h-0"
                      minHeightClassName=""
                      maxHeightClassName=""
                      placeholder="Edit note…"
                      autoFocus
                    />

                    <div className="flex items-center justify-end gap-1.5 border-t border-border/50 bg-secondary/25 px-4 py-2">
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
                  <div className="space-y-2.5 px-4 pt-3.5 pb-4.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate text-[11px] font-medium text-muted-foreground">
                          {sectionLabel}
                        </span>
                        {safeSourceUrl && (
                          <button
                            type="button"
                            onClick={() => openBrowserTab(safeSourceUrl)}
                            title="Open source page"
                            aria-label="Open source page"
                            className="inline-flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-card hover:text-foreground"
                          >
                            <ExternalLink className="size-3" />
                          </button>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100">
                        <button
                          type="button"
                          title="Copy note"
                          aria-label="Copy note"
                          onClick={() => void handleCopyNote(note.content)}
                          className="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-card hover:text-foreground"
                        >
                          <Copy className="size-3.5" />
                        </button>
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
                          className="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-card hover:text-foreground"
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
                          className="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/15 hover:text-destructive"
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
        <Suspense fallback={null}>
          <LazyImageLightboxModal
            src={previewSrc}
            alt="Note screenshot preview"
            downloadName="screenshot.png"
            onClose={() => setPreviewSrc(null)}
          />
        </Suspense>
      )}
    </div>
  );
}
