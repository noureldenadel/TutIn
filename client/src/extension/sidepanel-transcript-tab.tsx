import { useEffect, useMemo, useRef, useState } from "react";
import { Bug, Copy, RefreshCw } from "lucide-react";
import { toast } from "sonner";

import { useTranscriptCopy } from "@/components/player/use-transcript-copy";
import { Button } from "@/components/ui/button";
import {
  selectTabTranscriptTrack,
  seekTabVideo,
  type SubtitleDebugFrameReport,
  type TranscriptBridgeState,
  type TranscriptCueItem,
  type VideoPlayerState,
} from "@/extension/bridge";
import { copyTextToClipboard } from "@/lib/clipboard";
import { formatTimestamp } from "@/lib/format";
import { cn } from "@/lib/utils";

interface SidePanelTranscriptTabProps {
  tabId: number | null;
  transcriptState: TranscriptBridgeState | null;
  videoState: VideoPlayerState | null;
  debugReports: SubtitleDebugFrameReport[];
  onRefreshDebug: () => void;
  isVisible: boolean;
}

function findActiveCueIndex(cues: TranscriptCueItem[], currentTime: number): number {
  for (let i = cues.length - 1; i >= 0; i--) {
    const cue = cues[i]!;
    const isLast = i === cues.length - 1;
    if (currentTime >= cue.start && (currentTime < cue.end || (isLast && currentTime <= cue.end))) {
      return i;
    }
  }
  return -1;
}

function formatDebugTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], {
      hour12: false,
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return "";
  }
}

