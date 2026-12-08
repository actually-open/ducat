import type { CompanySummary } from '@florin/shared';
import { Fragment } from 'react';

import { Card, Hairline, Row, SelectedMark } from './ui';

const roles: Record<CompanySummary['role'], string> = { owner: 'Owner', accountant: 'Accountant', viewer: 'Viewer' };

interface CompanyListProps {
  companies: CompanySummary[];
  selectedId?: string | null;
  onSelect: (company: CompanySummary) => void;
}

/** The user's companies as tappable rows; the current one carries a check. */
export function CompanyList({ companies, selectedId, onSelect }: CompanyListProps) {
  return (
    <Card>
      {companies.map((company, i) => {
        const selected = company.id === selectedId;
        return (
          <Fragment key={company.id}>
            {i > 0 ? <Hairline inset={16} /> : null}
            <Row
              title={company.name}
              subtitle={`${roles[company.role] ?? company.role} · ${company.baseCurrency}`}
              onPress={() => onSelect(company)}
              chevron={selectedId === undefined}
              right={selected ? <SelectedMark /> : null}
              accessibilityLabel={`${company.name}${selected ? ', selected' : ''}`}
            />
          </Fragment>
        );
      })}
    </Card>
  );
}
