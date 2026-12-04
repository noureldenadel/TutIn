import type { ReactNode } from "react";
import { Info } from "lucide-react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { DubTrackMeta, SubtitleSource } from "@/lib/course-lessons";
import { getLanguageName } from "@/lib/languages";
import { cn } from "@/lib/utils";

export function formatGenerationDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0s";
  if (seconds < 60) {
    return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)}s`;
  }
  const mins = Math.floor(seconds / 60);
  const rem = Math.round(seconds % 60);
  return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
}

export interface TrackMetaRow {
  label: string;
  value: string;
  mono?: boolean | undefined;
}

export function buildSubtitleMetaRows(
  track: Pick<SubtitleSource, "origin" | "fileName" | "meta">,
): TrackMetaRow[] {
  const meta = track.meta;
  const rows: TrackMetaRow[] = [];
  if (typeof meta?.generationSeconds === "number") {
    rows.push({
      label: "Time",
      value: formatGenerationDuration(meta.generationSeconds),
      mono: true,
    });
  }
  rows.push({
    label: "Pipeline",
    value: meta?.pipeline || (track.origin === "generated" ? "AI generated" : "Uploaded"),
  });
  if (meta?.transcriptionModel) {
    rows.push({ label: "Transcript", value: meta.transcriptionModel });
  }
  if (meta?.translationModel) {
    rows.push({ label: "Translation", value: meta.translationModel });
  }
  if (meta?.sourceTrackFile && meta.sourceTrackFile !== track.fileName) {
    rows.push({ label: "Based on", value: meta.sourceTrackFile, mono: true });
  }
  if (track.fileName) {
    rows.push({ label: "File", value: track.fileName, mono: true });
  }
  return rows;
}

export function buildDubMetaRows(lang: string, meta?: DubTrackMeta | null): TrackMetaRow[] {
  const rows: TrackMetaRow[] = [];
  if (typeof meta?.generationSeconds === "number") {
    rows.push({
      label: "Time",
      value: formatGenerationDuration(meta.generationSeconds),
      mono: true,
    });
  }
  rows.push({
    label: "Pipeline",
    value: meta?.pipeline || "Dub",
  });
  if (meta?.transcriptionModel) {
    rows.push({ label: "Transcript", value: meta.transcriptionModel });
  }
  if (meta?.translationModel) {
    rows.push({ label: "Translation", value: meta.translationModel });
  }
  rows.push({
    label: "TTS",
    value:
      meta?.ttsModel ||
      (meta?.engine === "clone"
        ? "Coqui XTTS-v2"
        : `Edge-TTS (${meta?.voiceGender === "female" ? "Female" : "Male"})`),
  });
  rows.push({
    label: "Background",
    value:
      meta?.bgMode === "demucs"
        ? meta.backgroundModel
          ? `Music & SFX · ${meta.backgroundModel}`
          : "Music & SFX"
        : "Off",
  });
  if (meta?.sourceTranscriptFile) {
    rows.push({ label: "Based on", value: meta.sourceTranscriptFile, mono: true });
  } else {
    rows.push({ label: "Language", value: getLanguageName(lang) });
  }
  return rows;
}

export function TrackMetaTooltip({
  rows,
  title,
  side = "left",
  children,
}: {
  rows: TrackMetaRow[];
  title?: string | undefined;
  side?: "left" | "top" | "bottom" | "right" | undefined;
  children: ReactNode;
}) {
  if (rows.length === 0) return <>{children}</>;
  return (
    <Tooltip delayDuration={150}>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent
        side={side}
        sideOffset={8}
        className="w-64 max-w-[85vw] rounded-lg border border-border/50 bg-popover p-3 text-popover-foreground shadow-workspace"
      >
        {title && <p className="mb-2 text-[11px] font-semibold text-foreground">{title}</p>}
        <dl className="space-y-1.5 text-[11px] leading-snug">
          {rows.map((row) => (
            <div key={row.label} className="flex items-start justify-between gap-3">
              <dt className="shrink-0 text-muted-foreground">{row.label}</dt>
              <dd
                className={cn(
                  "min-w-0 text-right font-medium text-foreground break-words",
                  row.mono && "font-mono text-[10.5px] tabular-nums break-all",
                )}
              >
                {row.value}
              </dd>
            </div>
          ))}
        </dl>
      </TooltipContent>
    </Tooltip>
  );
}

export function TrackMetaInfoTooltip({
  rows,
  side = "left",
  compact = false,
}: {
  rows: TrackMetaRow[];
  side?: "left" | "top" | "bottom" | "right" | undefined;
  compact?: boolean | undefined;
}) {
  if (rows.length === 0) return null;
  return (
    <TrackMetaTooltip rows={rows} side={side}>
      <button
        type="button"
        aria-label="Track details"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        className={cn(
          "inline-flex shrink-0 items-center justify-center rounded-md text-muted-foreground/75 transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
          compact ? "p-1" : "size-8 rounded-lg bg-secondary/75 hover:bg-secondary",
        )}
      >
        <Info className="size-3.5" />
      </button>
    </TrackMetaTooltip>
  );
}
