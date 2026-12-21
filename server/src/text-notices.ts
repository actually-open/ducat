import * as core from '@florin/core';

type Watch = NonNullable<core.LinkSettings['watches']>[number];

function localDay(timeZone: string | null | undefined, now: Date) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: timeZone || 'UTC' }).format(now);
}

/** Explicit subscription requests work even without a model. A quoted alert can name the
 * watch to change. A bare amount or a figure from an earlier question never creates a watch. */
export async function preferences(ctx: core.Ctx, link: core.MessagingLink, text: string, replyTo: string | null, now = new Date()) {
  const input = text
    .trim()
    .replace(/[.!]+$/, '')
    .replace(/^please\s+/i, '');
  const save = (patch: core.LinkSettings) => core.updateLinkSettings(ctx, link.id, patch);
  const length =
    /^(?:keep (?:it|(?:your )?(?:replies|answers|responses)) |(?:give me |use |i prefer )?)(short|brief|concise|normal|standard|detailed|longer)(?: (?:answers|replies|responses))?(?: from now on)?$/i.exec(
      input,
    );
  if (length && input.includes(' ')) {
    const replyLength = /short|brief|concise/i.test(length[1]!) ? 'brief' : /detailed|longer/i.test(length[1]!) ? 'detailed' : 'standard';
    await save({ replyLength });
    return `I’ll keep my replies ${replyLength === 'standard' ? 'at the usual length' : replyLength}.`;
  }
  const summary =
    /^(?:(?:send|text|give) (?:me )?(?:a )?|turn on |enable |subscribe to )?(daily|weekly|friday) (?:recaps?|summar(?:y|ies)|digest|updates?)$/i.exec(
      input,
    ) ?? /^(?:send|text|give) me (?:a )?(?:recap|summary|digest) (?:every |on )?(friday|weekly|daily)s?$/i.exec(input);
  const company = await core.getCompany(ctx);
  const effectiveTz = company.timeZone || link.settings.timeZone || 'UTC';
  if (summary) {
    const recap = /^daily$/i.test(summary[1]!) ? 'daily' : 'weekly';
    await save({ recap });
    return `I’ll send a recap ${recap === 'daily' ? 'each day' : 'on Fridays'} after 9 am (${effectiveTz}).${link.settings.paused ? ' Alerts are paused until you text START.' : ''}`;
  }
  if (
    /^(?:turn off|stop(?: sending(?: me)?)?|pause|disable|cancel|no more) (?:my |the )?(?:weekly |daily |friday )?(?:recaps?|summar(?:y|ies)|digests?|updates?)$/i.test(
      input,
    )
  ) {
    await save({ recap: 'off' });
    return 'Recaps are off.';
  }
  const insights = /^(enable|turn on|start|turn off|stop|disable) (?:proactive )?(?:insights|unusual spend(?:ing)? alerts)$/i.exec(input);
  if (insights) {
    const on = /^(enable|turn on|start)$/i.test(insights[1]!);
    await save({ insights: on });
    return on ? 'I’ll flag possible duplicate charges and unusual jumps in merchant spending.' : 'Spending insights are off.';
  }
  const month = localDay(effectiveTz, now).slice(0, 7);
  const watches = (link.settings.watches ?? []).filter((w) => !w.month || w.month >= month);
  const currency = async () => company.baseCurrency;
  if (/^(?:show |list )?(?:my )?(?:alerts|watches|text settings)\??$/i.test(input)) {
    const c = await currency();
    return [
      `Recaps ${link.settings.recap ?? 'off'}, insights ${link.settings.insights ? 'on' : 'off'}.${link.settings.paused ? ' Alerts paused.' : ''}`,
      ...watches.map((w) => `${w.merchant} · ${core.formatMoney(w.amount, c)} ${w.month ? 'this month' : 'monthly'}`),
    ].join('\n');
  }
  const remove = /^(?:stop|remove|cancel|disable|turn off) (?:the |my )?(.{1,64}?) (?:spend(?:ing)? )?(?:alerts?|watch)$/i.exec(input);
  if (remove) {
    const keep = watches.filter((w) => w.merchant.toLowerCase() !== remove[1]!.toLowerCase());
    if (keep.length === watches.length) return 'I didn’t find that watch. Text “my alerts” to see the list.';
    await save({ watches: keep });
    return `Removed the ${remove[1]} watch.`;
  }
  const request = /^(?:(?:ping|alert|text|notify|tell) me|let me know) (?:if|when|whenever|once) (.+)$/i.exec(input)?.[1];
  const spend =
    request &&
    /^(?:we|i) spend (?:over |more than |above )?\$?([\d,.]+\s*[km]?) (?:on|at|with) (.{1,64}?)(?: (this month|each month|every month|monthly))?$/i.exec(
      request,
    );
  const add = spend
    ? [request, spend[2], spend[1], spend[3]]
    : /^(?:our )?(?:spend(?:ing)? (?:on|at) )?(.{1,64}?) (?:spend(?:ing)? )?(?:hits?|reaches?|crosses|goes (?:over|above)|exceeds?|is over|passes) \$?([\d,.]+\s*[km]?)(?: (this month|each month|every month|monthly))?$/i.exec(
        request ?? '',
      );
  const change =
    /^(?:make it|raise it to|lower it to|change (?:it|that) to|set it to) \$?([\d,.]+\s*[km]?)(?: from now on| going forward)?$/i.exec(
      input,
    );
  if (!add && !change) return;
  let merchant = add?.[1]?.trim();
  if (change) {
    const [target] = await ctx.db.query<{ details: { watch?: string } }>(
      `select details from messages where link_id=$1 and direction='out' and ($2::text is null or external_id=$2) order by seq desc limit 1`,
      [link.id, replyTo],
    );
    merchant = watches.find((w) => w.merchant === target?.details?.watch)?.merchant;
    if (!merchant) return 'Which watch? Try “ping me if AWS hits $7k”.';
  }
  if (!merchant) return;
  const raw = (add?.[2] ?? change![1]!).replace(/\s/g, '');
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?[km]?$/i.test(raw)) return 'What monthly amount should I watch for?';
  const amount = core.parseMoney(raw.replace(/[km]$/i, '')) * (/k$/i.test(raw) ? 1000 : /m$/i.test(raw) ? 1_000_000 : 1);
  if (!Number.isSafeInteger(amount) || amount < 1) return 'Please use a positive spending threshold.';
  const other = watches.filter((w) => w.merchant.toLowerCase() !== merchant.toLowerCase());
  if (other.length >= 12) return 'You have 12 active watches. Remove one before adding another.';
  const once = add
    ? /^this month$/i.test(add[3] ?? '')
    : !!watches.find((w) => w.merchant === merchant)?.month && !/from now on|going forward/i.test(input);
  const watch: Watch = { merchant, amount, ...(once ? { month } : {}) };
  await save({ watches: [...other, watch] });
  return {
    watch: merchant,
    text: `I’ll text once ${once ? 'this month' : 'each month'} when ${merchant} reaches ${core.formatMoney(amount, await currency())} across your accounts.${link.settings.paused ? ' Alerts are paused until you text START.' : ''}`,
  };
}

