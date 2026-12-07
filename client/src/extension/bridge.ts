export interface ActiveTabMetadata {
  tabId: number | null;
  url: string;
  title: string;
  ogImage: string;
}

export interface VideoPlayerState {
  hasVideo: boolean;
  speed: number;
  paused: boolean;
  currentTime: number;
  duration: number;
  hostname: string;
  pageUrl: string;
  title: string;
}

export interface TranscriptCueItem {
  start: number;
  end: number;
  text: string;
}

export interface TranscriptTrackItem {
  id: string;
  label: string;
  lang: string;
  source: string;
  loaded: boolean;
  cues: TranscriptCueItem[];
}

export interface TranscriptBridgeState {
  tracks: TranscriptTrackItem[];
  selectedTrackId: string | null;
}

export interface SubtitleDebugVideoInfo {
  index: number;
  isActive: boolean;
  paused: boolean;
  ended: boolean;
  readyState: number;
  videoWidth: number;
  videoHeight: number;
  src: string;
  textTracks: {
    kind: string;
    label: string;
    language: string;
    mode: string;
    cuesCount: number;
  }[];
  trackElements: {
    kind: string;
    srclang: string;
    label: string;
    src: string;
  }[];
}

export interface SubtitleDebugTrackInfo {
  id: string;
  label: string;
  lang: string;
  source: string;
  loaded: boolean;
  cuesCount: number;
}

export interface SubtitleDebugEventInfo {
  ts: number;
  kind: string;
  status: string;
  httpStatus?: number | undefined;
  url?: string | undefined;
  contentType?: string | undefined;
  bytes?: number | undefined;
  cuesCount?: number | undefined;
  links?: string[] | undefined;
  preview?: string | undefined;
}

export interface SubtitleDebugFrameReport {
  frameId: number;
  frameUrl: string;
  isTopFrame: boolean;
  timestamp: number;
  selectedTrackId: string | null;
  videos: SubtitleDebugVideoInfo[];
  tracks: SubtitleDebugTrackInfo[];
  events: SubtitleDebugEventInfo[];
}

export interface ExtensionSettingsState {
  smartPauseEnabled: boolean;
  smartPauseDelay: number;
  notesSortOrder: "asc" | "desc";
  externalNoteGroupMode: "day" | "general";
  tutinServerUrl: string;
  tutinWebUrl: string;
  siteCourseBindings: Record<string, string>;
}

const DEFAULT_EXT_SETTINGS: ExtensionSettingsState = {
  smartPauseEnabled: true,
  smartPauseDelay: 4,
  notesSortOrder: "desc",
  externalNoteGroupMode: "day",
  tutinServerUrl: "http://127.0.0.1:9474",
  tutinWebUrl: "http://localhost:5173",
  siteCourseBindings: {},
};

function getChrome() {
  return typeof window !== "undefined" ? window.chrome : undefined;
}

export function getActiveTab(): Promise<ChromeExtensionApi.Tab | null> {
  return new Promise((resolve) => {
    const ch = getChrome();
    if (!ch?.tabs?.query) {
      resolve(null);
      return;
    }
    ch.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      resolve(tabs[0] ?? null);
    });
  });
}

export function sendMessageToTab<T extends Record<string, unknown>>(
  tabId: number,
  payload: Record<string, unknown>,
): Promise<T | null> {
  return new Promise((resolve) => {
    const ch = getChrome();
    if (!ch?.tabs?.sendMessage) {
      resolve(null);
      return;
    }
    ch.tabs.sendMessage(tabId, payload, (resp) => {
      if (ch.runtime?.lastError) {
        resolve(null);
        return;
      }
      resolve((resp as T | undefined) ?? null);
    });
  });
}

export async function fetchActiveTabMetadata(
  tab: ChromeExtensionApi.Tab | null,
): Promise<ActiveTabMetadata> {
  if (!tab?.id) {
    return { tabId: null, url: "", title: "", ogImage: "" };
  }
  const resp = await sendMessageToTab<{ url?: string; title?: string; ogImage?: string }>(tab.id, {
    type: "GET_PAGE_METADATA",
  });
  return {
    tabId: tab.id,
    url: (typeof resp?.url === "string" && resp.url) || tab.url || "",
    title: (typeof resp?.title === "string" && resp.title) || tab.title || "",
    ogImage: typeof resp?.ogImage === "string" ? resp.ogImage : "",
  };
}

export async function fetchTabVideoState(tabId: number): Promise<VideoPlayerState | null> {
  const resp = await sendMessageToTab<Record<string, unknown>>(tabId, {
    type: "GET_VIDEO_STATE",
  });
  if (!resp || resp["hasVideo"] !== true) return null;
  return {
    hasVideo: true,
    speed: typeof resp["speed"] === "number" ? resp["speed"] : 1,
    paused: Boolean(resp["paused"]),
    currentTime: typeof resp["currentTime"] === "number" ? resp["currentTime"] : 0,
    duration: typeof resp["duration"] === "number" ? resp["duration"] : 0,
    hostname: typeof resp["hostname"] === "string" ? resp["hostname"] : "",
    pageUrl: typeof resp["pageUrl"] === "string" ? resp["pageUrl"] : "",
    title: typeof resp["title"] === "string" ? resp["title"] : "",
  };
}

export async function seekTabVideo(
  tabId: number,
  timeSeconds: number,
  playIfPaused = false,
): Promise<boolean> {
  const resp = await sendMessageToTab<{ success?: boolean }>(tabId, {
    type: "SEEK_VIDEO",
    time: timeSeconds,
    playIfPaused,
  });
  return Boolean(resp?.success);
}

