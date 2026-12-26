'use client';

import { GST_STATES } from '@hsdg/contracts';
import { Field, Select } from '@/components/form';
import {
  STATE_NOT_PICKED,
  gstTypeHint,
  gstTypeLabel,
  gstTypeOf,
  type GstTypeSource,
} from './invoice-gst';

/**
 * CGST + SGST or IGST on an invoice. It opens on the client's own (`fallback`,
 * the state that decides it); choosing the other names another place of
 * supply, so the invoice, its PDF and GSTR-1 all agree. `value` is that state:
 * '' while the client's own stands, STATE_NOT_PICKED while IGST waits for one.
 */
export function GstTypePicker({
  firmState,
  fallback,
  from,
  rate,
  value,
  onChange,
}: {
  firmState: string;
  fallback: string | null;
  from: GstTypeSource;
  /** The invoice's one GST rate; null when its lines differ. */
  rate: number | null;
  value: string;
  onChange: (state: string) => void;
}): JSX.Element {
  const type = gstTypeOf(firmState, value || fallback);
  const pick = (next: string): void => {
    if (next === 'intra') onChange(fallback === firmState ? '' : firmState);
    else if (next === 'inter') onChange(fallback && fallback !== firmState ? '' : STATE_NOT_PICKED);
  };
  return (
    <div className="flex flex-wrap items-start gap-3" data-testid="gst-type">
      <Field label="GST type" hint={gstTypeHint(value, fallback, from)}>
        <Select
          className="min-w-[12rem]"
          aria-label="GST type"
          value={type ?? ''}
          onChange={(e) => pick(e.target.value)}
        >
          {!type && <option value="">Pick one…</option>}
          <option value="intra">{gstTypeLabel('intra', rate)}</option>
          <option value="inter">{gstTypeLabel('inter', rate)}</option>
        </Select>
      </Field>
      {type === 'inter' && value !== '' && (
        <Field label="Client’s state" hint="Printed as the place of supply.">
          <Select
            aria-label="Client’s state"
            value={value === STATE_NOT_PICKED ? '' : value}
            onChange={(e) => onChange(e.target.value || STATE_NOT_PICKED)}
          >
            <option value="">Pick the state…</option>
            {Object.entries(GST_STATES)
              .filter(([code]) => code !== firmState)
              .map(([code, name]) => (
                <option key={code} value={code}>
                  {name} ({code})
                </option>
              ))}
          </Select>
        </Field>
      )}
    </div>
  );
}