interface Notice {
  key: string;
  text: string;
  details?: { watch: string };
  transactionId?: string;
}

type Delivery = (link: core.MessagingLink, notice: Notice) => Promise<boolean>;

/** All amounts are settled bank activity in one currency. A matched transfer is neither income nor spend. */
const activity = `from source_transactions t where company_id=$1 and currency=$2
  and not pending and status not in ('excluded','pending') and posted_date between $3 and $4
  and not exists (select 1 from source_transactions other where other.company_id=t.company_id and other.entry_id=t.entry_id and other.id<>t.id)`;

async function recap(db: core.Db, companyId: string, currency: string, today: string, days: number) {
  const from = core.addDays(today, -days);
  const to = core.addDays(today, -1);
  const money = (n: number) => core.formatMoney(n, currency);
  const [row] = await db.query<{ inflow: number; outflow: number; merchant: string | null; delta: number }>(
    `with items as (select posted_date,amount,coalesce(nullif(merchant_name,''),description) merchant ${activity}),
     changes as (select merchant, sum(case when posted_date>=$5 then -amount else amount end) delta
        from items where amount<0 group by merchant order by abs(sum(case when posted_date>=$5 then -amount else amount end)) desc limit 1)
     select coalesce(sum(amount) filter(where amount>0),0) inflow,coalesce(-sum(amount) filter(where amount<0),0) outflow,
     (select merchant from changes) merchant,(select delta from changes) delta from items where posted_date>=$5`,
    [companyId, currency, core.addDays(from, -days), to, from],
  );
  const diff = row?.delta
    ? ` ${row.merchant?.slice(0, 50)} spending was ${money(Math.abs(row.delta))} ${row.delta > 0 ? 'higher' : 'lower'} than the previous ${days === 1 ? 'day' : 'week'}.`
    : '';
  return `${days === 1 ? to : `${from} to ${to}`} · ${money(row!.inflow)} in, ${money(row!.outflow)} out.${diff}`;
}

