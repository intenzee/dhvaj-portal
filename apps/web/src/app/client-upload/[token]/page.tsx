'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'next/navigation';
import { apiFetch, ApiError } from '@/lib/api';
import { formatDate } from '@/lib/format';

interface UploadLinkInfo {
  valid: boolean;
  requestedInfo: string | null;
  outstandingItems: string | null;
  entityName: string | null;
  engagementCode: string | null;
  expiresAt: string | null;
  uploadsRemaining: number | null;
  maxFileBytes?: number | null;
}

function readFileBase64(file: File): Promise<{ base64: string; contentType: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the file.'));
    reader.onload = () => {
      const result = String(reader.result);
      resolve({
        base64: result.slice(result.indexOf(',') + 1),
        contentType: file.type || 'application/octet-stream',
      });
    };
    reader.readAsDataURL(file);
  });
}

const count = (n: number, thing: string): string => `${n} ${thing}${n === 1 ? '' : 's'}`;
const names = (files: File[]): string => files.map((f) => f.name).join(', ');
const megabytes = (bytes: number): string => `${Math.floor((bytes / 1048576) * 10) / 10} MB`;
const until = (iso: string): string =>
  `${formatDate(iso)}, ${new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}`;

/**
 * PUBLIC client upload page (no login). Reached via a tokenised magic link the
 * firm sends. Shows what's requested and lets the client upload files, which land
 * as client_shared documents on the right engagement. Nothing else is visible.
 */
