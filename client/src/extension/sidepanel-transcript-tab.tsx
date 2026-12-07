import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";

import { useTranscriptCopy } from "@/components/player/use-transcript-copy";
import { Button } from "@/components/ui/button";
import {
  selectTabTranscriptTrack,
  seekTabVideo,
  type TranscriptBridgeState,
  type TranscriptCueItem,
  type VideoPlayerState,
} from "@/extension/bridge";
import { formatTimestamp } from "@/lib/format";
import { cn } from "@/lib/utils";

interface SidePanelTranscriptTabProps {
  tabId: number | null;
  transcriptState: TranscriptBridgeState | null;
  videoState: VideoPlayerState | null;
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

export function SidePanelTranscriptTab({
  tabId,
  transcriptState,
  videoState,
  isVisible,
}: SidePanelTranscriptTabProps) {
  const [autoScroll, setAutoScroll] = useState(true);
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
    copiedIdx,
    isCopyDragging,
    isCopyDraggingRef,
    startCopyDrag,
    copySingleCue,
  } = useTranscriptCopy(cues, listRef, isVisible);

  const activeIndex = useMemo(() => findActiveCueIndex(cues, currentTime), [cues, currentTime]);

  useEffect(() => {
    if (!isVisible || !autoScroll || activeIndex < 0 || isCopyDraggingRef.current) return;
    activeCueRef.current?.scrollIntoView({
      block: "nearest",
      behavior: "smooth",
    });
  }, [activeIndex, autoScroll, isCopyDraggingRef, isVisible]);

  const handleTrackSelect = async (trackId: string) => {
    if (!tabId) return;
    await selectTabTranscriptTrack(tabId, trackId);
  };

  const handleCueSeek = async (cue: TranscriptCueItem) => {
    if (!tabId) return;
    setAutoScroll(true);
    await seekTabVideo(tabId, cue.start, false);
  };

  if (tracks.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center px-6 text-center">
        <p className="text-sm text-muted-foreground">No captions found on this page.</p>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <div className="border-b border-border/50 px-3 py-2.5">
        <div className="flex items-center gap-2">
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

          {!autoScroll && (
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
        </div>
      </div>

      {cues.length === 0 ? (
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
            const isJustCopied = !isCopyDragging && copiedIdx === index;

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
                      : isJustCopied
                        ? "text-chart-4 opacity-100"
                        : "text-muted-foreground opacity-0 hover:text-foreground group-hover:opacity-100 [@media(hover:none)]:opacity-100",
                  )}
                >
                  {isJustCopied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