async function insights(db: core.Db, companyId: string, currency: string, today: string): Promise<Notice[]> {
  const month = core.startOfMonth(today);
  const prior = core.addMonths(month, -1);
  const end = [core.endOfMonth(prior), core.addDays(prior, Number(today.slice(-2)) - 1)].sort()[0]!;
  const [duplicate] = await db.query<{ merchant: string; amount: number; posted_date: string; count: number }>(
    `select coalesce(nullif(merchant_name,''),description) merchant, -amount as amount,posted_date,count(*) as count
      ${activity} and amount<0 group by 1,2,3 having count(*)>1 order by posted_date desc,2 desc limit 1`,
    [companyId, currency, core.addDays(today, -1), today],
  );
  const notices: Notice[] = [];
  // Only claim a repeated invoice reference if it actually appears in both bank descriptions.
  const [invoice] = await db.query<{ merchant: string; ref: string; n: number }>(
    `with charges as (
       select merchant_name as merchant, posted_date,
         substring(upper(description) from '(?:^|[^A-Z0-9])INV(?:OICE)?[ #:-]*([A-Z0-9-]{4,32})') as ref
         ${activity} and amount<0 and merchant_name is not null
     ) select merchant,ref,count(*) as n from charges where ref ~ '[0-9]'
       group by merchant,ref having count(*)>1 and max(posted_date)>=$5 order by max(posted_date) desc,merchant,ref limit 1`,
    [companyId, currency, core.addDays(today, -30), today, core.addDays(today, -1)],
  );
  if (invoice)
    notices.push({
      key: `invoice:${invoice.merchant.slice(0, 60)}:${invoice.ref}`,
      text: `${invoice.n} charges at ${invoice.merchant.slice(0, 60)} mention invoice ${invoice.ref} in the past 31 days. Want to compare them?`,
    });
  else if (duplicate)
    notices.push({
      key: `duplicate:${duplicate.posted_date}`,
      text: `Possible duplicate on ${duplicate.posted_date}. I found ${duplicate.count} charges for ${core.formatMoney(duplicate.amount, currency)} each at ${duplicate.merchant.slice(0, 60)}. Want to compare them?`,
    });
  const [spike] = await db.query<{ merchant: string; delta: number }>(
    `with vendors as (select merchant_name as merchant,
        coalesce(-sum(amount) filter(where posted_date >= $5),0) as current_spend,
        coalesce(-sum(amount) filter(where posted_date <= $6),0) as previous_spend
        ${activity} and amount<0 and merchant_name is not null group by merchant_name)
     select merchant,current_spend-previous_spend as delta from vendors
       where previous_spend>0 and current_spend>=previous_spend*1.5 and current_spend-previous_spend>=50000
       order by delta desc limit 1`,
    [companyId, currency, prior, today, month, end],
  );
  if (spike)
    notices.push({
      key: `jump:${month}:${spike.merchant.slice(0, 80)}`,
      text: `${spike.merchant.slice(0, 60)} spending through ${today} is up ${core.formatMoney(spike.delta, currency)} from the same point last month. Want the charges behind it?`,
    });
  return notices;
}

