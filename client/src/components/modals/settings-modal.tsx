import { useCallback, useEffect, useRef, useState } from "react";
import {
  Bug,
  CheckCircle2,
  Database,
  Download,
  Eye,
  EyeOff,
  FolderOpen,
  Info,
  KeyRound,
  Keyboard,
  Lightbulb,
  MessageSquare,
  Mic,
  NotebookPen,
  RotateCcw,
  Send,
  Sliders,
  Upload,
} from "lucide-react";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { apiRequest } from "@/lib/api";
import {
  COURSES_CHANGED_EVENT,
  COURSE_UPDATED_EVENT,
  fetchCourses,
  fetchOnlineStorageInfo,
  openFolderInExplorer,
  relocateOnlineCourseVaults,
  useCoursesList,
  type OnlineStorageInfo,
} from "@/lib/courses";
import { pickFolder } from "@/lib/file-system";
import { hydrateInstructorAvatars } from "@/components/layout/instructor-avatar";
import {
  clearAllSessionUiState,
  clearCustomDictionaryLocal,
  DEFAULT_APP_SETTINGS,
  DEFAULT_OPENROUTER_MODEL,
  flushPendingServerSettingsSync,
  hydrateAppSettingsFromServer,
  readAppSettings,
  writeAppSettings,
  type AppSettings,
  type CanvasEdgeStyle,
  type ComputeDevice,
  type DubBackgroundMode,
  type DubVoiceEngine,
  type DubVoiceGender,
  type ExternalNoteGroupMode,
  type ThemeMode,
  type WhisperModelPreset,
} from "@/lib/app-settings";

export type { ThemeMode };
type FeedbackCategory = "Bug" | "Feature" | "General";

interface WorkspaceDataStats {
  coursesCount: number;
  notesCount: number | null;
}

interface DubHardwareInfo {
  service_running?: boolean;
  gpu_available?: boolean;
  gpu_name?: string | null;
  models?: {
    modelsDir?: string;
    totalMb?: number;
  };
}

const tabs = [
  { id: "general", label: "General", icon: Sliders },
  { id: "shortcuts", label: "Shortcuts", icon: Keyboard },
  { id: "ai", label: "AI & APIs", icon: KeyRound },
  { id: "voice", label: "Voice", icon: Mic },
  { id: "data", label: "Data", icon: Database },
  { id: "feedback", label: "Feedback", icon: MessageSquare },
  { id: "about", label: "About", icon: Info },
] as const;

type TabId = (typeof tabs)[number]["id"];

interface ShortcutGroup {
  title: string;
  items: { action: string; keys: string }[];
}

const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: "Player",
    items: [
      { action: "Play or pause", keys: "Space / K" },
      { action: "Temporary 2× speed", keys: "Hold Space / Video" },
      { action: "Seek back or forward 5s", keys: "Left / Right" },
      { action: "Seek back or forward 10s", keys: "J / L" },
      { action: "Step 1 frame (when paused)", keys: ", / ." },
      { action: "Volume up or down 5%", keys: "Up / Down" },
      { action: "Mute or unmute", keys: "M" },
      { action: "Toggle subtitles", keys: "C" },
      { action: "Toggle sidebar (Theater view)", keys: "T" },
      { action: "Picture-in-Picture", keys: "P / I" },
      { action: "Toggle fullscreen", keys: "F / Double-click" },
      { action: "Next or previous lesson", keys: "Shift+N / Shift+P" },
      { action: "Playback speed", keys: "< / >" },
      { action: "Jump to start, end, or 0%–90%", keys: "Home / End / 0–9" },
    ],
  },
  {
    title: "Course canvas",
    items: [
      { action: "Select or pan tool", keys: "V / H" },
      { action: "Temporary hand pan", keys: "Space + Drag" },
      { action: "Zoom in or out", keys: "Pinch / Alt+Scroll / Alt+Middle-Drag" },
      { action: "Fit entire board to view", keys: "0" },
      { action: "New note or text card", keys: "N / T" },
      { action: "Edit selected card", keys: "Click / Enter" },
      { action: "Exit card edit (auto-saved)", keys: "Esc / Click away" },
      { action: "Connect cards", keys: "A" },
      { action: "Pen, highlighter, or eraser", keys: "P / M / E" },
      { action: "Upload image or new artboard", keys: "I / G" },
      { action: "Copy / Paste selection", keys: "Ctrl+C / Ctrl+V" },
      { action: "Duplicate selection", keys: "Alt + Drag" },
      { action: "Undo / Redo", keys: "Ctrl+Z / Ctrl+Shift+Z" },
      { action: "Delete selected item", keys: "Del / Backspace" },
      { action: "Reset tool or cancel link", keys: "Esc" },
    ],
  },
  {
    title: "Notes editor",
    items: [
      { action: "Save note", keys: "Ctrl + Enter" },
      { action: "Bold / Italic", keys: "Ctrl + B / I" },
      { action: "Code / Strikethrough / Highlight", keys: "Ctrl + E / Shift + X / H" },
      { action: "Toggle task checkbox", keys: "Ctrl + L" },
      { action: "Indent / Outdent list item", keys: "Tab / Shift + Tab" },
      { action: "Undo / Redo", keys: "Ctrl + Z / Shift + Z" },
      { action: "Move selected image", keys: "Alt + Up / Down" },
      { action: "Remove selected image", keys: "Del / Backspace" },
      { action: "Cancel editing", keys: "Esc" },
    ],
  },
  {
    title: "Navigation",
    items: [
      { action: "Focus library search", keys: "Ctrl + K" },
      { action: "Close open modal or lightbox", keys: "Esc" },
    ],
  },
];

