import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  LayoutDashboard,
  Link2,
  Minus,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Unlink,
  X,
} from "lucide-react";
import { toast } from "sonner";

import { DotLogo } from "@/components/layout/dot-logo";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import {
  fetchActiveTabMetadata,
  fetchTabTranscriptState,
  fetchTabVideoState,
  getActiveTab,
  loadExtensionSettings,
  openBrowserTab,
  requestTabTranscriptDebug,
  saveExtensionSettings,
  type ActiveTabMetadata,
  type ExtensionSettingsState,
  type SubtitleDebugFrameReport,
  type TranscriptBridgeState,
  type VideoPlayerState,
} from "@/extension/bridge";
import {
  deriveBindingPrefix,
  deriveCanonicalCourseUrl,
  matchCourseForUrl,
} from "@/extension/course-matcher";
import { SidePanelNotesTab, type PendingScreenshotPayload } from "@/extension/sidepanel-notes-tab";
import { SidePanelPlaylistTab } from "@/extension/sidepanel-playlist-tab";
import { SidePanelTranscriptTab } from "@/extension/sidepanel-transcript-tab";
import { apiRequest } from "@/lib/api";
import { createCourse, generateId, mapApiCourse, type Course } from "@/lib/courses";
import { cn } from "@/lib/utils";

type SidePanelTab = "playlist" | "notes" | "transcript";

const OFFLINE_DOT_COORDS = [
  [1, 0],
  [2, 0],
  [3, 0],
  [0, 1],
  [1, 1],
  [2, 1],
  [3, 1],
  [4, 1],
  [0, 2],
  [1, 2],
  [2, 2],
  [3, 2],
  [4, 2],
  [0, 3],
  [1, 3],
  [2, 3],
  [3, 3],
  [4, 3],
  [1, 4],
  [2, 4],
  [3, 4],
] as const;

function SidePanelStatusLogo({ online }: { online: boolean | null }) {
  const title =
    online === true ? "TutIn connected" : online === false ? "TutIn offline" : "Checking TutIn...";
  if (online === true) {
    return (
      <span title={title} className="inline-flex shrink-0 items-center text-foreground">
        <DotLogo mode="idle" size="sm" className="size-5" />
      </span>
    );
  }
  return (
    <span title={title} className="inline-flex shrink-0 items-center text-foreground opacity-30">
      <svg viewBox="0 0 30 30" className="size-5 shrink-0 select-none" aria-hidden="true">
        {OFFLINE_DOT_COORDS.map(([c, r]) => (
          <circle key={`${r}-${c}`} cx={3 + c * 6} cy={3 + r * 6} r={2.15} fill="currentColor" />
        ))}
      </svg>
    </span>
  );
}

const EMPTY_TAB_META: ActiveTabMetadata = {
  tabId: null,
  url: "",
  title: "",
  ogImage: "",
};

const DEFAULT_SETTINGS: ExtensionSettingsState = {
  smartPauseEnabled: true,
  smartPauseDelay: 4,
  notesSortOrder: "desc",
  externalNoteGroupMode: "day",
  tutinServerUrl: "http://127.0.0.1:9474",
  tutinWebUrl: "http://localhost:5173",
  siteCourseBindings: {},
};

