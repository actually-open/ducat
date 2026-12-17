import { useState } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';
import { ApiError, type TaxYearView } from '@florin/shared';
import { errorMessage } from '../../lib/api';
import { useDocumentTitle, useQuery } from '../../lib/hooks';
import { useCompany } from '../../state/company';
import { useToast } from '../../ui/overlay';
import { EmptyState, ErrorState, LinkButton, PageHeader, Select, SkeletonRows, Tabs } from '../../ui/primitives';
import { BooksToReturn } from './BooksToReturn';
import { Adjustments } from './Adjustments';
import { CompanyDetails } from './CompanyDetails';
import { Overview } from './Overview';
import { Research } from './Research';
import { ReturnPage } from './ReturnPage';
import { Review } from './Review';
import { Sign } from './Sign';
import { TaxProvider } from './shared';

/** Taxes: a year's corporate returns, from the books to the filing. */
export function Taxes() {
  useDocumentTitle('Taxes');
  return (
    <Routes>
      <Route index element={<Year />} />
      <Route path=":year/*" element={<Year />} />
    </Routes>
  );
}

const ENTITY = { c_corp: 'C corporation', s_corp: 'S corporation', llc: 'LLC', other: 'Other' } as const;

function Year() {
  const { year: param } = useParams();
  const { api, company, versions, path } = useCompany();
  const toast = useToast();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [busy, setBusy] = useState(false);
  const wanted = param === undefined ? undefined : Number(param);
  const query = useQuery(
    () => api.taxes.get(wanted),
    [api, wanted, versions.entries, versions.transactions, versions.periods, versions.accounts],
    wanted === undefined || Number.isInteger(wanted),
  );

  if (param !== undefined && !/^\d{4}$/.test(param)) return <Navigate to={path('taxes')} replace />;
  if (query.data === undefined) {
    const denied = query.error instanceof ApiError && query.error.status === 403;
    return (
      <>
        <PageHeader title="Taxes" />
        {denied ? (
          <EmptyState icon="shield" title="Taxes are not open to you">
            {errorMessage(query.error)}
          </EmptyState>
        ) : query.error !== undefined ? (
          <ErrorState
            error={query.error}
            onRetry={() => void query.reload()}
          />
        ) : (
          <SkeletonRows rows={5} />
        )}
      </>
    );
  }
  const v = query.data;
  if (param === undefined) return <Navigate to={path(`taxes/${v.year}`)} replace />;

  const to = (page = '') => path(`taxes/${v.year}${page ? `/${page}` : ''}`);
  const act = async (change: () => Promise<TaxYearView>, done?: string): Promise<boolean> => {
    setBusy(true);
    try {
      query.setData(await change());
      if (done) toast({ tone: 'success', title: done });
      return true;
    } catch (err) {
      toast({ tone: 'error', title: 'That did not save', body: errorMessage(err) });
      // someone else may have moved it on
      if (err instanceof ApiError && err.status === 409) void query.reload();
      return false;
    } finally {
      setBusy(false);
    }
  };

  const tabs = [
    { key: '', label: 'Overview' },
    { key: 'details', label: 'Company' },
    { key: 'books', label: 'Books to return', count: v.mappings.filter((m) => m.amount !== 0 && m.status !== 'standard' && m.status !== 'approved').length },
    { key: 'adjustments', label: 'Adjustments', count: v.adjustments.filter((a) => a.status === 'proposed').length },
    { key: 'research', label: 'R&D credit' },
    { key: 'review', label: 'Review', count: v.questions.filter((q) => q.answer === null).length },
    { key: 'sign', label: 'Sign' },
  ];
  const page = pathname.slice(to().length + 1).split('/')[0] ?? '';

  return (
    <div className="taxes">
      <PageHeader
        title="Taxes"
        subtitle={`${v.details.legalName ?? company.name}${v.details.entityType ? ` · ${ENTITY[v.details.entityType]}` : ''} · ${v.year} tax year`}
        actions={
          v.years.length > 1 && (
            <Select aria-label="Tax year" value={v.year} onChange={(e) => navigate(path(`taxes/${e.target.value}`))}>
              {v.years.map((y) => (
                <option key={y} value={y}>
                  {y} tax year
                </option>
              ))}
            </Select>
          )
        }
      />
      <Tabs items={tabs} value={page === 'returns' ? '' : page} onChange={(key) => navigate(to(key))} />
      <TaxProvider value={{ v, act, busy, to }}>
        <Routes>
          <Route index element={<Overview />} />
          <Route path="details" element={<CompanyDetails key={v.year} />} />
          <Route path="books" element={<BooksToReturn />} />
          <Route path="adjustments" element={<Adjustments />} />
          <Route path="research" element={<Research />} />
          <Route path="review" element={<Review />} />
          <Route path="sign" element={<Sign />} />
          <Route path="returns/:key" element={<ReturnPage />} />
          <Route
            path="*"
            element={
              <EmptyState icon="search" title="There is nothing at this address" action={<LinkButton to={to()}>Go to the overview</LinkButton>}>
                The link may be mistyped.
              </EmptyState>
            }
          />
        </Routes>
      </TaxProvider>
    </div>
  );
}
