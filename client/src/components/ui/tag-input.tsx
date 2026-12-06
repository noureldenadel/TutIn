import { useRef, useState } from "react";
import { X } from "lucide-react";

import { cn } from "@/lib/utils";

export interface TagInputProps {
  id?: string | undefined;
  tags: string[];
  onChange: (nextTags: string[]) => void;
  maxTags?: number | undefined;
  placeholder?: string | undefined;
  disabled?: boolean | undefined;
  className?: string | undefined;
}

export function TagInput({
  id,
  tags,
  onChange,
  maxTags = 10,
  placeholder = "Type and press Enter",
  disabled = false,
  className,
}: TagInputProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [inputValue, setInputValue] = useState("");
  const [limitExceeded, setLimitExceeded] = useState(false);

  const isOverLimit = limitExceeded || (tags.length >= maxTags && inputValue.trim().length > 0);

  const commitRawValue = (raw: string) => {
    const parts = raw
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);

    if (parts.length === 0) {
      setInputValue("");
      setLimitExceeded(false);
      return;
    }

    const seen = new Set(tags.map((t) => t.toLowerCase()));
    const nextTags = [...tags];
    let hitLimit = false;
    const leftover: string[] = [];

    for (const part of parts) {
      const lower = part.toLowerCase();
      if (seen.has(lower)) continue;
      if (nextTags.length >= maxTags) {
        hitLimit = true;
        leftover.push(part);
        continue;
      }
      seen.add(lower);
      nextTags.push(part);
    }

    if (nextTags.length !== tags.length) {
      onChange(nextTags);
    }

    if (hitLimit) {
      setLimitExceeded(true);
      setInputValue(leftover.join(", "));
    } else {
      setLimitExceeded(false);
      setInputValue("");
    }
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const nextVal = e.target.value;
    if (nextVal.includes(",")) {
      const segments = nextVal.split(",");
      const trailing = segments.pop() ?? "";
      const head = segments.join(",");
      if (head.trim()) {
        const parts = head
          .split(",")
          .map((p) => p.trim())
          .filter(Boolean);
        const seen = new Set(tags.map((t) => t.toLowerCase()));
        const nextTags = [...tags];
        let hitLimit = false;
        const leftover: string[] = [];

        for (const part of parts) {
          const lower = part.toLowerCase();
          if (seen.has(lower)) continue;
          if (nextTags.length >= maxTags) {
            hitLimit = true;
            leftover.push(part);
            continue;
          }
          seen.add(lower);
          nextTags.push(part);
        }

        if (nextTags.length !== tags.length) {
          onChange(nextTags);
        }

        if (hitLimit) {
          setLimitExceeded(true);
          const remaining = [...leftover, trailing.trimStart()].filter(Boolean).join(", ");
          setInputValue(remaining);
          return;
        }
      }

      const trimmedTrailing = trailing.trimStart();
      setInputValue(trimmedTrailing);
      setLimitExceeded(tags.length >= maxTags && trimmedTrailing.trim().length > 0);
      return;
    }

    setInputValue(nextVal);
    if (nextVal.trim().length === 0) {
      setLimitExceeded(false);
    } else if (tags.length >= maxTags) {
      setLimitExceeded(true);
    } else {
      setLimitExceeded(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      commitRawValue(inputValue);
      return;
    }

    if (e.key === "Backspace" && inputValue === "" && tags.length > 0) {
      e.preventDefault();
      onChange(tags.slice(0, -1));
      setLimitExceeded(false);
    }
  };

  const handleBlur = () => {
    if (inputValue.trim() && tags.length < maxTags) {
      commitRawValue(inputValue);
    }
  };

  const handleRemoveTag = (e: React.MouseEvent<HTMLButtonElement>, index: number) => {
    e.stopPropagation();
    onChange(tags.filter((_, i) => i !== index));
    setLimitExceeded(false);
    inputRef.current?.focus();
  };

  return (
    <div>
      <div
        onClick={() => {
          if (!disabled) inputRef.current?.focus();
        }}
        className={cn(
          "flex min-h-10 w-full cursor-text flex-wrap items-center gap-1.5 rounded-lg bg-secondary/75 px-2 py-1.5 transition-colors",
          isOverLimit && "ring-1 ring-destructive",
          disabled && "pointer-events-none opacity-60",
          className,
        )}
      >
        {tags.map((tag, index) => (
          <span
            key={tag}
            className="inline-flex max-w-full items-center gap-1 rounded-md bg-foreground px-2.5 py-1 text-xs font-medium text-background dark:bg-accent dark:text-foreground"
          >
            <span className="truncate">{tag}</span>
            <button
              type="button"
              onClick={(e) => handleRemoveTag(e, index)}
              disabled={disabled}
              aria-label={`Remove ${tag}`}
              className="inline-flex size-3.5 shrink-0 items-center justify-center rounded-sm opacity-70 transition-opacity hover:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <X className="size-3" />
            </button>
          </span>
        ))}

        <input
          ref={inputRef}
          id={id}
          type="text"
          value={inputValue}
          onChange={handleInputChange}
          onKeyDown={handleKeyDown}
          onBlur={handleBlur}
          disabled={disabled}
          placeholder={tags.length === 0 ? placeholder : ""}
          aria-invalid={isOverLimit || undefined}
          className="min-w-[110px] flex-1 bg-transparent px-1 py-0.5 text-sm text-foreground outline-none placeholder:text-muted-foreground"
        />
      </div>

      {isOverLimit && (
        <p role="alert" className="mt-1.5 text-xs text-destructive">
          You can only add up to {maxTags}
        </p>
      )}
    </div>
  );
}
