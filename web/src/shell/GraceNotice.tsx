import { day } from '../lib/format';
import { useCompany } from '../state/company';
import { LinkButton, Notice } from '../ui/primitives';

/** For owners of a company that was here before plans were: what it has for now, and what happens after. */
export function GraceNotice() {
  const { company, isOwner, path } = useCompany();
  const until = company.plan.graceUntil;
  if (!until || !isOwner) return null;
  return (
    <Notice title={`${company.name} has Pro for free until ${day(until.slice(0, 10))}`} action={<LinkButton size="sm" to={path('settings/plan')}>See plans</LinkButton>}>
      After that you move to Free unless you choose a plan: Ducat’s AI stops, and only your first 3 connections keep syncing. Your books stay as they are. Payment starts the day you choose one.
    </Notice>
  );
}