function SegmentedControl<T extends string | number>({
  value,
  options,
  onChange,
  disabled = false,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex shrink-0 items-center rounded-lg bg-secondary/75 p-1">
      {options.map((opt) => (
        <button
          key={String(opt.value)}
          type="button"
          disabled={disabled}
          onClick={() => onChange(opt.value)}
          className={cn(
            "rounded-md px-3 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed",
            value === opt.value
              ? "bg-card text-foreground shadow-card dark:bg-accent"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

export function SettingsModal({
  open,
  onOpenChange,
  theme,
  onThemeChange,
  onOpenWelcomeGuide,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  theme: ThemeMode;
  onThemeChange: (theme: ThemeMode) => void;
  onOpenWelcomeGuide?: () => void;
}) {
  const { courses, refresh: refreshCourses } = useCoursesList();
  const [activeTab, setActiveTab] = useState<TabId>("general");
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const [dataStats, setDataStats] = useState<WorkspaceDataStats>({
    coursesCount: courses.length,
    notesCount: null,
  });

  const [feedbackCategory, setFeedbackCategory] = useState<FeedbackCategory>("Bug");
  const [feedbackMessage, setFeedbackMessage] = useState("");
  const [feedbackEmail, setFeedbackEmail] = useState("");
  const [sendingFeedback, setSendingFeedback] = useState(false);
  const [feedbackSent, setFeedbackSent] = useState(false);

  const [confirmResetAll, setConfirmResetAll] = useState(false);
  const [dataBusy, setDataBusy] = useState(false);
  const [onlineStorage, setOnlineStorage] = useState<OnlineStorageInfo | null>(null);
  const [pendingRelocateRoot, setPendingRelocateRoot] = useState<string | null>(null);
  const [relocatingStorage, setRelocatingStorage] = useState(false);
  const [showApiKey, setShowApiKey] = useState(false);
  const [showGoogleApiKey, setShowGoogleApiKey] = useState(false);
  const [dubHardwareInfo, setDubHardwareInfo] = useState<DubHardwareInfo | null>(null);
  const importInputRef = useRef<HTMLInputElement>(null);

  const loadDubHardwareInfo = useCallback(async (signal?: AbortSignal) => {
    const res = await apiRequest<DubHardwareInfo>(
      "/api/dub/gpu-info",
      signal ? { signal } : undefined,
    );
    if (signal?.aborted || res.aborted) return;
    if (res.ok && res.data) {
      setDubHardwareInfo(res.data);
    }
  }, []);

  const loadDataStats = useCallback(
    async (signal?: AbortSignal) => {
      const res = await apiRequest<{ totalNotes?: number }>(
        "/api/notes/stats",
        signal ? { signal } : undefined,
      );
      if (signal?.aborted || res.aborted) return;
      setDataStats({
        coursesCount: courses.length,
        notesCount: res.ok && typeof res.data?.totalNotes === "number" ? res.data.totalNotes : null,
      });
    },
    [courses.length],
  );

  useEffect(() => {
    if (!open) return;
    setSettings(readAppSettings());
    void hydrateAppSettingsFromServer().then(setSettings);
  }, [open]);

  useEffect(() => {
    setDataStats((prev) => ({ ...prev, coursesCount: courses.length }));
  }, [courses.length]);

  const loadOnlineStorage = useCallback(async () => {
    const info = await fetchOnlineStorageInfo();
    if (info) setOnlineStorage(info);
  }, []);

  useEffect(() => {
    if (!open || activeTab !== "data") return;
    const controller = new AbortController();
    void loadDataStats(controller.signal);
    void loadOnlineStorage();
    return () => controller.abort();
  }, [open, activeTab, loadDataStats, loadOnlineStorage]);

  useEffect(() => {
    if (!open || (activeTab !== "voice" && activeTab !== "data")) return;
    const controller = new AbortController();
    void loadDubHardwareInfo(controller.signal);
    return () => controller.abort();
  }, [open, activeTab, loadDubHardwareInfo]);

  const updateSetting = <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => {
    const next = { ...settings, [key]: value };
    setSettings(next);
    writeAppSettings(next);

    if (key === "dubComputingDevice" || key === "dubUnloadIdleModel") {
      void apiRequest("/api/dub/set-device", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          device: next.dubComputingDevice,
          unloadIdleModel: next.dubUnloadIdleModel,
        }),
      });
    }

    if (key === "progressCalculationMode") {
      void apiRequest("/api/courses/recalculate-progress", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: value }),
      }).then((res) => {
        if (!res.ok) return;
        window.dispatchEvent(new CustomEvent(COURSE_UPDATED_EVENT));
        void refreshCourses();
      });
    }
  };

  const handleRelocateOnlineVaults = async (targetRoot: string) => {
    setRelocatingStorage(true);
    try {
      const result = await relocateOnlineCourseVaults(targetRoot);
      const total = result.movedCount + result.materializedCount;
      if (result.failed.length > 0) {
        toast.warning(`Synced ${total} course(s), ${result.failed.length} failed`);
      } else if (total > 0) {
        toast.success(`Synced ${total} online course folder(s)`);
      } else {
        toast.success("Online course folders up to date");
      }
      await loadOnlineStorage();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to move online course folders");
    } finally {
      setRelocatingStorage(false);
    }
  };

  const applyOnlineFolderChoice = async (nextRoot: string, moveExisting: boolean) => {
    setPendingRelocateRoot(null);
    updateSetting("onlineCoursesFolder", nextRoot);
    await flushPendingServerSettingsSync();
    if (moveExisting) {
      await handleRelocateOnlineVaults(nextRoot);
    } else {
      await loadOnlineStorage();
    }
  };

  const handleChooseOnlineFolder = async () => {
    try {
      const picked = await pickFolder();
      if (!picked?.path) return;
      const pickedNorm = picked.path.trim().toLowerCase();
      const currentEffective = (onlineStorage?.effectiveRoot ?? "").trim().toLowerCase();
      if (pickedNorm === currentEffective && settings.onlineCoursesFolder) return;
      if (
        onlineStorage &&
        onlineStorage.onlineCoursesCount > 0 &&
        pickedNorm !== currentEffective
      ) {
        setPendingRelocateRoot(picked.path);
        return;
      }
      updateSetting("onlineCoursesFolder", picked.path);
      await flushPendingServerSettingsSync();
      await loadOnlineStorage();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to select folder");
    }
  };

  const handleResetOnlineFolder = () => {
    if (!settings.onlineCoursesFolder) return;
    if (onlineStorage && onlineStorage.onlineCoursesCount > 0) {
      setPendingRelocateRoot("");
      return;
    }
    updateSetting("onlineCoursesFolder", "");
    void flushPendingServerSettingsSync().then(() => loadOnlineStorage());
  };

  const handleExportBackup = async () => {
    setDataBusy(true);
    try {
      const res = await apiRequest<Record<string, unknown>>("/api/data/export");
      if (!res.ok || !res.data) {
        toast.error(res.error || "Failed to export workspace backup");
        return;
      }

      const payload = {
        app: "tutin",
        version: res.data["version"] ?? 5,
        exportedAt: new Date().toISOString(),
        serverBackup: res.data,
      };

      const blob = new Blob([JSON.stringify(payload, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `tutin_backup_${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      URL.revokeObjectURL(url);
      toast.success("Workspace backup exported");
    } finally {
      setDataBusy(false);
    }
  };

  const handleImportBackup = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    setDataBusy(true);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Record<string, unknown>;
      if (!parsed || typeof parsed !== "object") {
        toast.error("Invalid backup format");
        return;
      }

      const rawBackup =
        parsed["serverBackup"] && typeof parsed["serverBackup"] === "object"
          ? (parsed["serverBackup"] as Record<string, unknown>)
          : parsed;

      const hasDatabaseTables =
        Array.isArray(rawBackup["courses"]) ||
        Array.isArray(rawBackup["notes"]) ||
        Array.isArray(rawBackup["roadmaps"]) ||
        Array.isArray(rawBackup["settings"]) ||
        Array.isArray(rawBackup["canvas_nodes"]);

      if (!hasDatabaseTables) {
        toast.error("Unrecognized backup file");
        return;
      }

      const res = await apiRequest("/api/data/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(rawBackup),
      });

      if (!res.ok) {
        toast.error(res.error || "Failed to import backup");
        return;
      }

      const [nextSettings] = await Promise.all([
        hydrateAppSettingsFromServer(true),
        hydrateInstructorAvatars(true),
        fetchCourses(true),
      ]);
      setSettings(nextSettings);
      if (
        nextSettings.theme === "light" ||
        nextSettings.theme === "dark" ||
        nextSettings.theme === "system"
      ) {
        onThemeChange(nextSettings.theme);
      }

      window.dispatchEvent(new CustomEvent(COURSES_CHANGED_EVENT));
      window.dispatchEvent(new CustomEvent(COURSE_UPDATED_EVENT));
      await loadDataStats();
      toast.success("Workspace backup restored");
    } catch {
      toast.error("Failed to parse backup file");
    } finally {
      setDataBusy(false);
    }
  };

  const handleResetAllData = async () => {
    setDataBusy(true);
    try {
      const res = await apiRequest("/api/data/reset", { method: "DELETE" });
      if (!res.ok) {
        toast.error(res.error || "Could not clear workspace data");
        return;
      }

      const keysToRemove: string[] = [];
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const key = window.localStorage.key(i);
        if (key && key.startsWith("tutin")) keysToRemove.push(key);
      }
      keysToRemove.forEach((key) => window.localStorage.removeItem(key));
      clearAllSessionUiState();
      clearCustomDictionaryLocal();

      writeAppSettings(DEFAULT_APP_SETTINGS, { skipServerSync: true });
      setSettings(DEFAULT_APP_SETTINGS);
      onThemeChange("system");

      await Promise.all([hydrateInstructorAvatars(true), fetchCourses(true)]);
      window.dispatchEvent(new CustomEvent(COURSES_CHANGED_EVENT));
      window.dispatchEvent(new CustomEvent(COURSE_UPDATED_EVENT));
      setDataStats({ coursesCount: 0, notesCount: 0 });
      setConfirmResetAll(false);
      onOpenChange(false);
      toast.success("Workspace data cleared");
    } catch {
      setConfirmResetAll(false);
      toast.error("Could not clear all data");
    } finally {
      setDataBusy(false);
    }
  };

  const handleResetDefaults = () => {
    setSettings(DEFAULT_APP_SETTINGS);
    writeAppSettings(DEFAULT_APP_SETTINGS);
    onThemeChange("system");
    toast.success("Preferences reset to defaults");
  };

  const handleSendFeedback = async () => {
    if (!feedbackMessage.trim() || sendingFeedback) return;
    setSendingFeedback(true);
    try {
      const res = await fetch("https://formspree.io/f/xojownzg", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          category: feedbackCategory,
          message: feedbackMessage,
          email: feedbackEmail.trim() || undefined,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || "Request failed");
      setFeedbackSent(true);
      toast.success("Feedback sent");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to send feedback");
    } finally {
      setSendingFeedback(false);
    }
  };

  const currentTabMeta = tabs.find((t) => t.id === activeTab) ?? tabs[0];

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="flex h-[min(640px,90dvh)] max-w-4xl flex-col gap-0 overflow-hidden rounded-xl border-0 bg-background p-0 shadow-workspace sm:flex-row sm:rounded-xl">
          <DialogHeader className="sr-only">
            <DialogTitle>Settings</DialogTitle>
            <DialogDescription>
              Manage preferences, shortcuts, AI, voice, and data.
            </DialogDescription>
          </DialogHeader>

          <aside className="flex shrink-0 flex-row gap-1 overflow-x-auto border-b border-border/50 bg-shell p-3 pr-12 scrollbar-none sm:w-56 sm:flex-col sm:border-b-0 sm:border-r sm:p-4">
            <p className="hidden px-2.5 pb-2 pt-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground sm:block">
              Settings
            </p>
            {tabs.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={cn(
                    "flex shrink-0 items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors sm:gap-2.5 sm:px-3 sm:text-sm",
                    isActive
                      ? "bg-card text-foreground shadow-card"
                      : "text-muted-foreground hover:bg-secondary/60 hover:text-foreground",
                  )}
                >
                  <Icon className="size-4 shrink-0" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </aside>

          <div className="flex min-h-0 flex-1 flex-col">
            <header className="shrink-0 border-b border-border/50 px-4 py-3.5 sm:px-7 sm:py-4 sm:pr-12">
              <h2 className="text-base font-semibold">{currentTabMeta.label}</h2>
            </header>

            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 custom-scrollbar sm:px-7 sm:py-5">
              {activeTab === "general" && (
                <div className="divide-y divide-border/50">
                  <div className="flex flex-col gap-2.5 pb-5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                    <Label className="text-sm font-medium">Appearance</Label>
                    <SegmentedControl<ThemeMode>
                      value={theme}
                      onChange={onThemeChange}
                      options={[
                        { value: "light", label: "Light" },
                        { value: "dark", label: "Dark" },
                        { value: "system", label: "System" },
                      ]}
                    />
                  </div>

                  <div className="flex items-center justify-between gap-4 py-5">
                    <div className="space-y-0.5">
                      <Label htmlFor="resume-playback" className="text-sm font-medium">
                        Resume playback
                      </Label>
                      <p className="text-xs text-muted-foreground">
                        Start videos from your last saved timestamp
                      </p>
                    </div>
                    <Switch
                      id="resume-playback"
                      checked={settings.resumePlayback}
                      onCheckedChange={(v) => updateSetting("resumePlayback", v)}
                    />
                  </div>

                  <div className="flex flex-col gap-2.5 py-5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                    <div className="space-y-0.5">
                      <Label className="text-sm font-medium">Auto-mark complete</Label>
                      <p className="text-xs text-muted-foreground">
                        Mark lesson done after threshold
                      </p>
                    </div>
                    <SegmentedControl<90 | 95 | 100>
                      value={settings.autoMarkCompleteAt}
                      onChange={(v) => updateSetting("autoMarkCompleteAt", v)}
                      options={[
                        { value: 90, label: "90%" },
                        { value: 95, label: "95%" },
                        { value: 100, label: "100%" },
                      ]}
                    />
                  </div>

                  <div className="flex flex-col gap-2.5 py-5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                    <div className="space-y-0.5">
                      <Label className="text-sm font-medium">Progress mode</Label>
                      <p className="text-xs text-muted-foreground">
                        Calculate course progress by lessons or total duration
                      </p>
                    </div>
                    <SegmentedControl<"videos" | "duration">
                      value={settings.progressCalculationMode}
                      onChange={(v) => updateSetting("progressCalculationMode", v)}
                      options={[
                        { value: "videos", label: "Videos" },
                        { value: "duration", label: "Duration" },
                      ]}
                    />
                  </div>

                  <div className="flex flex-col gap-2.5 py-5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                    <div className="space-y-0.5">
                      <Label className="text-sm font-medium">External notes group</Label>
                      <p className="text-xs text-muted-foreground">
                        Default Canvas artboard for unsectioned browser notes
                      </p>
                    </div>
                    <SegmentedControl<ExternalNoteGroupMode>
                      value={settings.externalNoteGroupMode}
                      onChange={(v) => updateSetting("externalNoteGroupMode", v)}
                      options={[
                        { value: "day", label: "By day" },
                        { value: "general", label: "General" },
                      ]}
                    />
                  </div>

                  <div className="flex flex-col gap-2.5 py-5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                    <Label className="text-sm font-medium">Canvas arrows</Label>
                    <SegmentedControl<CanvasEdgeStyle>
                      value={settings.canvasEdgeStyle}
                      onChange={(v) => updateSetting("canvasEdgeStyle", v)}
                      options={[
                        { value: "curved", label: "Curved" },
                        { value: "elbow", label: "Elbow" },
                      ]}
                    />
                  </div>

                  <div className="flex items-center justify-between gap-4 pt-5">
                    <div className="space-y-0.5">
                      <Label htmlFor="auto-thumbs" className="text-sm font-medium">
                        Auto-detect covers
                      </Label>
                      <p className="text-xs text-muted-foreground">
                        Match folder artwork during course scans
                      </p>
                    </div>
                    <Switch
                      id="auto-thumbs"
                      checked={settings.autoDetectThumbnails}
                      onCheckedChange={(v) => updateSetting("autoDetectThumbnails", v)}
                    />
                  </div>
                </div>
              )}

              {activeTab === "shortcuts" && (
                <div className="space-y-6">
                  <div className="flex items-center justify-between gap-4 border-b border-border/50 pb-5">
                    <div className="space-y-0.5">
                      <Label htmlFor="player-shortcuts" className="text-sm font-medium">
                        Playback keyboard shortcuts
                      </Label>
                      <p className="text-xs text-muted-foreground">
                        Disables single-key video controls when turned off
                      </p>
                    </div>
                    <Switch
                      id="player-shortcuts"
                      checked={settings.playerShortcutsEnabled}
                      onCheckedChange={(v) => updateSetting("playerShortcutsEnabled", v)}
                    />
                  </div>

                  <div className="space-y-5">
                    {SHORTCUT_GROUPS.map((group) => (
                      <section key={group.title} className="space-y-2">
                        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                          {group.title}
                        </h3>
                        <div className="divide-y divide-border/50 rounded-lg border border-border/50 bg-secondary/20">
                          {group.items.map((item) => (
                            <div
                              key={item.action}
                              className="flex items-center justify-between gap-4 px-3.5 py-2.5 text-sm"
                            >
                              <span className="text-foreground/90">{item.action}</span>
                              <kbd className="shrink-0 rounded bg-secondary px-2 py-0.5 font-mono text-[11px] font-medium text-foreground">
                                {item.keys}
                              </kbd>
                            </div>
                          ))}
                        </div>
                      </section>
                    ))}
                  </div>
                </div>
              )}

              {activeTab === "ai" && (
                <div className="divide-y divide-border/50">
                  <div className="flex flex-col gap-2.5 pb-5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                    <div className="space-y-0.5">
                      <Label className="text-sm font-medium">Transcription device</Label>
                      <p className="text-xs text-muted-foreground">
                        Hardware used for Whisper speech recognition
                      </p>
                    </div>
                    <SegmentedControl<ComputeDevice>
                      value={settings.computeDevice}
                      onChange={(v) => updateSetting("computeDevice", v)}
                      options={[
                        { value: "auto", label: "Auto" },
                        { value: "gpu", label: "GPU" },
                        { value: "cpu", label: "CPU" },
                      ]}
                    />
                  </div>

                  <div className="flex flex-col gap-2.5 py-5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                    <div className="space-y-0.5">
                      <Label className="text-sm font-medium">Whisper model</Label>
                      <p className="text-xs text-muted-foreground">
                        Balance transcription speed and accuracy
                      </p>
                    </div>
                    <SegmentedControl<WhisperModelPreset>
                      value={settings.whisperModel}
                      onChange={(v) => updateSetting("whisperModel", v)}
                      options={[
                        { value: "whisper-base", label: "Balanced" },
                        { value: "whisper-small", label: "Enhanced" },
                        { value: "faster-whisper-large-v3-turbo", label: "Studio" },
                      ]}
                    />
                  </div>

                  <div className="space-y-2 py-5">
                    <Label htmlFor="openrouter-model" className="text-sm font-medium">
                      OpenRouter model
                    </Label>
                    <p className="text-xs text-muted-foreground">
                      Used for regional Arabic dialect translations (Egyptian &amp; Saudi)
                    </p>
                    <div className="flex gap-2">
                      <Input
                        id="openrouter-model"
                        value={settings.openRouterModel}
                        onChange={(e) => updateSetting("openRouterModel", e.target.value)}
                        placeholder={DEFAULT_OPENROUTER_MODEL}
                        className="font-mono text-xs"
                      />
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => updateSetting("openRouterModel", DEFAULT_OPENROUTER_MODEL)}
                      >
                        Reset
                      </Button>
                    </div>
                  </div>

                  <div className="space-y-2 py-5">
                    <Label htmlFor="openrouter-key" className="text-sm font-medium">
                      OpenRouter API key
                    </Label>
                    <div className="relative">
                      <Input
                        id="openrouter-key"
                        type={showApiKey ? "text" : "password"}
                        value={settings.openRouterApiKey}
                        onChange={(e) => updateSetting("openRouterApiKey", e.target.value)}
                        placeholder="sk-or-v1-..."
                        className="pr-9 font-mono text-xs"
                      />
                      <button
                        type="button"
                        onClick={() => setShowApiKey((s) => !s)}
                        aria-label={showApiKey ? "Hide API key" : "Show API key"}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                      >
                        {showApiKey ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                      </button>
                    </div>
                  </div>

                  <div className="space-y-2 pt-5">
                    <Label htmlFor="google-api-key" className="text-sm font-medium">
                      Google API key
                    </Label>
                    <p className="text-xs text-muted-foreground">
                      Used for YouTube playlists and Google Drive folder scans
                    </p>
                    <div className="relative">
                      <Input
                        id="google-api-key"
                        type={showGoogleApiKey ? "text" : "password"}
                        value={settings.googleApiKey}
                        onChange={(e) => updateSetting("googleApiKey", e.target.value)}
                        placeholder="AIza..."
                        className="pr-9 font-mono text-xs"
                      />
                      <button
                        type="button"
                        onClick={() => setShowGoogleApiKey((s) => !s)}
                        aria-label={showGoogleApiKey ? "Hide API key" : "Show API key"}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                      >
                        {showGoogleApiKey ? (
                          <EyeOff className="size-4" />
                        ) : (
                          <Eye className="size-4" />
                        )}
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {activeTab === "voice" && (
                <div className="divide-y divide-border/50">
                  <div className="flex flex-col gap-2.5 pb-5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                    <div className="space-y-0.5">
                      <Label className="text-sm font-medium">Voice engine</Label>
                      <p className="text-xs text-muted-foreground">
                        Fast neural voices or local instructor voice cloning
                      </p>
                    </div>
                    <SegmentedControl<DubVoiceEngine>
                      value={settings.dubVoiceEngine}
                      onChange={(v) => updateSetting("dubVoiceEngine", v)}
                      options={[
                        { value: "neural", label: "Neural · Fast" },
                        { value: "clone", label: "Clone" },
                      ]}
                    />
                  </div>

                  <div className="flex flex-col gap-2.5 py-5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                    <div className="space-y-0.5">
                      <Label className="text-sm font-medium">Neural voice</Label>
                      <p className="text-xs text-muted-foreground">
                        Default voice profile when using Neural engine
                      </p>
                    </div>
                    <SegmentedControl<DubVoiceGender>
                      value={settings.dubVoiceGender}
                      onChange={(v) => updateSetting("dubVoiceGender", v)}
                      options={[
                        { value: "male", label: "Male" },
                        { value: "female", label: "Female" },
                      ]}
                    />
                  </div>

                  <div className="flex flex-col gap-2.5 py-5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                    <div className="space-y-0.5">
                      <Label className="text-sm font-medium">Background audio</Label>
                      <p className="text-xs text-muted-foreground">
                        Mute original track or preserve music &amp; SFX
                      </p>
                    </div>
                    <SegmentedControl<DubBackgroundMode>
                      value={settings.dubBgMode}
                      onChange={(v) => updateSetting("dubBgMode", v)}
                      options={[
                        { value: "none", label: "Off" },
                        { value: "demucs", label: "Music & SFX" },
                      ]}
                    />
                  </div>

                  <div className="flex flex-col gap-2.5 py-5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                    <div className="space-y-0.5">
                      <Label className="text-sm font-medium">Cloning device</Label>
                      <p className="text-xs text-muted-foreground">
                        {dubHardwareInfo?.gpu_name
                          ? `Detected: ${dubHardwareInfo.gpu_name}`
                          : "Hardware used for voice cloning & music separation"}
                      </p>
                    </div>
                    <SegmentedControl<ComputeDevice>
                      value={settings.dubComputingDevice}
                      onChange={(v) => updateSetting("dubComputingDevice", v)}
                      options={[
                        { value: "auto", label: "Auto" },
                        { value: "gpu", label: "GPU" },
                        { value: "cpu", label: "CPU" },
                      ]}
                    />
                  </div>

                  <div className="flex items-center justify-between gap-4 py-5">
                    <div className="space-y-0.5">
                      <Label htmlFor="unload-xtts" className="text-sm font-medium">
                        Unload idle voice model
                      </Label>
                      <p className="text-xs text-muted-foreground">
                        Release GPU memory automatically after dubbing finishes
                      </p>
                    </div>
                    <Switch
                      id="unload-xtts"
                      checked={settings.dubUnloadIdleModel}
                      onCheckedChange={(v) => updateSetting("dubUnloadIdleModel", v)}
                    />
                  </div>

                  {dubHardwareInfo?.models && (
                    <div className="flex items-center justify-between gap-4 pt-5">
                      <div className="space-y-0.5">
                        <span className="text-sm font-medium">Local AI models</span>
                        <p className="font-mono text-xs tabular-nums text-muted-foreground">
                          {(dubHardwareInfo.models.totalMb ?? 0) >= 1024
                            ? `${((dubHardwareInfo.models.totalMb ?? 0) / 1024).toFixed(2)} GB used`
                            : `${Math.round(dubHardwareInfo.models.totalMb ?? 0)} MB used`}
                        </p>
                      </div>
                      {dubHardwareInfo.models.modelsDir && (
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          onClick={() =>
                            void openFolderInExplorer(dubHardwareInfo.models!.modelsDir!)
                          }
                        >
                          <FolderOpen className="size-3.5" />
                          Open folder
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              )}

              {activeTab === "data" && (
                <div className="space-y-6">
                  <div className="divide-y divide-border/50">
                    <div className="flex items-center justify-between pb-4">
                      <div className="flex items-center gap-2.5 text-sm">
                        <FolderOpen className="size-4 text-muted-foreground" />
                        <span>Courses</span>
                      </div>
                      <span className="text-xs tabular-nums text-muted-foreground">
                        {dataStats.coursesCount}
                      </span>
                    </div>
                    <div className="flex items-center justify-between pt-4">
                      <div className="flex items-center gap-2.5 text-sm">
                        <NotebookPen className="size-4 text-muted-foreground" />
                        <span>Notes</span>
                      </div>
                      <span className="text-xs tabular-nums text-muted-foreground">
                        {dataStats.notesCount ?? "—"}
                      </span>
                    </div>
                  </div>

                  <div className="space-y-2.5 border-t border-border/50 pt-5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium">Online courses folder</span>
                      {!settings.onlineCoursesFolder && (
                        <span className="rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                          Default
                        </span>
                      )}
                    </div>
                    <p className="font-mono text-xs text-muted-foreground break-all">
                      {settings.onlineCoursesFolder ||
                        onlineStorage?.defaultRoot ||
                        "AppData/TutIn/online-courses"}
                    </p>
                    {settings.onlineCoursesFolder &&
                      onlineStorage &&
                      !onlineStorage.effectiveRootExists && (
                        <p className="text-xs text-destructive">Folder not found on disk.</p>
                      )}
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={relocatingStorage || dataBusy}
                        onClick={() => void handleChooseOnlineFolder()}
                        className="gap-1.5"
                      >
                        <FolderOpen className="size-3.5" />
                        Choose
                      </Button>
                      {onlineStorage?.effectiveRootExists && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={relocatingStorage}
                          onClick={() => {
                            const target =
                              settings.onlineCoursesFolder || onlineStorage.effectiveRoot;
                            if (target) void openFolderInExplorer(target);
                          }}
                        >
                          Open
                        </Button>
                      )}
                      {settings.onlineCoursesFolder && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={relocatingStorage || dataBusy}
                          onClick={handleResetOnlineFolder}
                        >
                          Use default
                        </Button>
                      )}
                      {(onlineStorage?.relocatableCount ?? 0) > 0 && (
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          disabled={relocatingStorage || dataBusy}
                          onClick={() =>
                            void handleRelocateOnlineVaults(settings.onlineCoursesFolder)
                          }
                        >
                          {relocatingStorage
                            ? "Moving…"
                            : `Move existing (${onlineStorage?.relocatableCount})`}
                        </Button>
                      )}
                    </div>
                  </div>

                  <div className="space-y-2.5 border-t border-border/50 pt-5">
                    <span className="text-sm font-medium">Workspace backup</span>
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <Button
                        type="button"
                        variant="secondary"
                        disabled={dataBusy}
                        onClick={() => void handleExportBackup()}
                        className="justify-start gap-2"
                      >
                        <Download className="size-4" />
                        Export JSON
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        disabled={dataBusy}
                        onClick={() => importInputRef.current?.click()}
                        className="justify-start gap-2"
                      >
                        <Upload className="size-4" />
                        Import JSON
                      </Button>
                      <input
                        ref={importInputRef}
                        type="file"
                        accept=".json,application/json"
                        onChange={(e) => void handleImportBackup(e)}
                        className="hidden"
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-4 rounded-lg border border-destructive/25 bg-destructive/5 p-4">
                    <div className="space-y-0.5">
                      <p className="text-sm font-medium text-destructive">Reset workspace</p>
                      <p className="text-xs text-muted-foreground">
                        Delete courses, notes, canvases, and preferences
                      </p>
                    </div>
                    <Button
                      type="button"
                      variant="destructive"
                      size="sm"
                      disabled={dataBusy}
                      onClick={() => setConfirmResetAll(true)}
                    >
                      Reset data
                    </Button>
                  </div>
                </div>
              )}

              {activeTab === "feedback" &&
                (feedbackSent ? (
                  <div className="flex min-h-[280px] flex-col items-center justify-center gap-3 text-center">
                    <CheckCircle2 className="size-8 text-chart-4" />
                    <div className="space-y-1">
                      <p className="text-sm font-semibold">Feedback sent</p>
                      <p className="text-xs text-muted-foreground">
                        Thank you for helping improve TutIn.
                      </p>
                    </div>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setFeedbackSent(false);
                        setFeedbackMessage("");
                      }}
                    >
                      Send another
                    </Button>
                  </div>
                ) : (
                  <div className="space-y-4">
                    <div className="space-y-2">
                      <Label className="text-sm font-medium">Category</Label>
                      <div className="grid grid-cols-3 gap-2">
                        {(
                          [
                            { value: "Bug", icon: Bug },
                            { value: "Feature", icon: Lightbulb },
                            { value: "General", icon: MessageSquare },
                          ] as const
                        ).map((cat) => {
                          const Icon = cat.icon;
                          const selected = feedbackCategory === cat.value;
                          return (
                            <button
                              key={cat.value}
                              type="button"
                              onClick={() => setFeedbackCategory(cat.value)}
                              className={cn(
                                "flex items-center justify-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium transition-colors",
                                selected
                                  ? "border-foreground/30 bg-card text-foreground shadow-card"
                                  : "border-border/60 bg-secondary/30 text-muted-foreground hover:text-foreground",
                              )}
                            >
                              <Icon className="size-3.5" />
                              <span>{cat.value}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="space-y-2">
                      <Label htmlFor="feedback-message" className="text-sm font-medium">
                        Message
                      </Label>
                      <Textarea
                        id="feedback-message"
                        rows={5}
                        value={feedbackMessage}
                        onChange={(e) => setFeedbackMessage(e.target.value)}
                        placeholder={
                          feedbackCategory === "Bug"
                            ? "What happened and what did you expect?"
                            : feedbackCategory === "Feature"
                              ? "What would make TutIn more useful?"
                              : "Share a thought or question..."
                        }
                        className="resize-none text-sm"
                      />
                    </div>

                    <div className="space-y-2">
                      <Label htmlFor="feedback-email" className="text-sm font-medium">
                        Email
                      </Label>
                      <Input
                        id="feedback-email"
                        type="email"
                        value={feedbackEmail}
                        onChange={(e) => setFeedbackEmail(e.target.value)}
                        placeholder="Optional reply address"
                      />
                    </div>

                    <Button
                      type="button"
                      disabled={!feedbackMessage.trim() || sendingFeedback}
                      onClick={() => void handleSendFeedback()}
                      className="w-full gap-2"
                    >
                      <Send className="size-4" />
                      {sendingFeedback ? "Sending..." : "Send feedback"}
                    </Button>
                  </div>
                ))}

              {activeTab === "about" && (
                <div className="divide-y divide-border/50">
                  <div className="space-y-1 pb-5">
                    <p className="text-sm font-semibold">TutIn v9.0 Beta</p>
                    <p className="text-xs text-muted-foreground">
                      Offline-first course library, player, rich notes, and visual canvas workspace.
                    </p>
                  </div>

                  <div className="flex items-center justify-between gap-4 py-5">
                    <div className="space-y-0.5">
                      <span className="text-sm font-medium">Welcome guide</span>
                      <p className="text-xs text-muted-foreground">
                        Replay the 4-step workspace tour
                      </p>
                    </div>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        onOpenChange(false);
                        onOpenWelcomeGuide?.();
                      }}
                    >
                      Open guide
                    </Button>
                  </div>

                  <div className="flex items-center justify-between gap-4 pt-5">
                    <div className="space-y-0.5">
                      <span className="text-sm font-medium">App updates</span>
                      <p className="text-xs text-muted-foreground">Current build: 9.0.0-beta</p>
                    </div>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => toast.info("TutIn v9.0 Beta is up to date.")}
                    >
                      Check updates
                    </Button>
                  </div>
                </div>
              )}
            </div>

            <footer className="flex shrink-0 items-center justify-between border-t border-border/50 bg-shell/40 px-6 py-3 sm:px-7">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={handleResetDefaults}
                className="gap-1.5 text-muted-foreground"
              >
                <RotateCcw className="size-3.5" />
                Reset defaults
              </Button>
              <Button type="button" size="sm" onClick={() => onOpenChange(false)}>
                Done
              </Button>
            </footer>
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={pendingRelocateRoot !== null}
        onOpenChange={(isOpen) => !isOpen && setPendingRelocateRoot(null)}
      >
        <AlertDialogContent className="rounded-xl border-0 shadow-workspace">
          <AlertDialogHeader>
            <AlertDialogTitle>Move existing online courses?</AlertDialogTitle>
            <AlertDialogDescription>
              {onlineStorage?.onlineCoursesCount ?? 0} online course(s) are stored in the previous
              location.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              onClick={() => {
                if (pendingRelocateRoot !== null) {
                  void applyOnlineFolderChoice(pendingRelocateRoot, false);
                }
              }}
            >
              New courses only
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (pendingRelocateRoot !== null) {
                  void applyOnlineFolderChoice(pendingRelocateRoot, true);
                }
              }}
            >
              Move &amp; update
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmResetAll} onOpenChange={setConfirmResetAll}>
        <AlertDialogContent className="rounded-xl border-0 shadow-workspace">
          <AlertDialogHeader>
            <AlertDialogTitle>Reset workspace data?</AlertDialogTitle>
            <AlertDialogDescription>
              Courses, notes, canvases, roadmaps, and preferences will be permanently removed.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => void handleResetAllData()}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Reset data
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