async function threshold(db: core.Db, link: core.MessagingLink, currency: string, today: string, watch: Watch) {
  const name = watch.merchant.toLowerCase();
  const aliases = name === 'aws' ? ['aws', 'amazon web services'] : [name];
  const [row] = await db.query<{ total: number; id: string; amount: number; posted_date: string }>(
    `select sum(-amount) over () as total,id,-amount as amount,posted_date ${activity} and amount<0
       and exists(select 1 from unnest($5::text[]) w where strpos(lower(concat_ws(' ',merchant_name,description)),w)>0)
       order by posted_date desc, created_at desc, id limit 1`,
    [link.companyId, currency, core.startOfMonth(today), today, aliases],
  );
  if (!row || row.total < watch.amount) return;
  const money = (amount: number) => core.formatMoney(amount, currency);
  return {
    text: `${watch.merchant} reached ${money(row.total)} this month. Your threshold is ${money(watch.amount)}. Latest charge was ${money(row.amount)} on ${row.posted_date}.`,
    transactionId: row.id,
    details: { watch: watch.merchant },
  };
}

export async function sendNotices(db: core.Db, deliver: Delivery, now = new Date(), log: (s: string) => void = () => {}) {
  await db.query(
    "delete from message_receipts where expires_at<=now() or not exists (select 1 from messaging_links l where l.id=link_id and l.status='linked')",
  );
  await db.query("delete from message_notices where created_at<now()-interval '90 days'");
  const ids = await db.query<{ id: string }>(
    `select l.id from messaging_links l join memberships m on m.company_id=l.company_id and m.user_id=l.user_id
      where l.status='linked' and l.provider='photon' and
        (l.settings->>'recap' in ('daily','weekly') or l.settings->>'insights'='true' or jsonb_array_length(l.settings->'watches')>0)`,
  );
  let sent = 0;
  for (const { id } of ids) {
    try {
      const link = await core.findLink(db, id);
      if (!link || core.isQuiet(link.settings, now)) continue;
      const { settings, companyId } = link;
      const company = await core.getCompany(core.systemCtx(db, companyId, 'Message recaps'));
      const currency = company.baseCurrency;
      const effectiveTz = company.timeZone || settings.timeZone || 'UTC';
      const today = localDay(effectiveTz, now);
      const month = today.slice(0, 7);
      const known = new Set(
        (await db.query<{ notice_key: string }>('select notice_key from message_notices where link_id=$1', [id])).map((r) => r.notice_key),
      );
      async function send(notice: Notice) {
        if (known.has(notice.key)) return false;
        const claimed = await db.query(
          'insert into message_notices(link_id,notice_key) values ($1,$2) on conflict do nothing returning 1',
          [id, notice.key],
        );
        if (!claimed.length) return false;
        let success = false;
        try {
          const current = await core.findLink(db, id);
          if (
            current &&
            !core.isQuiet(current.settings, now) &&
            JSON.stringify(current.settings) === JSON.stringify(settings) &&
            (await core.membership(db, current.userId, current.companyId))
          )
            success = await deliver(current, notice);
          if (success) sent++;
          return success;
        } finally {
          if (!success) await db.query('delete from message_notices where link_id=$1 and notice_key=$2', [id, notice.key]);
        }
      }
      for (const watch of settings.watches ?? []) {
        const key = `watch:${month}:${watch.merchant.toLowerCase()}:${watch.amount}`;
        if (known.has(key) || (watch.month && watch.month !== month)) continue;
        const hit = await threshold(db, link, currency, today, watch);
        if (hit) await send({ ...hit, key });
      }
      if (core.hourIn(effectiveTz, now) < 9) continue;
      const daily = settings.recap === 'daily';
      const key = `recap:${today}`;
      if ((daily || (settings.recap === 'weekly' && new Date(today).getUTCDay() === 5)) && !known.has(key)) {
        await send({ key, text: await recap(db, companyId, currency, today, daily ? 1 : 7) });
      }
      if (settings.insights) {
        for (const n of await insights(db, companyId, currency, today)) await send(n);
      }
    } catch (err) {
      log(`Could not prepare notices for ${id}: ${(err as Error).name}`);
    }
  }
  return sent;
}
