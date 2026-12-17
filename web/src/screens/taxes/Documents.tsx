import { type ChangeEvent, useRef, useState } from 'react';
import { useCompany } from '../../state/company';
import { useConfirm } from '../../ui/overlay';
import { Button, Card, IconButton, Select } from '../../ui/primitives';
import { DOCUMENT_KINDS, useTaxes } from './shared';

/** Papers kept with the year, sealed in storage and open only to the people working on the return. */
export function Documents({ kinds, title = 'Documents' }: { kinds: string[]; title?: string }) {
  const { v, act, busy } = useTaxes();
  const { api } = useCompany();
  const confirm = useConfirm();
  const [kind, setKind] = useState(kinds[0]!);
  const file = useRef<HTMLInputElement>(null);
  const mine = v.documents.filter((d) => kinds.includes(d.kind));
  const add = async (e: ChangeEvent<HTMLInputElement>) => {
    const chosen = e.target.files?.[0];
    e.target.value = '';
    if (chosen) await act(() => api.taxes.addDocument(v.year, kind, chosen, chosen.name), `${chosen.name} added`);
  };
  return (
    <Card title={title}>
      {mine.map((d) => (
        <div key={d.id} className="tax-row">
          <div>
            <a href={api.taxes.documentUrl(v.year, d.id)} target="_blank" rel="noreferrer">
              {d.name}
            </a>
            <small>{DOCUMENT_KINDS[d.kind]}</small>
          </div>
          <IconButton
            icon="trash"
            label={`Remove ${d.name}`}
            disabled={busy}
            onClick={async () => {
              if (await confirm({ title: `Remove ${d.name}?`, body: <p>The file is deleted and cannot be brought back.</p>, confirmLabel: 'Remove', danger: true })) {
                await act(() => api.taxes.removeDocument(v.year, d.id), 'Document removed');
              }
            }}
          />
        </div>
      ))}
      <div className="tax-foot" style={mine.length ? undefined : { marginTop: 0 }}>
        <Select aria-label="Kind of document" value={kind} onChange={(e) => setKind(e.target.value)}>
          {kinds.map((k) => (
            <option key={k} value={k}>
              {DOCUMENT_KINDS[k]}
            </option>
          ))}
        </Select>
        <Button icon="upload" busy={busy} onClick={() => file.current?.click()}>
          Upload
        </Button>
        <input ref={file} type="file" hidden aria-label={`Upload ${DOCUMENT_KINDS[kind]}`} onChange={(e) => void add(e)} />
      </div>
    </Card>
  );
}
