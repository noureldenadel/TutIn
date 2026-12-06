import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { apiUrl } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { Course } from "@/lib/courses";

function getCourseCoverUrl(
  course: Pick<Course, "id"> & {
    thumbnailUrl?: string | null | undefined;
    thumbnailData?: string | null | undefined;
  },
): string | undefined {
  const raw = course.thumbnailUrl || course.thumbnailData;
  if (!raw || typeof raw !== "string") return undefined;
  return raw.startsWith("/api/") ? apiUrl(raw) : raw;
}

interface CourseThumbnailProps {
  course: Pick<Course, "id" | "title"> & Partial<Course>;
  className?: string;
}

export function CourseThumbnail({ course, className }: CourseThumbnailProps) {
  const coverUrl = useMemo(() => getCourseCoverUrl(course), [course]);

  const imgRef = useRef<HTMLImageElement>(null);
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const [erroredUrl, setErroredUrl] = useState<string | null>(null);

  const isLoaded = Boolean(coverUrl && loadedUrl === coverUrl);
  const isErrored = Boolean(coverUrl && erroredUrl === coverUrl);

  useLayoutEffect(() => {
    if (!coverUrl) return;
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth > 0) {
      setLoadedUrl(coverUrl);
    }
  }, [coverUrl]);

  if (coverUrl && !isErrored) {
    return (
      <div className={cn("relative size-full select-none overflow-hidden bg-muted", className)}>
        {!isLoaded && <Skeleton className="absolute inset-0 rounded-none" />}
        <img
          ref={imgRef}
          src={coverUrl}
          alt={course.title}
          draggable={false}
          loading="lazy"
          decoding="async"
          onLoad={() => setLoadedUrl(coverUrl)}
          onError={() => setErroredUrl(coverUrl)}
          className={cn(
            "size-full select-none object-cover transition-opacity duration-200",
            isLoaded ? "opacity-100" : "opacity-0",
          )}
        />
      </div>
    );
  }

  return <div className={cn("size-full select-none bg-secondary", className)} />;
}
