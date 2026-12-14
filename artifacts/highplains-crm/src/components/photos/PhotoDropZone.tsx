import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ImagePlus, AlertCircle } from "lucide-react";
import { cn } from "@/lib/utils";

export interface PhotoDropZoneProps {
  /** Allow selecting/dropping multiple files at once. Defaults to false (single photo slot). */
  multiple?: boolean;
  /** Disable interactions while locked or saving. */
  disabled?: boolean;
  /**
   * Called once per file. Report progress (0..100) via `onProgress`.
   * Throw an Error whose message is the user-facing server error if refused.
   */
  onUploadFile: (file: File, onProgress: (percent: number) => void) => Promise<void>;
  /** Optional custom helper hint below/beside the prompt. */
  hint?: string;
  /** Layout density: default (full drop box), compact (single-line bar), or inline (small pill target). */
  variant?: "default" | "compact" | "inline";
  /** Optional override for the prompt text in compact/inline variants. */
  label?: string;
  className?: string;
  testId?: string;
}

interface ActiveUpload {
  id: string;
  name: string;
  progress: number;
}

interface FileFailure {
  id: string;
  name: string;
  message: string;
}

/**
 * Shared photo upload drop zone (IC18 / SB5):
 * - Dashed click-or-drop target
 * - Plain file input with accept="image/*,.heic,.heif" and NO capture attribute
 * - No client-side HEIC conversion (server normalizes all formats)
 * - Per-file progress bar; refused files show the server message while others continue
 */
export function PhotoDropZone({
  multiple = false,
  disabled = false,
  onUploadFile,
  hint,
  variant = "default",
  label,
  className,
  testId = "photo-drop-zone",
}: PhotoDropZoneProps) {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const [uploads, setUploads] = useState<ActiveUpload[]>([]);
  const [errors, setErrors] = useState<FileFailure[]>([]);
  const seqRef = useRef(0);

  async function handleFiles(rawFiles: File[]) {
    if (disabled || !rawFiles.length) return;
    const files = multiple ? rawFiles : [rawFiles[0]];
    setErrors([]);

    const batch = files.map((file) => ({
      id: `upload-${++seqRef.current}`,
      file,
    }));

    setUploads((prev) => [
      ...prev,
      ...batch.map(({ id, file }) => ({ id, name: file.name, progress: 5 })),
    ]);

    for (const { id, file } of batch) {
      try {
        await onUploadFile(file, (percent) => {
          const clamped = Math.max(0, Math.min(100, Math.round(percent)));
          setUploads((prev) =>
            prev.map((u) => (u.id === id ? { ...u, progress: clamped } : u)),
          );
        });
      } catch (err) {
        const message =
          err instanceof Error && err.message.trim()
            ? err.message
            : t("photos.dropZone.uploadFailed");
        setErrors((prev) => [...prev, { id, name: file.name, message }]);
      } finally {
        setUploads((prev) => prev.filter((u) => u.id !== id));
      }
    }
  }

  const busy = uploads.length > 0;

  return (
    <div className={cn("space-y-2", className)} data-testid={testId}>
      <input
        ref={inputRef}
        type="file"
        hidden
        multiple={multiple}
        accept="image/*,.heic,.heif"
        disabled={disabled}
        onChange={(e) => {
          const files = Array.from(e.currentTarget.files ?? []);
          e.currentTarget.value = "";
          void handleFiles(files);
        }}
        data-testid={`${testId}-input`}
      />
      <button
        type="button"
        disabled={disabled}
        aria-busy={busy || undefined}
        onClick={() => inputRef.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          if (!disabled) setDragOver(true);
        }}
        onDragEnter={(e) => {
          e.preventDefault();
          if (!disabled) setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          if (!disabled) {
            void handleFiles(Array.from(e.dataTransfer.files ?? []));
          }
        }}
        className={cn(
          variant === "inline"
            ? "inline-flex items-center gap-1.5 rounded-md border border-dashed px-2.5 py-1 text-xs text-muted-foreground transition-colors disabled:cursor-not-allowed disabled:opacity-60"
            : variant === "compact"
              ? "flex w-full items-center gap-2 rounded-md border border-dashed px-3 py-1.5 text-xs text-muted-foreground transition-colors disabled:cursor-not-allowed disabled:opacity-60"
              : "flex w-full flex-col items-center justify-center gap-1 rounded-md border-2 border-dashed px-4 py-5 text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-60",
          dragOver && !disabled
            ? "border-primary bg-primary/10"
            : "border-muted-foreground/30 bg-muted/20 hover:border-primary/60",
        )}
        data-testid={`${testId}-button`}
      >
        {variant === "inline" ? (
          <>
            <ImagePlus aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <span>{label ?? t("photos.dropZone.chooseFile")}</span>
          </>
        ) : variant === "compact" ? (
          <>
            <ImagePlus aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">
              {label ?? t("snow.photos.dropShort")}{" "}
              <strong className="font-semibold text-foreground underline underline-offset-2">
                {t("photos.dropZone.chooseFile")}
              </strong>
            </span>
            <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">
              {hint ?? t("snow.photos.optionalHint")}
            </span>
          </>
        ) : (
          <>
            <ImagePlus aria-hidden className="h-5 w-5 text-muted-foreground" />
            <span>
              {t("photos.dropZone.dropHere")}{" "}
              <strong className="font-semibold text-foreground underline underline-offset-2">
                {t("photos.dropZone.chooseFile")}
              </strong>
            </span>
            <span className="text-xs text-muted-foreground">
              {hint ?? t("photos.dropZone.hint")}
            </span>
          </>
        )}
      </button>

      {uploads.length > 0 && (
        <ul className="space-y-1.5" data-testid={`${testId}-progress-list`}>
          {uploads.map((u) => (
            <li
              key={u.id}
              className="rounded-md border bg-muted/30 px-3 py-1.5 text-xs"
              data-testid={`${testId}-progress-item`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-medium">{u.name}</span>
                <span className="shrink-0 tabular-nums text-muted-foreground">
                  {u.progress}%
                </span>
              </div>
              <div
                className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-muted"
                role="progressbar"
                aria-valuenow={u.progress}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label={u.name}
              >
                <div
                  className="h-full bg-primary transition-all duration-150"
                  style={{ width: `${u.progress}%` }}
                />
              </div>
            </li>
          ))}
        </ul>
      )}

      {errors.length > 0 && (
        <ul
          className="space-y-1"
          role="alert"
          data-testid={`${testId}-errors`}
        >
          {errors.map((err) => (
            <li
              key={err.id}
              className="flex items-start gap-1.5 rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-1.5 text-xs text-destructive"
              data-testid={`${testId}-error`}
            >
              <AlertCircle aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                <span className="font-medium">{err.name}:</span> {err.message}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
