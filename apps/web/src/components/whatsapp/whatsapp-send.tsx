'use client';

import { useState } from 'react';
import { Copy, MessageCircle } from 'lucide-react';
import { whatsappLinkFor, whatsappUrl, type SetWhatsappNumberResult } from '@hsdg/contracts';
import { apiFetch, ApiError } from '@/lib/api';
import { useToast } from '@/lib/toast';
import { Button } from '@/components/ui';
import { Modal } from '@/components/modal';

/**
 * AU-04 — WhatsApp without the Business API: the person's own WhatsApp opens
 * on the client's chat with the message pasted, and they press send. A
 * computer gets WhatsApp Web; a phone gets the app (wa.me).
 */

/** Whether this browser is a phone or tablet, where wa.me opens the app. */
export function onPhone(
  ua: string = typeof navigator === 'undefined' ? '' : navigator.userAgent,
): boolean {
  return /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
}

/** The link to open for a wa.me URL on this device. */
export function whatsappHref(waUrl: string): string {
  return whatsappLinkFor(waUrl, onPhone());
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** "Copy text": the message to the clipboard, with a toast either way. */
export function CopyTextButton({ text, label }: { text: string; label?: string }): JSX.Element {
  const toast = useToast();
  return (
    <Button
      size="sm"
      variant="ghost"
      aria-label={label}
      onClick={() =>
        void copyText(text).then((ok) =>
          toast(ok ? 'Copied.' : 'Select the text and copy it.', ok ? 'success' : 'error'),
        )
      }
    >
      <Copy className="h-4 w-4" /> Copy text
    </Button>
  );
}

/** "Open WhatsApp": the chat with the message filled in, in a new tab (the app on a phone). */
export function OpenWhatsApp({ url, label }: { url: string; label?: string }): JSX.Element {
  return (
    <a
      href={whatsappHref(url)}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={label}
      className="inline-flex items-center gap-1.5 rounded-md bg-success-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-success-700"
    >
      <MessageCircle className="h-4 w-4" /> Open WhatsApp
    </a>
  );
}

/**
 * The client has no number WhatsApp can use: the message to copy and paste
 * by hand, and a box to add the number — saved on the client, after which
 * "Open WhatsApp" opens the chat with the message.
 */
export function AddWhatsappNumber({
  open,
  onClose,
  entityId,
  client,
  text,
}: {
  open: boolean;
  onClose: () => void;
  entityId?: string;
  client: string;
  text: string;
}): JSX.Element {
  const toast = useToast();
  const [phone, setPhone] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const save = async (): Promise<void> => {
    if (!entityId) return;
    setSaving(true);
    setError(null);
    try {
      const r = await apiFetch<SetWhatsappNumberResult>(`/entities/${entityId}/whatsapp-number`, {
        method: 'PUT',
        body: { phone },
      });
      setSaved(r.phone);
      toast('Number saved on the client.', 'success');
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not save the number.');
    } finally {
      setSaving(false);
    }
  };
  const url = saved ? whatsappUrl(saved, text) : null;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`No WhatsApp number for ${client}`}
      description="Copy the message and paste it to the client yourself, or add their number and open WhatsApp."
    >
      <div className="space-y-3">
        <textarea
          readOnly
          aria-label="Message to send"
          value={text}
          rows={Math.min(8, text.split('\n').length + 1)}
          className="w-full rounded-md border border-line-strong bg-surface px-2 py-1.5 text-xs text-ink"
        />
        <CopyTextButton text={text} label="Copy the message" />
        {entityId && !saved && (
          <form
            className="flex flex-wrap items-end gap-2"
            aria-label="Add the client's WhatsApp number"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <label className="flex flex-col text-xs text-ink-muted">
              Client&apos;s WhatsApp number
              <input
                type="tel"
                inputMode="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="98100 00000"
                className="mt-1 w-48 rounded-md border border-line-strong bg-surface px-2 py-1.5 text-sm text-ink"
              />
            </label>
            <Button size="sm" type="submit" disabled={saving || phone.trim() === ''}>
              {saving ? 'Saving…' : 'Save number'}
            </Button>
          </form>
        )}
        {error && <p className="text-xs text-danger-700">{error}</p>}
        {url && (
          <div className="flex items-center gap-2">
            <OpenWhatsApp url={url} />
            <span className="text-xs text-ink-muted">Press send in WhatsApp.</span>
          </div>
        )}
      </div>
    </Modal>
  );
}
