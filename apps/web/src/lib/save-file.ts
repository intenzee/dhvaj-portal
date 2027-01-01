import { isStandalone, isIos } from './install';

/** A blob URL is kept this long: iPhones read it only after the click has returned. */
const KEEP_URL_MS = 60_000;

function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), KEEP_URL_MS);
}

/**
 * Hands a file to the person. Browsers and Android download it. The installed
 * app on an iPhone has no downloads list, so there the share sheet opens (Save
 * to Files, WhatsApp, Mail…); if iOS refuses it, the file downloads instead.
 */
export async function saveOrShare(blob: Blob, name: string): Promise<void> {
  if (isIos() && isStandalone() && typeof navigator.canShare === 'function') {
    const file = new File([blob], name, { type: blob.type || 'application/octet-stream' });
    if (navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file] });
        return;
      } catch (err) {
        // The person closed the sheet: they chose not to keep it.
        if (err instanceof DOMException && err.name === 'AbortError') return;
      }
    }
  }
  download(blob, name);
}
