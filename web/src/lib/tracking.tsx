import type { TrackingCategory, TrackingKind } from '@florin/shared';
import { useCompany } from '../state/company';
import { Field, Select } from '../ui/primitives';
import { useQuery } from './hooks';

export const TRACKING_LABEL: Record<TrackingKind, string> = { class: 'Class', department: 'Department' };

/**
 * The company's classes and departments. Most companies keep none, and then `used` is false and nothing about them
 * shows: pickers, report options and columns appear only once one has been added.
 */
export function useTracking() {
  const { api, versions } = useCompany();
  const query = useQuery(() => api.tracking(true), [api, versions.accounts]);
  const all = query.data ?? [];
  const of = (kind: TrackingKind) => all.filter((t) => t.kind === kind);
  return {
    all,
    classes: of('class'),
    departments: of('department'),
    used: all.length > 0,
    name: (id: string | null | undefined) => (id ? all.find((t) => t.id === id)?.name ?? null : null),
    query,
  };
}

/**
 * A class or department to choose, with None. Retired ones are not offered, except the one already chosen, so an
 * existing line keeps its own. Renders nothing when the company keeps none of this kind.
 */
export function TrackingSelect({
  kind,
  options,
  value,
  onChange,
}: {
  kind: TrackingKind;
  options: TrackingCategory[];
  value: string | null;
  onChange: (id: string | null) => void;
}) {
  const offered = options.filter((t) => t.isActive || t.id === value);
  if (offered.length === 0) return null;
  return (
    <Field label={TRACKING_LABEL[kind]} optional>
      <Select value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">None</option>
        {offered.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
            {t.isActive ? '' : ' (retired)'}
          </option>
        ))}
      </Select>
    </Field>
  );
}