export default function ClientUploadPage(): JSX.Element {
  const params = useParams<{ token: string }>();
  const token = params.token;
  const fileRef = useRef<HTMLInputElement>(null);
  const [info, setInfo] = useState<UploadLinkInfo | null>(null);
  const [loading, setLoading] = useState(true);
  // The portal answers 404 while client upload is switched off — not the link's fault.
  const [unavailable, setUnavailable] = useState(false);
  /** Chosen and not yet sent: a file leaves this list the moment it arrives. */
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(0);
  const [errors, setErrors] = useState<string[]>([]);

  const loadInfo = useCallback(async () => {
    try {
      const data = await apiFetch<UploadLinkInfo>(`/client-upload/${token}`);
      setInfo(data);
    } catch (err) {
      setUnavailable(err instanceof ApiError && err.status === 404);
      setInfo({
        valid: false,
        requestedInfo: null,
        outstandingItems: null,
        entityName: null,
        engagementCode: null,
        expiresAt: null,
        uploadsRemaining: null,
      });
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadInfo();
  }, [loadInfo]);

  const max = info?.maxFileBytes ?? null;
  const tooBig = files.filter((f) => max !== null && f.size > max);
  const ready = files.filter((f) => !tooBig.includes(f));
  const left = info?.uploadsRemaining ?? null;
  const tooMany = left !== null && ready.length > left;

  const upload = async (): Promise<void> => {
    if (ready.length === 0 || tooMany) return;
    setBusy(true);
    setSent(0);
    setErrors([]);
    let done = 0;
    const failed: string[] = [];
    try {
      for (const f of ready) {
        try {
          const { base64, contentType } = await readFileBase64(f);
          await apiFetch(`/client-upload/${token}`, {
            method: 'POST',
            body: { filename: f.name, contentType, contentBase64: base64 },
          });
        } catch (err) {
          const api = err instanceof ApiError;
          failed.push(
            `${f.name} was not uploaded. ${
              api ? err.message : 'Please check your connection and press Upload again.'
            }`,
          );
          // A refused file does not hold up the others; no connection, or too many at once, does.
          if (api && err.status !== 429) continue;
          break;
        }
        done += 1;
        // Sent files go, so pressing Upload again never sends one twice.
        setFiles((all) => all.filter((x) => x !== f));
      }
      setSent(done);
      setErrors(failed);
      if (fileRef.current) fileRef.current.value = '';
      // What is left on the link; if it cannot be read, the page stays as it is.
      if (done > 0) {
        await apiFetch<UploadLinkInfo>(`/client-upload/${token}`)
          .then(setInfo)
          .catch(() => undefined);
      }
    } finally {
      setBusy(false);
    }
  };

  const thanks = sent > 0 && (
    <div role="status" className="rounded-lg bg-success-50 p-3 text-sm text-success-700">
      Uploaded {count(sent, 'file')}. Thank you.
    </div>
  );

  return (
    <main className="mx-auto flex min-h-screen max-w-xl flex-col justify-center px-4 py-10">
      <div className="rounded-2xl border border-line-strong bg-surface p-6 shadow-pop">
        <div className="mb-4">
          <h1 className="text-lg font-semibold text-ink">Secure document upload</h1>
          <p className="text-sm text-ink-muted">Dhvaj Chartered Accountants</p>
        </div>

        {loading && <p className="text-sm text-ink-muted">Loading…</p>}

        {!loading && info && !info.valid && unavailable && (
          <div className="rounded-lg bg-danger-50 p-4 text-sm text-danger-700">
            Uploading by link is not available right now. Please contact your engagement team.
          </div>
        )}

        {!loading && info && !info.valid && !unavailable && (
          <div className="space-y-4">
            {thanks}
            <div className="rounded-lg bg-danger-50 p-4 text-sm text-danger-700">
              This upload link is invalid or has expired. Please contact your engagement team for a
              new link.
            </div>
          </div>
        )}

        {!loading && info && info.valid && (
          <div className="space-y-4">
            <div className="break-words rounded-lg bg-surface-raised/60 p-4 text-sm">
              <p className="font-medium text-ink">
                {info.entityName ?? 'Your engagement'}
                {info.engagementCode ? ` · ${info.engagementCode}` : ''}
              </p>
              {info.requestedInfo && <p className="mt-1 text-ink">{info.requestedInfo}</p>}
              {info.outstandingItems && (
                <p className="mt-1 text-ink-muted">Outstanding: {info.outstandingItems}</p>
              )}
              <p className="mt-2 text-xs text-ink-muted">
                {[
                  info.expiresAt && `Link valid until ${until(info.expiresAt)}`,
                  left !== null && `${count(left, 'upload')} left`,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            </div>

            {left === 0 ? (
              <>
                {thanks}
                <p className="text-sm text-ink">
                  This link has no uploads left. If you have more to send, please ask your
                  engagement team for a new link.
                </p>
              </>
            ) : (
              <>
                <div>
                  <label htmlFor="files" className="mb-1 block text-sm font-medium text-ink">
                    Choose files
                  </label>
                  <input
                    id="files"
                    ref={fileRef}
                    type="file"
                    multiple
                    disabled={busy}
                    onChange={(e) => {
                      setFiles(Array.from(e.target.files ?? []));
                      setSent(0);
                      setErrors([]);
                    }}
                    className="w-full text-sm text-ink file:mr-3 file:rounded-md file:border-0 file:bg-primary-50 file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-primary-700 hover:file:bg-primary-100"
                  />
                  {max !== null && (
                    <p className="mt-1 text-xs text-ink-muted">Up to {megabytes(max)} each.</p>
                  )}
                </div>

                {thanks}
                {errors.length > 0 && (
                  <div
                    role="alert"
                    className="break-words rounded-lg bg-danger-50 p-3 text-sm text-danger-700"
                  >
                    {errors.map((e) => (
                      <p key={e}>{e}</p>
                    ))}
                    {ready.length > 0 && !busy && (
                      <p className="mt-1">Still to upload: {names(ready)}</p>
                    )}
                  </div>
                )}
                {max !== null && tooBig.length > 0 && (
                  <div
                    role="alert"
                    className="break-words rounded-lg bg-danger-50 p-3 text-sm text-danger-700"
                  >
                    Too big to upload: {names(tooBig)}. Each file can be up to {megabytes(max)};
                    please send a smaller copy.
                  </div>
                )}
                {tooMany && (
                  <div role="alert" className="rounded-lg bg-danger-50 p-3 text-sm text-danger-700">
                    This link can take only {count(left!, 'more file')}. Please choose fewer.
                  </div>
                )}

                <button
                  type="button"
                  disabled={ready.length === 0 || tooMany || busy}
                  onClick={() => void upload()}
                  className="w-full rounded-lg bg-primary-600 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-primary-700 disabled:cursor-not-allowed disabled:bg-primary-600/50"
                >
                  {busy
                    ? 'Uploading…'
                    : `Upload${ready.length > 0 ? ` ${count(ready.length, 'file')}` : ''}`}
                </button>
              </>
            )}

            <p className="text-center text-xs text-ink-muted">
              Files are transmitted securely to your engagement team. Do not share this link.
            </p>
          </div>
        )}
      </div>
    </main>
  );
}
