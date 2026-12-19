"use client";
import { useId, useState } from "react";
import { uploadFile } from "@/lib/upload";
import { useT } from "./Language";
import { Btn } from "./ui";

// One file picker with progress, retry and a preview. `capture` opens the rear camera on phones.
export function UploadField({
  label,
  hint,
  purpose,
  accept = "image/*",
  capture,
  value,
  previewUrl,
  onUploaded,
  error,
}) {
  const id = useId();
  const t = useT();
  const [state, setState] = useState({ progress: null, error: null, file: null });
  const start = async (file) => {
    if (!file) return;
    setState({ progress: 0, error: null, file });
    try {
      const r = await uploadFile(file, { purpose, onProgress: (p) => setState((s) => ({ ...s, progress: p })) });
      setState({ progress: null, error: null, file: null });
      onUploaded(r);
    } catch (e) {
      setState((s) => ({ ...s, progress: null, error: e.message }));
    }
  };
  const msgId = `${id}-msg`;
  return (
    <div className="space-y-2">
      <label htmlFor={id} className="label">
        {label}
      </label>
      <input
        id={id}
        type="file"
        accept={accept}
        capture={capture}
        className="block w-full text-[15px] file:mr-3 file:min-h-12 file:rounded-lg file:border-0 file:bg-forest file:px-4 file:font-bold file:text-white"
        aria-describedby={msgId}
        aria-invalid={error || state.error ? true : undefined}
        onChange={(e) => start(e.target.files?.[0])}
      />
      <div id={msgId} aria-live="polite" className="text-sm">
        {state.progress != null && (
          <span className="tabular">{t("common.upload.progress", { p: state.progress })}</span>
        )}
        {state.error && (
          <span className="field-error">
            {state.error}{" "}
            <Btn type="button" size="sm" variant="ghost" onClick={() => start(state.file)}>
              {t("common.upload.retry")}
            </Btn>
          </span>
        )}
        {!state.error &&
          state.progress == null &&
          (error ? (
            <span className="field-error">{error}</span>
          ) : value ? (
            <span className="font-semibold text-forest">{t("common.upload.done")}</span>
          ) : (
            hint && <span className="hint">{hint}</span>
          ))}
      </div>
      {previewUrl &&
        value &&
        (/\.pdf$/.test(value) ? (
          <a className="font-bold text-forest underline" href={previewUrl} target="_blank" rel="noreferrer">
            {t("common.upload.openPdf")}
          </a>
        ) : (
          /* private, cookie-authenticated file: the image optimiser cannot fetch it */ // eslint-disable-next-line @next/next/no-img-element
          <img src={previewUrl} alt="" className="max-h-48 rounded-lg border border-ivory-300" />
        ))}
    </div>
  );
}
