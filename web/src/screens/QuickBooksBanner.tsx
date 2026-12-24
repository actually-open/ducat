import { useState } from 'react';
import quickBooksLogo from '../assets/providers/quickbooks.svg';
import { dismissQuickBooks, quickBooksDismissed } from '../lib/quickbooks-start';
import { useCompany } from '../state/company';
import { Card, IconButton, LinkButton } from '../ui/primitives';

/** The import takes an owner or accountant, and US dollar books. */
export const useCanImportQuickBooks = () => {
  const { canPost, currency } = useCompany();
  return canPost && currency === 'USD';
};

/** The offer at the top of Accounts to move from QuickBooks, until it is dismissed. */
export function QuickBooksBanner() {
  const { company, path } = useCompany();
  const allowed = useCanImportQuickBooks();
  const [dismissed, setDismissed] = useState(() => quickBooksDismissed(company.id));
  if (!allowed || dismissed) return null;
  return (
    <Card className="from-qb from-qb-banner">
      <img src={quickBooksLogo} alt="" width={34} height={34} />
      <p className="from-qb-text">
        <strong>Coming from QuickBooks?</strong> Bring your categories and splits over to your bank transactions.
      </p>
      <LinkButton to={path('transactions/quickbooks')} variant="primary" icon="arrowRight">
        Import from QuickBooks
      </LinkButton>
      <IconButton
        icon="x"
        label="Dismiss"
        onClick={() => {
          dismissQuickBooks(company.id);
          setDismissed(true);
        }}
      />
    </Card>
  );
}