export function SidePanelApp() {
  const [activeTab, setActiveTab] = useState<SidePanelTab>("notes");
  const [serverOnline, setServerOnline] = useState<boolean | null>(null);
  const [courses, setCourses] = useState<Course[]>([]);
  const [settings, setSettings] = useState<ExtensionSettingsState>(DEFAULT_SETTINGS);
  const [tabMeta, setTabMeta] = useState<ActiveTabMetadata>(EMPTY_TAB_META);
  const [videoState, setVideoState] = useState<VideoPlayerState | null>(null);
  const [transcriptState, setTranscriptState] = useState<TranscriptBridgeState | null>(null);

  const [courseMenuOpen, setCourseMenuOpen] = useState(false);
  const [manualOverrideByUrl, setManualOverrideByUrl] = useState<Record<string, string | null>>({});
  const [showAddCourseForm, setShowAddCourseForm] = useState(false);
  const [newCourseTitle, setNewCourseTitle] = useState("");
  const [newCourseUrl, setNewCourseUrl] = useState("");
  const [creatingCourse, setCreatingCourse] = useState(false);

  const [optionsOpen, setOptionsOpen] = useState(false);
  const [pendingScreenshot, setPendingScreenshot] = useState<PendingScreenshotPayload | null>(null);
  const [debugReports, setDebugReports] = useState<SubtitleDebugFrameReport[]>([]);

  const portRef = useRef<ChromeExtensionApi.Port | null>(null);
  const activeTabIdRef = useRef<number | null>(null);
  const tokenCounterRef = useRef(0);

  // Theme sync (TutIn server setting -> fallback OS prefers-color-scheme)
  useEffect(() => {
    let active = true;
    let configuredTheme = "system";
    const media = window.matchMedia("(prefers-color-scheme: dark)");

    const applyTheme = () => {
      const useDark = configuredTheme === "dark" || (configuredTheme !== "light" && media.matches);
      document.documentElement.classList.toggle("dark", useDark);
    };

    applyTheme();
    const onMediaChange = () => applyTheme();
    media.addEventListener("change", onMediaChange);

    void apiRequest<{
      theme?: string;
      externalNoteGroupMode?: unknown;
      appSettings?: { externalNoteGroupMode?: unknown };
    }>("/api/settings").then((res) => {
      if (!active || !res.ok || !res.data) return;
      if (res.data.theme) {
        configuredTheme = res.data.theme;
        applyTheme();
      }
      const serverGroupMode =
        res.data.externalNoteGroupMode ?? res.data.appSettings?.externalNoteGroupMode;
      if (serverGroupMode === "day" || serverGroupMode === "general") {
        setSettings((prev) => ({ ...prev, externalNoteGroupMode: serverGroupMode }));
        void saveExtensionSettings({ externalNoteGroupMode: serverGroupMode });
      }
    });

    return () => {
      active = false;
      media.removeEventListener("change", onMediaChange);
    };
  }, []);

  const loadServerCourses = useCallback(async () => {
    const res = await apiRequest<Record<string, unknown>[]>("/api/courses");
    if (!res.ok || !Array.isArray(res.data)) {
      setServerOnline(false);
      return;
    }
    setServerOnline(true);
    setCourses(res.data.map(mapApiCourse));
  }, []);

  const refreshActiveTabContext = useCallback(async () => {
    const tab = await getActiveTab();
    if (!tab?.id) {
      activeTabIdRef.current = null;
      setTabMeta(EMPTY_TAB_META);
      setVideoState(null);
      setTranscriptState(null);
      return;
    }

    activeTabIdRef.current = tab.id;
    setDebugReports([]);
    try {
      portRef.current?.postMessage({ type: "SIDEPANEL_REGISTER", tabId: tab.id });
    } catch {
      // Ignore disconnected port
    }

    const [meta, vState, tState] = await Promise.all([
      fetchActiveTabMetadata(tab),
      fetchTabVideoState(tab.id),
      fetchTabTranscriptState(tab.id),
    ]);

    if (activeTabIdRef.current !== tab.id) return;
    setTabMeta(meta);
    setVideoState(vState);
    setTranscriptState(tState);
  }, []);

  // Load extension settings & courses on mount + watch chrome.storage changes
  useEffect(() => {
    void loadExtensionSettings().then(setSettings);
    void loadServerCourses();

    const ch = window.chrome;
    const onStorageChange = (changes: Record<string, ChromeExtensionApi.StorageChange>) => {
      if (
        changes["smartPauseEnabled"] ||
        changes["smartPauseDelay"] ||
        changes["notesSortOrder"] ||
        changes["externalNoteGroupMode"] ||
        changes["tutinServerUrl"] ||
        changes["tutinWebUrl"] ||
        changes["siteCourseBindings"]
      ) {
        void loadExtensionSettings().then(setSettings);
      }
    };
    ch?.storage?.onChanged?.addListener(onStorageChange);
    return () => {
      ch?.storage?.onChanged?.removeListener(onStorageChange);
    };
  }, [loadServerCourses]);

  // Connect Side Panel port & track active Chrome tab changes
  useEffect(() => {
    const ch = window.chrome;
    let disposed = false;

    const connectPort = () => {
      if (disposed || !ch?.runtime?.connect) return;
      const port = ch.runtime.connect({ name: "tutin-sidepanel" });
      portRef.current = port;

      port.onMessage.addListener((msg) => {
        if (!msg || typeof msg["type"] !== "string") return;
        const type = msg["type"];
        if (type === "CLOSE_SIDE_PANEL") {
          window.close();
          return;
        }
        if (type === "SUBTITLE_TRACKS_UPDATED") {
          setTranscriptState({
            tracks: Array.isArray(msg["tracks"])
              ? (msg["tracks"] as TranscriptBridgeState["tracks"])
              : [],
            selectedTrackId:
              typeof msg["selectedTrackId"] === "string" ? msg["selectedTrackId"] : null,
          });
          return;
        }
        if (
          type === "TRANSCRIPT_DEBUG_REPORT" &&
          msg["report"] &&
          typeof msg["report"] === "object"
        ) {
          const rawReport = msg["report"] as Record<string, unknown>;
          const frameId = typeof msg["frameId"] === "number" ? msg["frameId"] : 0;
          const nextReport: SubtitleDebugFrameReport = {
            frameId,
            frameUrl: typeof rawReport["frameUrl"] === "string" ? rawReport["frameUrl"] : "",
            isTopFrame: Boolean(rawReport["isTopFrame"]),
            timestamp:
              typeof rawReport["timestamp"] === "number" ? rawReport["timestamp"] : Date.now(),
            selectedTrackId:
              typeof rawReport["selectedTrackId"] === "string"
                ? rawReport["selectedTrackId"]
                : null,
            videos: Array.isArray(rawReport["videos"])
              ? (rawReport["videos"] as SubtitleDebugFrameReport["videos"])
              : [],
            tracks: Array.isArray(rawReport["tracks"])
              ? (rawReport["tracks"] as SubtitleDebugFrameReport["tracks"])
              : [],
            events: Array.isArray(rawReport["events"])
              ? (rawReport["events"] as SubtitleDebugFrameReport["events"])
              : [],
          };
          setDebugReports((prev) => {
            const rest = prev.filter(
              (r) => !(r.frameId === nextReport.frameId && r.frameUrl === nextReport.frameUrl),
            );
            return [...rest, nextReport].sort(
              (a, b) => Number(b.isTopFrame) - Number(a.isTopFrame),
            );
          });
          return;
        }
        if (type === "VIDEO_STATE_PUSH" && msg["state"] && typeof msg["state"] === "object") {
          const raw = msg["state"] as Record<string, unknown>;
          setVideoState({
            hasVideo: raw["hasVideo"] !== false,
            speed: typeof raw["speed"] === "number" ? raw["speed"] : 1,
            paused: Boolean(raw["paused"]),
            currentTime: typeof raw["currentTime"] === "number" ? raw["currentTime"] : 0,
            duration: typeof raw["duration"] === "number" ? raw["duration"] : 0,
            hostname: typeof raw["hostname"] === "string" ? raw["hostname"] : "",
            pageUrl: typeof raw["pageUrl"] === "string" ? raw["pageUrl"] : "",
            title: typeof raw["title"] === "string" ? raw["title"] : "",
          });
          return;
        }
        if (type === "SCREENSHOT_TO_NOTE" && typeof msg["dataUrl"] === "string") {
          tokenCounterRef.current += 1;
          setPendingScreenshot({
            dataUrl: msg["dataUrl"],
            currentTime: typeof msg["currentTime"] === "number" ? msg["currentTime"] : 0,
            pageUrl: typeof msg["pageUrl"] === "string" ? msg["pageUrl"] : "",
            title: typeof msg["title"] === "string" ? msg["title"] : "",
            token: tokenCounterRef.current,
          });
          setActiveTab("notes");
        }
      });

      port.onDisconnect.addListener(() => {
        if (portRef.current === port) {
          portRef.current = null;
        }
      });
    };

    connectPort();
    void refreshActiveTabContext();

    const onActivated = () => {
      void refreshActiveTabContext();
    };
    const onUpdated = (
      tabId: number,
      changeInfo: { status?: string; url?: string; title?: string },
      tab: ChromeExtensionApi.Tab,
    ) => {
      if (!tab.active && tabId !== activeTabIdRef.current) return;
      if (changeInfo.url || changeInfo.status === "complete") {
        void refreshActiveTabContext();
      }
    };

    ch?.tabs?.onActivated?.addListener(onActivated);
    ch?.tabs?.onUpdated?.addListener(onUpdated);

    const pollTimer = window.setInterval(() => {
      const tabId = activeTabIdRef.current;
      if (!tabId) return;
      void fetchTabVideoState(tabId).then((next) => {
        if (next) setVideoState(next);
      });
    }, 1000);

    return () => {
      disposed = true;
      window.clearInterval(pollTimer);
      ch?.tabs?.onActivated?.removeListener(onActivated);
      ch?.tabs?.onUpdated?.removeListener(onUpdated);
      try {
        portRef.current?.disconnect();
      } catch {
        // Ignore already disconnected port
      }
      portRef.current = null;
    };
  }, [refreshActiveTabContext]);

  const effectiveUrl = videoState?.pageUrl || tabMeta.url;
  const bindingPrefix = useMemo(() => deriveBindingPrefix(effectiveUrl), [effectiveUrl]);
  const isBoundForSite = Boolean(bindingPrefix && settings.siteCourseBindings[bindingPrefix]);

  const autoMatch = useMemo(
    () => matchCourseForUrl(effectiveUrl, courses, settings.siteCourseBindings),
    [courses, effectiveUrl, settings.siteCourseBindings],
  );

  const selectedCourse = useMemo(() => {
    if (bindingPrefix && Object.prototype.hasOwnProperty.call(manualOverrideByUrl, bindingPrefix)) {
      const overrideId = manualOverrideByUrl[bindingPrefix];
      if (overrideId === null) return null;
      return courses.find((c) => c.id === overrideId) ?? autoMatch.course;
    }
    return autoMatch.course;
  }, [autoMatch.course, bindingPrefix, courses, manualOverrideByUrl]);

  const updateSettingsPatch = useCallback(async (patch: Partial<ExtensionSettingsState>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
    await saveExtensionSettings(patch);
  }, []);

  const handleLinkCourse = async (course: Course) => {
    setCourseMenuOpen(false);
    setShowAddCourseForm(false);
    if (bindingPrefix) {
      setManualOverrideByUrl((prev) => ({ ...prev, [bindingPrefix]: course.id }));
      const nextBindings = { ...settings.siteCourseBindings, [bindingPrefix]: course.id };
      await updateSettingsPatch({ siteCourseBindings: nextBindings });
    }
  };

  const handleUnlinkSite = async () => {
    setCourseMenuOpen(false);
    if (!bindingPrefix) return;
    setManualOverrideByUrl((prev) => ({ ...prev, [bindingPrefix]: null }));
    if (settings.siteCourseBindings[bindingPrefix]) {
      const nextBindings = { ...settings.siteCourseBindings };
      delete nextBindings[bindingPrefix];
      await updateSettingsPatch({ siteCourseBindings: nextBindings });
    }
  };

  const handleOpenAddCourse = () => {
    setNewCourseTitle(videoState?.title || tabMeta.title || "Untitled Course");
    setNewCourseUrl(deriveCanonicalCourseUrl(effectiveUrl));
    setShowAddCourseForm(true);
    setCourseMenuOpen(false);
  };

  const handleCreateCourse = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = newCourseTitle.trim();
    const courseUrl = newCourseUrl.trim();
    if (!title || creatingCourse) return;
    setCreatingCourse(true);
    try {
      const id = generateId("course_");
      await createCourse({
        id,
        title,
        sourceType: "external-link",
        courseUrl: courseUrl || undefined,
        thumbnailData: tabMeta.ogImage || undefined,
        instructor: "",
      });
      await loadServerCourses();
      if (bindingPrefix) {
        setManualOverrideByUrl((prev) => ({ ...prev, [bindingPrefix]: id }));
        const nextBindings = { ...settings.siteCourseBindings, [bindingPrefix]: id };
        await updateSettingsPatch({ siteCourseBindings: nextBindings });
      }
      setShowAddCourseForm(false);
      toast.success("Course added");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to add course");
    } finally {
      setCreatingCourse(false);
    }
  };

  return (
    <div className="flex h-screen flex-col bg-background text-foreground">
      {/* Compact Header */}
      <header className="flex items-center gap-2 border-b border-border/60 bg-card px-3 py-2">
        <SidePanelStatusLogo online={serverOnline} />

        <Popover open={courseMenuOpen} onOpenChange={setCourseMenuOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              disabled={serverOnline === false}
              className="flex h-8 min-w-0 flex-1 items-center justify-between gap-1.5 rounded-lg bg-secondary/75 px-2.5 text-left text-xs font-medium text-foreground transition-colors hover:bg-secondary disabled:opacity-50"
            >
              <span className="truncate">
                {selectedCourse
                  ? selectedCourse.title
                  : serverOnline === false
                    ? "Server offline"
                    : "Select course"}
              </span>
              <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-72 rounded-xl p-2">
            <div className="max-h-56 space-y-0.5 overflow-y-auto custom-scrollbar-sm">
              {courses.length === 0 ? (
                <p className="py-4 text-center text-xs text-muted-foreground">No courses yet.</p>
              ) : (
                courses.map((course) => {
                  const isActive = selectedCourse?.id === course.id;
                  return (
                    <button
                      key={course.id}
                      type="button"
                      onClick={() => void handleLinkCourse(course)}
                      className={cn(
                        "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors",
                        isActive
                          ? "bg-primary-soft font-semibold text-foreground"
                          : "hover:bg-secondary",
                      )}
                    >
                      <Check
                        className={cn("size-3.5 shrink-0 text-primary", !isActive && "opacity-0")}
                      />
                      <span className="min-w-0 flex-1 truncate">{course.title}</span>
                    </button>
                  );
                })
              )}
            </div>

            <div className="mt-2 flex items-center gap-1.5 border-t border-border/60 pt-2">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={handleOpenAddCourse}
                className="h-7 flex-1 gap-1 text-xs"
              >
                <Plus className="size-3.5" /> Add course
              </Button>
              {isBoundForSite && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => void handleUnlinkSite()}
                  title="Unlink site"
                  className="h-7 px-2 text-xs text-muted-foreground"
                >
                  <Unlink className="size-3.5" />
                </Button>
              )}
            </div>
          </PopoverContent>
        </Popover>

        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={!selectedCourse}
          onClick={() => {
            if (!selectedCourse) return;
            openBrowserTab(
              `${settings.tutinWebUrl}/canvas/${encodeURIComponent(selectedCourse.id)}`,
            );
          }}
          title="Open Canvas"
          aria-label="Open Canvas"
          className="size-8 shrink-0 rounded-lg p-0"
        >
          <LayoutDashboard className="size-4" />
        </Button>

        <Popover open={optionsOpen} onOpenChange={setOptionsOpen}>
          <PopoverTrigger asChild>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              title="Options"
              aria-label="Options"
              className="size-8 shrink-0 rounded-lg p-0"
            >
              <SlidersHorizontal className="size-4" />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-64 rounded-xl p-3">
            <p className="mb-2.5 text-[11px] font-semibold text-muted-foreground">While writing</p>

            <div className="space-y-3">
              <div className="flex items-center justify-between gap-3">
                <label htmlFor="ext-smart-pause" className="cursor-pointer text-xs text-foreground">
                  Pause video
                </label>
                <Switch
                  id="ext-smart-pause"
                  checked={settings.smartPauseEnabled}
                  onCheckedChange={(checked) =>
                    void updateSettingsPatch({ smartPauseEnabled: checked })
                  }
                />
              </div>

              <div
                className={cn(
                  "flex items-center justify-between gap-3 transition-opacity",
                  !settings.smartPauseEnabled && "pointer-events-none opacity-45",
                )}
              >
                <span className="text-xs text-foreground">Resume after</span>
                <div className="flex items-center rounded-lg bg-secondary/75 p-0.5">
                  <button
                    type="button"
                    aria-label="Decrease resume delay"
                    onClick={() =>
                      void updateSettingsPatch({
                        smartPauseDelay: Math.max(
                          1,
                          Number((settings.smartPauseDelay - 1).toFixed(0)),
                        ),
                      })
                    }
                    className="flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"
                  >
                    <Minus className="size-3" />
                  </button>
                  <span className="min-w-8 px-1 text-center font-mono text-xs font-semibold tabular-nums">
                    {settings.smartPauseDelay}s
                  </span>
                  <button
                    type="button"
                    aria-label="Increase resume delay"
                    onClick={() =>
                      void updateSettingsPatch({
                        smartPauseDelay: Math.min(
                          30,
                          Number((settings.smartPauseDelay + 1).toFixed(0)),
                        ),
                      })
                    }
                    className="flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"
                  >
                    <Plus className="size-3" />
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between gap-3 border-t border-border/60 pt-2.5">
                <span className="text-xs text-foreground">Default group</span>
                <div
                  role="group"
                  aria-label="Default group"
                  className="flex items-center rounded-lg bg-secondary/75 p-0.5 text-[11px] font-medium"
                >
                  {(
                    [
                      ["day", "By day"],
                      ["general", "General"],
                    ] as const
                  ).map(([mode, label]) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => {
                        void updateSettingsPatch({ externalNoteGroupMode: mode });
                        void apiRequest("/api/settings", {
                          method: "PUT",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ externalNoteGroupMode: mode }),
                        });
                      }}
                      className={cn(
                        "rounded-sm px-2 py-1 transition-colors",
                        settings.externalNoteGroupMode === mode
                          ? "bg-card text-foreground shadow-card dark:bg-accent"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="border-t border-border/60 pt-2.5">
                <label
                  htmlFor="ext-tutin-web-url"
                  className="mb-1 block text-[11px] font-medium text-muted-foreground"
                >
                  TutIn web URL
                </label>
                <input
                  id="ext-tutin-web-url"
                  type="url"
                  value={settings.tutinWebUrl}
                  onChange={(e) =>
                    setSettings((prev) => ({ ...prev, tutinWebUrl: e.target.value }))
                  }
                  onBlur={(e) =>
                    void updateSettingsPatch({
                      tutinWebUrl:
                        e.target.value.trim().replace(/\/+$/, "") || "http://localhost:5173",
                    })
                  }
                  className="h-8 w-full rounded-lg border border-border bg-background px-2.5 font-mono text-xs text-foreground focus-visible:outline-none"
                />
              </div>
            </div>
          </PopoverContent>
        </Popover>
      </header>

      {/* Non-blocking Offline Banner */}
      {serverOnline === false && (
        <div className="flex items-center justify-between gap-2 border-b border-border/60 bg-secondary/75 px-3 py-2 text-xs">
          <span className="text-muted-foreground">TutIn server offline</span>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => void loadServerCourses()}
            className="h-7 gap-1 px-2 text-xs"
          >
            <RefreshCw className="size-3" /> Retry
          </Button>
        </div>
      )}

      {/* Unmatched Course Bar or Inline Add Form */}
      {serverOnline === true &&
        !selectedCourse &&
        !showAddCourseForm &&
        (activeTab === "notes" || activeTab === "playlist") && (
          <div className="flex items-center justify-between gap-2 border-b border-border/60 bg-secondary/45 px-3 py-2">
            <span className="truncate text-xs text-muted-foreground">Unlinked page</span>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => setCourseMenuOpen(true)}
                className="h-7 gap-1 px-2.5 text-xs"
              >
                <Link2 className="size-3" /> Link
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={handleOpenAddCourse}
                className="h-7 gap-1 px-2.5 text-xs"
              >
                <Plus className="size-3" /> Add course
              </Button>
            </div>
          </div>
        )}

      {showAddCourseForm && (
        <form
          onSubmit={(e) => void handleCreateCourse(e)}
          className="space-y-2 border-b border-border/60 bg-card px-3 py-2.5"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold">Add external course</span>
            <button
              type="button"
              aria-label="Close"
              onClick={() => setShowAddCourseForm(false)}
              className="rounded-md p-1 text-muted-foreground hover:bg-secondary hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          </div>
          <input
            type="text"
            value={newCourseTitle}
            onChange={(e) => setNewCourseTitle(e.target.value)}
            placeholder="Course title"
            required
            className="h-8 w-full rounded-lg border border-border bg-background px-2.5 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none"
          />
          <input
            type="url"
            value={newCourseUrl}
            onChange={(e) => setNewCourseUrl(e.target.value)}
            placeholder="https://..."
            className="h-8 w-full rounded-lg border border-border bg-background px-2.5 font-mono text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none"
          />
          <div className="flex justify-end gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setShowAddCourseForm(false)}
              className="h-7 px-2.5 text-xs"
            >
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={creatingCourse} className="h-7 px-3 text-xs">
              {creatingCourse ? "Saving…" : "Save"}
            </Button>
          </div>
        </form>
      )}

      {/* Segmented 3-Tab Navigation */}
      <div className="border-b border-border/50 px-3 py-2">
        <div
          role="tablist"
          className="relative grid grid-cols-3 rounded-lg bg-secondary/75 p-1 select-none"
        >
          <span
            aria-hidden="true"
            style={{
              width: "calc((100% - 8px) / 3)",
              transform: `translate3d(${activeTab === "playlist" ? 0 : activeTab === "notes" ? 100 : 200}%, 0, 0)`,
            }}
            className="pointer-events-none absolute top-1 bottom-1 left-1 rounded-sm bg-card shadow-card transition-transform duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none dark:bg-accent"
          />
          {(
            [
              ["playlist", "Playlist"],
              ["notes", "Notes"],
              ["transcript", "Transcript"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              role="tab"
              aria-selected={activeTab === id}
              onClick={() => setActiveTab(id)}
              className={cn(
                "relative z-10 flex items-center justify-center rounded-sm px-2 py-1.5 text-xs font-semibold transition-colors duration-150",
                activeTab === id
                  ? "text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Panels */}
      <div className="min-h-0 flex-1">
        <div
          role="tabpanel"
          aria-hidden={activeTab !== "playlist"}
          className={cn("h-full", activeTab !== "playlist" && "hidden")}
        >
          {serverOnline === false ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
              <p className="text-xs text-muted-foreground">Start TutIn to track course progress.</p>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => void loadServerCourses()}
                className="h-8 gap-1.5 text-xs"
              >
                <RefreshCw className="size-3.5" /> Retry
              </Button>
            </div>
          ) : selectedCourse ? (
            <SidePanelPlaylistTab
              course={selectedCourse}
              onCourseUpdated={(updated) =>
                setCourses((prev) => prev.map((c) => (c.id === updated.id ? updated : c)))
              }
              isVisible={activeTab === "playlist"}
            />
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
              <p className="text-xs text-muted-foreground">
                Link or add this page to a TutIn course to track lessons.
              </p>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => setCourseMenuOpen(true)}
                  className="h-8 gap-1.5 text-xs"
                >
                  <Link2 className="size-3.5" /> Link course
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={handleOpenAddCourse}
                  className="h-8 gap-1.5 text-xs"
                >
                  <Plus className="size-3.5" /> Add course
                </Button>
              </div>
            </div>
          )}
        </div>

        <div
          role="tabpanel"
          aria-hidden={activeTab !== "notes"}
          className={cn("h-full", activeTab !== "notes" && "hidden")}
        >
          {serverOnline === false ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
              <p className="text-xs text-muted-foreground">
                Start TutIn to sync notes with your Canvas.
              </p>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => void loadServerCourses()}
                className="h-8 gap-1.5 text-xs"
              >
                <RefreshCw className="size-3.5" /> Retry
              </Button>
            </div>
          ) : selectedCourse ? (
            <SidePanelNotesTab
              course={selectedCourse}
              tabId={tabMeta.tabId}
              tabMeta={tabMeta}
              videoState={videoState}
              settings={settings}
              pendingScreenshot={pendingScreenshot}
              onClearPendingScreenshot={() => setPendingScreenshot(null)}
              onUpdateSettings={updateSettingsPatch}
            />
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
              <p className="text-xs text-muted-foreground">
                Link or add this page to a TutIn course to take synced notes.
              </p>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => setCourseMenuOpen(true)}
                  className="h-8 gap-1.5 text-xs"
                >
                  <Link2 className="size-3.5" /> Link course
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={handleOpenAddCourse}
                  className="h-8 gap-1.5 text-xs"
                >
                  <Plus className="size-3.5" /> Add course
                </Button>
              </div>
            </div>
          )}
        </div>

        <div
          role="tabpanel"
          aria-hidden={activeTab !== "transcript"}
          className={cn("h-full", activeTab !== "transcript" && "hidden")}
        >
          <SidePanelTranscriptTab
            tabId={tabMeta.tabId}
            transcriptState={transcriptState}
            videoState={videoState}
            debugReports={debugReports}
            onRefreshDebug={() => {
              if (!tabMeta.tabId) return;
              setDebugReports([]);
              void requestTabTranscriptDebug(tabMeta.tabId);
            }}
            isVisible={activeTab === "transcript"}
          />
        </div>
      </div>
    </div>
  );
}
