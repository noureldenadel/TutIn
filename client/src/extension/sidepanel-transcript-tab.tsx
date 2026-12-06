import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Copy, Plus } from "lucide-react";
import { toast } from "sonner";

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
  onAddCueToNote: (cue: TranscriptCueItem) => void;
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
  onAddCueToNote,
  isVisible,
}: SidePanelTranscriptTabProps) {
  const [autoScroll, setAutoScroll] = useState(true);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const activeCueRef = useRef<HTMLDivElement>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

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

  const activeIndex = useMemo(() => findActiveCueIndex(cues, currentTime), [cues, currentTime]);

  useEffect(() => {
    if (!isVisible || !autoScroll || activeIndex < 0) return;
    activeCueRef.current?.scrollIntoView({
      block: "nearest",
      behavior: "smooth",
    });
  }, [activeIndex, autoScroll, isVisible]);

  const handleTrackSelect = async (trackId: string) => {
    if (!tabId) return;
    await selectTabTranscriptTrack(tabId, trackId);
  };

  const handleCueSeek = async (cue: TranscriptCueItem) => {
    if (!tabId) return;
    setAutoScroll(true);
    await seekTabVideo(tabId, cue.start, false);
  };

  const handleCopyCue = async (cue: TranscriptCueItem, idx: number) => {
    try {
      await navigator.clipboard.writeText(cue.text);
      setCopiedIdx(idx);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedIdx(null), 1500);
    } catch {
      toast.error("Failed to copy text");
    }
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

      <div
        ref={listRef}
        onWheel={() => {
          if (autoScroll) setAutoScroll(false);
        }}
        className="min-h-0 flex-1 space-y-1 overflow-y-auto px-3 py-2.5 custom-scrollbar-sm"
      >
        {cues.length === 0 ? (
          <div className="py-10 text-center text-xs text-muted-foreground">Loading captions…</div>
        ) : (
          cues.map((cue, index) => {
            const isActive = index === activeIndex;
            const isCopied = copiedIdx === index;
            return (
              <div
                key={`${cue.start}-${index}`}
                ref={isActive ? activeCueRef : undefined}
                onClick={() => void handleCueSeek(cue)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    void handleCueSeek(cue);
                  }
                }}
                className={cn(
                  "group flex cursor-pointer items-start gap-2 rounded-lg px-2.5 py-2 text-left transition-colors",
                  isActive
                    ? "bg-primary-soft text-foreground"
                    : "hover:bg-secondary/75 text-foreground/90",
                )}
              >
                <span
                  className={cn(
                    "mt-0.5 shrink-0 font-mono text-[11px] font-medium tabular-nums",
                    isActive ? "text-primary" : "text-muted-foreground",
                  )}
                >
                  {formatTimestamp(cue.start)}
                </span>

                <p className="min-w-0 flex-1 text-xs leading-relaxed break-words">{cue.text}</p>

                <div
                  className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    title="Copy line"
                    aria-label="Copy line"
                    onClick={() => void handleCopyCue(cue, index)}
                    className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
                  >
                    {isCopied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                  </button>
                  <button
                    type="button"
                    title="Add to note"
                    aria-label="Add to note"
                    onClick={() => onAddCueToNote(cue)}
                    className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
                  >
                    <Plus className="size-3.5" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
