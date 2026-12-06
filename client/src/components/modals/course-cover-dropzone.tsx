import { useRef, useState } from "react";
import { Trash2, Upload } from "lucide-react";
import { toast } from "sonner";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { apiUrl } from "@/lib/api";
import { compressImageFileToBlob } from "@/lib/media-store";
import { cn } from "@/lib/utils";

export interface CourseCoverDropzoneProps {
  thumbnailUrl: string | null;
  alt?: string | undefined;
  onChange: (dataUrl: string | null) => void;
  disabled?: boolean | undefined;
  className?: string | undefined;
}

export function CourseCoverDropzone({
  thumbnailUrl,
  alt = "Course cover",
  onChange,
  disabled = false,
  className,
}: CourseCoverDropzoneProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragCounterRef = useRef(0);
  const [isDragging, setIsDragging] = useState(false);

  const resolvedSrc = thumbnailUrl
    ? thumbnailUrl.startsWith("/api/")
      ? apiUrl(thumbnailUrl)
      : thumbnailUrl
    : null;

  const processFile = async (file: File | undefined) => {
    if (!file || disabled) return;
    if (!file.type.startsWith("image/")) {
      toast.error("Please drop an image file");
      return;
    }

    try {
      const compressed = await compressImageFileToBlob(file, 800, 0.82);
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result === "string") resolve(reader.result);
          else reject(new Error("Failed to read image"));
        };
        reader.onerror = () => reject(new Error("Failed to read image"));
        reader.readAsDataURL(compressed);
      });
      onChange(dataUrl);
    } catch {
      toast.error("Failed to load image");
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    void processFile(file);
  };

  const handleDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    if (disabled) return;
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current += 1;
    if (!isDragging) setIsDragging(true);
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (disabled) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "copy";
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (disabled) return;
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
    if (dragCounterRef.current === 0) setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    if (disabled) return;
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current = 0;
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    void processFile(file);
  };

  const openPicker = () => {
    if (!disabled) fileInputRef.current?.click();
  };

  return (
    <div
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      role={resolvedSrc ? undefined : "button"}
      tabIndex={resolvedSrc ? undefined : disabled ? -1 : 0}
      aria-label={resolvedSrc ? undefined : "Upload cover image"}
      onClick={resolvedSrc ? undefined : openPicker}
      onKeyDown={
        resolvedSrc
          ? undefined
          : (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                openPicker();
              }
            }
      }
      className={cn(
        "group relative aspect-video w-full overflow-hidden rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        resolvedSrc
          ? "bg-secondary shadow-card"
          : "flex cursor-pointer flex-col items-center justify-center gap-1.5 border border-dashed border-border bg-secondary/75 text-muted-foreground hover:border-foreground/30 hover:bg-secondary",
        isDragging &&
          (resolvedSrc
            ? "ring-2 ring-ring"
            : "border-foreground/60 bg-accent/60 text-foreground ring-2 ring-ring/40"),
        disabled && "pointer-events-none opacity-60",
        className,
      )}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        onChange={handleFileChange}
        disabled={disabled}
        className="sr-only"
      />

      {resolvedSrc ? (
        <>
          <img
            src={resolvedSrc}
            alt={alt}
            draggable={false}
            className="size-full select-none object-cover"
          />
          <div
            className={cn(
              "absolute inset-0 flex items-center justify-center bg-black/45 transition-opacity duration-200",
              isDragging
                ? "opacity-100"
                : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100",
            )}
          >
            <Tooltip delayDuration={150}>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={openPicker}
                  disabled={disabled}
                  aria-label="Replace cover"
                  className="flex size-10 items-center justify-center rounded-full bg-card/85 text-foreground shadow-card transition-all hover:scale-105 hover:bg-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <Upload className="size-4" />
                </button>
              </TooltipTrigger>
              <TooltipContent
                side="bottom"
                sideOffset={6}
                className="rounded-md bg-popover px-2.5 py-1.5 text-xs text-popover-foreground shadow-workspace"
              >
                Replace cover
              </TooltipContent>
            </Tooltip>

            <Tooltip delayDuration={150}>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onChange(null);
                  }}
                  disabled={disabled}
                  aria-label="Remove cover"
                  className="absolute right-2 top-2 flex size-7 items-center justify-center rounded-md bg-card/85 text-destructive shadow-card transition-colors hover:bg-destructive hover:text-destructive-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <Trash2 className="size-3.5" />
                </button>
              </TooltipTrigger>
              <TooltipContent
                side="left"
                sideOffset={6}
                className="rounded-md bg-popover px-2.5 py-1.5 text-xs text-popover-foreground shadow-workspace"
              >
                Remove cover
              </TooltipContent>
            </Tooltip>
          </div>
        </>
      ) : (
        <>
          <Upload className="size-5 shrink-0" />
          <span className="text-xs font-medium">
            {isDragging ? "Drop image" : "Drop cover"}
          </span>
        </>
      )}
    </div>
  );
}
