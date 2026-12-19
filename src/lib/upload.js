// File upload with progress. XHR gives upload progress; responses that are not JSON (a proxy
// error page, a timeout) still produce a readable message. Resolves to { key, type }.
export function uploadFile(file, { purpose = "donation_photo", onProgress = () => {} } = {}) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api/uploads?purpose=${encodeURIComponent(purpose)}`);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100));
    xhr.onerror = () => reject(new Error("Upload failed: check your connection and retry."));
    xhr.onload = () => {
      let body = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        /* not JSON */
      }
      if (xhr.status >= 200 && xhr.status < 300 && body?.key) resolve(body);
      else reject(new Error(body?.error?.message || `Upload failed (${xhr.status || "no response"}). Please retry.`));
    };
    const fd = new FormData();
    fd.append("file", file);
    xhr.send(fd);
  });
}
