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
      Choose a plan to keep Ducat’s AI and all your connections syncing. Otherwise you’ll move to Free, with no AI and 3 connections. Your books stay either way, and you won’t pay until you pick a plan.
    </Notice>
  );
}
