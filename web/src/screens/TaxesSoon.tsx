import { useDocumentTitle } from '../lib/hooks';
import { useCompany } from '../state/company';
import { LinkButton } from '../ui/primitives';
import { Abacus, TemplePage } from './Temple';

/** What Taxes shows until filing opens. The screens it will open to are in ./taxes. */
export function TaxesSoon() {
  useDocumentTitle('Taxes');
  const { path } = useCompany();
  return (
    <TemplePage
      picture={<Abacus />}
      title="Taxes are coming soon"
      action={
        <LinkButton to={path('close')} variant="primary">
          Get your books ready
        </LinkButton>
      }
    >
      Soon you can go from closed books to a filed return, all in Ducat.
    </TemplePage>
  );
}