export async function setTabVideoPlayback(
  tabId: number,
  action: "pause" | "resume" | "play",
): Promise<boolean> {
  const resp = await sendMessageToTab<{ success?: boolean }>(tabId, {
    type: "SET_VIDEO_PLAYBACK",
    action,
  });
  return Boolean(resp?.success);
}

export async function captureTabScreenshotForNote(tabId: number): Promise<{
  dataUrl: string;
  currentTime: number;
  pageUrl: string;
  title: string;
} | null> {
  const resp = await sendMessageToTab<Record<string, unknown>>(tabId, {
    type: "CAPTURE_SCREENSHOT",
    silentToast: true,
  });
  if (!resp || resp["success"] !== true || typeof resp["dataUrl"] !== "string") {
    return null;
  }
  return {
    dataUrl: resp["dataUrl"],
    currentTime: typeof resp["currentTime"] === "number" ? resp["currentTime"] : 0,
    pageUrl: typeof resp["pageUrl"] === "string" ? resp["pageUrl"] : "",
    title: typeof resp["title"] === "string" ? resp["title"] : "",
  };
}

export async function fetchTabTranscriptState(
  tabId: number,
): Promise<TranscriptBridgeState | null> {
  const resp = await sendMessageToTab<Record<string, unknown>>(tabId, {
    type: "GET_TRANSCRIPT_STATE",
  });
  if (!resp) return null;
  return {
    tracks: Array.isArray(resp["tracks"]) ? (resp["tracks"] as TranscriptTrackItem[]) : [],
    selectedTrackId: typeof resp["selectedTrackId"] === "string" ? resp["selectedTrackId"] : null,
  };
}

export async function selectTabTranscriptTrack(tabId: number, trackId: string): Promise<boolean> {
  const resp = await sendMessageToTab<{ success?: boolean }>(tabId, {
    type: "SELECT_TRANSCRIPT_TRACK",
    trackId,
  });
  return Boolean(resp?.success);
}

export function requestTabTranscriptDebug(tabId: number): Promise<boolean> {
  return new Promise((resolve) => {
    const ch = getChrome();
    if (!ch?.runtime?.sendMessage) {
      resolve(false);
      return;
    }
    ch.runtime.sendMessage({ type: "REQUEST_TRANSCRIPT_DEBUG", tabId }, (resp) => {
      if (ch.runtime?.lastError) {
        resolve(false);
        return;
      }
      resolve(Boolean((resp as { success?: boolean } | undefined)?.success));
    });
  });
}

export function navigateTabUrl(tabId: number, url: string): void {
  const ch = getChrome();
  ch?.tabs?.update(tabId, { url });
}

export function openBrowserTab(url: string): void {
  const ch = getChrome();
  if (ch?.tabs?.create) {
    ch.tabs.create({ url });
  } else {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

export function loadExtensionSettings(): Promise<ExtensionSettingsState> {
  return new Promise((resolve) => {
    const ch = getChrome();
    const area = ch?.storage?.sync || ch?.storage?.local;
    if (!area) {
      resolve({ ...DEFAULT_EXT_SETTINGS });
      return;
    }
    area.get(null, (items) => {
      const bindings = items["siteCourseBindings"];
      resolve({
        smartPauseEnabled:
          items["smartPauseEnabled"] !== undefined
            ? Boolean(items["smartPauseEnabled"])
            : DEFAULT_EXT_SETTINGS.smartPauseEnabled,
        smartPauseDelay:
          typeof items["smartPauseDelay"] === "number" && items["smartPauseDelay"] >= 1
            ? items["smartPauseDelay"]
            : DEFAULT_EXT_SETTINGS.smartPauseDelay,
        notesSortOrder:
          items["notesSortOrder"] === "asc" || items["notesSortOrder"] === "desc"
            ? items["notesSortOrder"]
            : DEFAULT_EXT_SETTINGS.notesSortOrder,
        externalNoteGroupMode:
          items["externalNoteGroupMode"] === "general" || items["externalNoteGroupMode"] === "day"
            ? items["externalNoteGroupMode"]
            : DEFAULT_EXT_SETTINGS.externalNoteGroupMode,
        tutinServerUrl:
          typeof items["tutinServerUrl"] === "string" && items["tutinServerUrl"]
            ? items["tutinServerUrl"].replace(/\/+$/, "")
            : DEFAULT_EXT_SETTINGS.tutinServerUrl,
        tutinWebUrl:
          typeof items["tutinWebUrl"] === "string" && items["tutinWebUrl"]
            ? items["tutinWebUrl"].replace(/\/+$/, "")
            : DEFAULT_EXT_SETTINGS.tutinWebUrl,
        siteCourseBindings:
          bindings && typeof bindings === "object" && !Array.isArray(bindings)
            ? (bindings as Record<string, string>)
            : {},
      });
    });
  });
}

export function saveExtensionSettings(patch: Partial<ExtensionSettingsState>): Promise<void> {
  return new Promise((resolve) => {
    const ch = getChrome();
    const payload = patch as Record<string, unknown>;
    if (ch?.storage?.sync) {
      ch.storage.sync.set(payload, () => {
        ch.storage?.local?.set(payload, () => resolve());
      });
      return;
    }
    if (ch?.storage?.local) {
      ch.storage.local.set(payload, () => resolve());
      return;
    }
    resolve();
  });
}