export function SidePanelTranscriptTab({
  tabId,
  transcriptState,
  videoState,
  debugReports,
  onRefreshDebug,
  isVisible,
}: SidePanelTranscriptTabProps) {
  const [autoScroll, setAutoScroll] = useState(true);
  const [debugOpen, setDebugOpen] = useState(false);
  const listRef = useRef<HTMLOListElement>(null);
  const activeCueRef = useRef<HTMLLIElement>(null);

  const tracks = useMemo(() => transcriptState?.tracks ?? [], [transcriptState]);
  const selectedTrack = useMemo(() => {
    if (tracks.length === 0) return null;
    if (transcriptState?.selectedTrackId) {
      const exact = tracks.find((t) => t.id === transcriptState.selectedTrackId);
      if (exact) return exact;
    }
    return tracks[0] ?? null;
  }, [tracks, transcriptState?.selectedTrackId]);

  const cues = useMemo(() => selectedTrack?.cues ?? [], [selectedTrack]);
  const currentTime = videoState?.currentTime ?? 0;

  const {
    activeCopyRange,
    activeCopyEndIdx,
    isCopyDragging,
    isCopyDraggingRef,
    startCopyDrag,
    copySingleCue,
  } = useTranscriptCopy(cues, listRef, isVisible && !debugOpen);

  const activeIndex = useMemo(() => findActiveCueIndex(cues, currentTime), [cues, currentTime]);

  useEffect(() => {
    if (!isVisible || debugOpen || !autoScroll || activeIndex < 0 || isCopyDraggingRef.current) {
      return;
    }
    activeCueRef.current?.scrollIntoView({
      block: "nearest",
      behavior: "smooth",
    });
  }, [activeIndex, autoScroll, debugOpen, isCopyDraggingRef, isVisible]);

  useEffect(() => {
    if (debugOpen && isVisible && tabId) {
      onRefreshDebug();
    }
    // Intentionally trigger on open / tab switch without looping on callback identity
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debugOpen, isVisible, tabId]);

  const handleTrackSelect = async (trackId: string) => {
    if (!tabId) return;
    await selectTabTranscriptTrack(tabId, trackId);
  };

  const handleCueSeek = async (cue: TranscriptCueItem) => {
    if (!tabId) return;
    setAutoScroll(true);
    await seekTabVideo(tabId, cue.start, false);
  };

  const handleCopyDebugLog = async () => {
    try {
      await copyTextToClipboard(JSON.stringify(debugReports, null, 2));
      toast("Debug log copied");
    } catch {
      toast.error("Failed to copy debug log");
    }
  };

  return (
    <div className="flex h-full flex-col">
      <div className="border-b border-border/50 px-3 py-2.5">
        <div className="flex items-center gap-1.5">
          {tracks.length > 0 ? (
            <select
              aria-label="Caption track"
              value={selectedTrack?.id ?? ""}
              onChange={(e) => void handleTrackSelect(e.target.value)}
              className="h-8 min-w-0 flex-1 rounded-lg border border-border bg-card px-2.5 text-xs font-medium text-foreground focus-visible:outline-none"
            >
              {tracks.map((track) => (
                <option key={track.id} value={track.id}>
                  {track.label || track.lang || track.id}
                </option>
              ))}
            </select>
          ) : (
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
              No captions found
            </span>
          )}

          {tracks.length > 0 && !autoScroll && !debugOpen && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => setAutoScroll(true)}
              className="h-8 shrink-0 px-2.5 text-xs"
            >
              Sync
            </Button>
          )}

          <Button
            type="button"
            size="icon"
            variant={debugOpen ? "secondary" : "ghost"}
            onClick={() => setDebugOpen((prev) => !prev)}
            title="Subtitle debugger"
            aria-label="Subtitle debugger"
            aria-pressed={debugOpen}
            className="size-8 shrink-0 rounded-md text-muted-foreground hover:text-foreground"
          >
            <Bug className="size-4" />
          </Button>
        </div>
      </div>

      {debugOpen ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex items-center justify-between gap-2 border-b border-border/50 bg-secondary/35 px-3 py-2">
            <span className="text-[11px] font-semibold text-foreground">Subtitle debugger</span>
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={onRefreshDebug}
                className="h-7 gap-1 px-2 text-xs"
              >
                <RefreshCw className="size-3" /> Refresh
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={debugReports.length === 0}
                onClick={() => void handleCopyDebugLog()}
                className="h-7 gap-1 px-2 text-xs"
              >
                <Copy className="size-3" /> Copy log
              </Button>
            </div>
          </div>

          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3 custom-scrollbar-sm">
            {debugReports.length === 0 ? (
              <p className="py-8 text-center text-xs text-muted-foreground">
                Waiting for frame reports…
              </p>
            ) : (
              debugReports.map((report) => (
                <div
                  key={`${report.frameId}-${report.frameUrl}`}
                  className="space-y-2.5 rounded-lg bg-secondary/55 p-2.5 text-[11px]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="rounded-sm bg-card px-1.5 py-0.5 font-semibold text-foreground">
                      {report.isTopFrame ? "Top frame" : `Iframe #${report.frameId}`}
                    </span>
                    <span className="truncate font-mono text-[10px] text-muted-foreground">
                      {report.frameUrl}
                    </span>
                  </div>

                  {/* Videos in frame */}
                  <div className="space-y-1">
                    <p className="font-semibold text-muted-foreground">
                      Videos ({report.videos.length})
                    </p>
                    {report.videos.length === 0 ? (
                      <p className="text-muted-foreground">None</p>
                    ) : (
                      report.videos.map((v) => (
                        <div
                          key={v.index}
                          className="space-y-1 rounded-md bg-card/80 p-2 font-mono text-[10px]"
                        >
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-foreground">
                              #{v.index} {v.isActive ? "[active]" : ""}
                            </span>
                            <span className="text-muted-foreground">
                              {v.paused ? "paused" : "playing"} · r={v.readyState} · {v.videoWidth}×
                              {v.videoHeight}
                            </span>
                          </div>
                          {v.src && (
                            <p className="truncate text-muted-foreground" title={v.src}>
                              src: {v.src}
                            </p>
                          )}
                          <p className="text-muted-foreground">
                            textTracks: {v.textTracks.length} | &lt;track&gt; els:{" "}
                            {v.trackElements.length}
                          </p>
                          {v.textTracks.map((tt, idx) => (
                            <p key={idx} className="truncate text-foreground/85">
                              tt[{idx}]: {tt.kind} {tt.language || "-"} ({tt.label || "-"}) mode=
                              {tt.mode} cues={tt.cuesCount}
                            </p>
                          ))}
                          {v.trackElements.map((te, idx) => (
                            <p key={idx} className="truncate text-foreground/85" title={te.src}>
                              &lt;track&gt;[{idx}]: {te.kind} {te.srclang || "-"} → {te.src}
                            </p>
                          ))}
                        </div>
                      ))
                    )}
                  </div>

                  {/* Captured Tracks */}
                  <div className="space-y-1">
                    <p className="font-semibold text-muted-foreground">
                      Captured tracks ({report.tracks.length})
                    </p>
                    {report.tracks.length === 0 ? (
                      <p className="text-muted-foreground">None</p>
                    ) : (
                      <div className="space-y-1">
                        {report.tracks.map((t) => (
                          <div
                            key={t.id}
                            className="flex items-center justify-between gap-2 rounded-md bg-card/80 px-2 py-1 font-mono text-[10px]"
                          >
                            <span className="truncate text-foreground">
                              {t.id} ({t.source})
                            </span>
                            <span className="shrink-0 text-muted-foreground">
                              {t.cuesCount} cues
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Intercepted Events */}
                  <div className="space-y-1">
                    <p className="font-semibold text-muted-foreground">
                      Events ({report.events.length})
                    </p>
                    {report.events.length === 0 ? (
                      <p className="text-muted-foreground">No subtitle requests observed yet.</p>
                    ) : (
                      <div className="space-y-1.5">
                        {[...report.events].reverse().map((ev, idx) => (
                          <div
                            key={`${ev.ts}-${idx}`}
                            className="space-y-0.5 rounded-md bg-card/80 p-2 font-mono text-[10px]"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span
                                className={cn(
                                  "font-semibold",
                                  ev.status === "captured" || ev.status === "parsed"
                                    ? "text-chart-4"
                                    : ev.status.includes("error")
                                      ? "text-destructive"
                                      : "text-foreground",
                                )}
                              >
                                [{ev.kind}] {ev.status}
                                {ev.httpStatus ? ` (${ev.httpStatus})` : ""}
                                {ev.cuesCount !== undefined ? ` · ${ev.cuesCount} cues` : ""}
                              </span>
                              <span className="shrink-0 text-muted-foreground">
                                {formatDebugTime(ev.ts)}
                              </span>
                            </div>
                            {ev.url && <p className="break-all text-muted-foreground">{ev.url}</p>}
                            {ev.links && ev.links.length > 0 && (
                              <div className="space-y-0.5 pt-0.5">
                                <span className="text-foreground/80">Links found:</span>
                                {ev.links.map((link, lIdx) => (
                                  <p key={lIdx} className="break-all text-primary">
                                    {link}
                                  </p>
                                ))}
                              </div>
                            )}
                            {ev.preview && (
                              <p className="line-clamp-2 break-all text-muted-foreground/85">
                                {ev.preview}
                              </p>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      ) : tracks.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
          <p className="text-sm text-muted-foreground">No captions found on this page.</p>
        </div>
      ) : cues.length === 0 ? (
        <div className="flex-1 py-10 text-center text-xs text-muted-foreground">
          Loading captions…
        </div>
      ) : (
        <ol
          ref={listRef}
          onWheel={() => {
            if (autoScroll) setAutoScroll(false);
          }}
          className={cn(
            "relative min-h-0 flex-1 overflow-y-auto px-3 py-2.5 custom-scrollbar-sm",
            isCopyDragging ? "select-none" : "select-text",
          )}
        >
          {cues.map((cue, index) => {
            const isActive = index === activeIndex;
            const isInCopyRange =
              activeCopyRange !== null &&
              index >= activeCopyRange.start &&
              index <= activeCopyRange.end;
            const isRangeStart = activeCopyRange !== null && index === activeCopyRange.start;
            const isRangeEnd = activeCopyRange !== null && index === activeCopyRange.end;
            const isCopyHead = activeCopyEndIdx === index;

            return (
              <li
                key={`${cue.start}-${index}`}
                data-cue-idx={index}
                ref={isActive ? activeCueRef : undefined}
                className="group relative py-0.5"
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "pointer-events-none absolute inset-x-0 transition-colors duration-200",
                    isInCopyRange
                      ? cn(
                          "bg-primary/15 border-primary/30",
                          isRangeStart && isRangeEnd && "inset-y-0.5 rounded-lg border",
                          isRangeStart &&
                            !isRangeEnd &&
                            "top-0.5 bottom-0 rounded-t-lg border-x border-t",
                          !isRangeStart &&
                            isRangeEnd &&
                            "top-0 bottom-0.5 rounded-b-lg border-x border-b",
                          !isRangeStart && !isRangeEnd && "inset-y-0 rounded-none border-x",
                        )
                      : isActive
                        ? "inset-y-0.5 rounded-lg bg-primary-soft"
                        : cn(
                            "inset-y-0.5 rounded-lg",
                            !isCopyDragging && "group-hover:bg-secondary/60",
                          ),
                  )}
                />

                <div
                  onClick={() => {
                    if (window.getSelection()?.toString()) return;
                    void handleCueSeek(cue);
                  }}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      void handleCueSeek(cue);
                    }
                  }}
                  className="relative flex w-full cursor-pointer gap-2.5 ps-3 pe-7 py-2.5 text-start"
                >
                  <span
                    dir="ltr"
                    className={cn(
                      "mt-0.5 h-fit shrink-0 rounded bg-secondary px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-muted-foreground",
                      isActive && "bg-primary text-primary-foreground",
                    )}
                  >
                    {formatTimestamp(cue.start)}
                  </span>

                  <span
                    className={cn(
                      "min-w-0 flex-1 text-xs leading-relaxed text-muted-foreground break-words",
                      (isActive || isInCopyRange) && "text-foreground",
                    )}
                  >
                    {cue.text}
                  </span>
                </div>

                <button
                  type="button"
                  aria-label="Copy transcript line"
                  title="Copy or drag to select"
                  onPointerDown={(e) => startCopyDrag(index, e)}
                  onKeyDown={(e) => {
                    if (e.key === " " || e.key === "Enter") {
                      e.preventDefault();
                      copySingleCue(index);
                    }
                  }}
                  className={cn(
                    "absolute bottom-2 end-2 z-10 flex size-5 cursor-pointer touch-none items-center justify-center rounded-sm transition-opacity duration-150 focus-visible:opacity-100 focus-visible:outline-none",
                    isCopyDragging
                      ? isCopyHead
                        ? "text-primary opacity-100"
                        : "pointer-events-none opacity-0"
                      : "text-muted-foreground opacity-0 hover:text-foreground group-hover:opacity-100 [@media(hover:none)]:opacity-100",
                  )}
                >
                  <Copy className="size-3.5" />
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
