import { useState } from 'react';
import type { Schedule, ScheduleChannel } from '@florin/shared';
import { dateTime } from '../lib/format';
import { useAction, useQuery } from '../lib/hooks';
import { useCompany } from '../state/company';
import { useConfirm, useToast } from '../ui/overlay';
import { Badge, Button, Card, Field, FormError, Input, Loadable, Select, Switch, Textarea } from '../ui/primitives';

const CHANNELS: { value: ScheduleChannel; label: string }[] = [
  { value: 'auto', label: 'Linked messaging channel (auto)' },
  { value: 'imessage', label: 'iMessage' },
  { value: 'telegram', label: 'Telegram' },
  { value: 'none', label: 'No message (store run history only)' },
];

export function SchedulesSection() {
  const { api, company, canPost } = useCompany();
  const toast = useToast();
  const confirm = useConfirm();
  const query = useQuery(() => api.schedules(), [api]);
  const action = useAction();

  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [cron, setCron] = useState('0 9 * * 1');
  const [prompt, setPrompt] = useState('');
  const [channel, setChannel] = useState<ScheduleChannel>('auto');

  const create = () =>
    action.run(async () => {
      await api.createSchedule({
        name: name.trim(),
        cron: cron.trim(),
        prompt: prompt.trim(),
        timeZone: company.timeZone ?? undefined,
        channel,
      });
      setName('');
      setPrompt('');
      setCron('0 9 * * 1');
      setChannel('auto');
      setAdding(false);
      await query.reload();
      toast({ tone: 'success', title: 'Schedule created' });
    });

  const toggle = (s: Schedule) =>
    action.run(async () => {
      await api.updateSchedule(s.id, { enabled: !s.enabled });
      await query.reload();
      toast({ tone: 'success', title: s.enabled ? 'Schedule paused' : 'Schedule resumed' });
    });

  const remove = async (s: Schedule) => {
    const ok = await confirm({
      title: `Delete "${s.name}"?`,
      body: 'This recurring cron schedule and its run history will be removed.',
      confirmLabel: 'Delete schedule',
      danger: true,
    });
    if (!ok) return;
    await action.run(async () => {
      await api.deleteSchedule(s.id);
      await query.reload();
      toast({ tone: 'success', title: 'Schedule deleted' });
    });
  };

  return (
    <div className="settings">
      <section className="settings-block">
        <div className="settings-block-head">
          <h3>Schedules</h3>
          <p className="muted">
            Recurring cron tasks Ducat runs against your books on a schedule. Ask Ducat in chat or by text to create one, or add one here.
          </p>
        </div>
        <div className="settings-block-body">
          <Loadable
            query={query}
            rows={2}
          >
            {({ schedules }) => (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {schedules.length === 0 && !adding && (
                  <p className="muted small">
                    No schedules yet. Try asking Ducat “Every Monday at 9am check our unreviewed transactions and text me a summary.”
                  </p>
                )}
                {schedules.map((s) => (
                  <Card key={s.id}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <strong>{s.name}</strong>
                          <Badge tone={s.enabled ? 'pos' : 'neutral'}>{s.enabled ? 'Active' : 'Paused'}</Badge>
                          <code className="small">{s.cron}</code>
                          <span className="muted small">{s.timeZone}</span>
                        </div>
                        <p className="small" style={{ margin: 0 }}>{s.prompt}</p>
                        <p className="muted small" style={{ margin: 0 }}>
                          {s.nextRunAt ? `Next run ${dateTime(s.nextRunAt, company.timeZone)}` : 'Paused'}
                          {s.lastRunAt ? ` · Last run ${dateTime(s.lastRunAt, company.timeZone)} (${s.lastStatus ?? 'ok'})` : ''}
                        </p>
                        {s.lastError && <p className="field-error" style={{ margin: 0 }}>{s.lastError}</p>}
                      </div>
                      {canPost && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                          <Switch
                            checked={s.enabled}
                            onChange={() => void toggle(s)}
                            disabled={action.busy}
                            label={`Toggle ${s.name}`}
                          />
                          <Button size="sm" variant="ghost" disabled={action.busy} onClick={() => void remove(s)}>
                            Delete
                          </Button>
                        </div>
                      )}
                    </div>
                  </Card>
                ))}

                {canPost && !adding && (
                  <div>
                    <Button size="sm" onClick={() => setAdding(true)}>
                      New schedule
                    </Button>
                  </div>
                )}

                {canPost && adding && (
                  <Card>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                      <Field label="Name">
                        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Monday cash & runway check" maxLength={120} />
                      </Field>
                      <Field label="Cron expression" hint={`5-field cron (minute hour dom month dow) in ${company.timeZone ?? 'UTC'}, e.g. "0 9 * * 1" for Mondays at 9:00 AM. Schedules run on the quarter hour, so the minute must be 0, 15, 30 or 45.`}>
                        <Input value={cron} onChange={(e) => setCron(e.target.value)} placeholder="0 9 * * 1" maxLength={100} />
                      </Field>
                      <Field label="Prompt" hint="What Ducat should check, calculate, or summarize when the schedule fires.">
                        <Textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={3} placeholder="Summarize cash balances, net burn over the last 7 days, and any transactions waiting for review." maxLength={4000} />
                      </Field>
                      <Field label="Delivery">
                        <Select value={channel} onChange={(e) => setChannel(e.target.value as ScheduleChannel)}>
                          {CHANNELS.map((c) => (
                            <option key={c.value} value={c.value}>
                              {c.label}
                            </option>
                          ))}
                        </Select>
                      </Field>
                      <FormError message={action.error} />
                      <div style={{ display: 'flex', gap: 8 }}>
                        <Button
                          variant="primary"
                          size="sm"
                          busy={action.busy}
                          disabled={!name.trim() || !cron.trim() || !prompt.trim()}
                          onClick={() => void create()}
                        >
                          Save schedule
                        </Button>
                        <Button size="sm" variant="ghost" disabled={action.busy} onClick={() => setAdding(false)}>
                          Cancel
                        </Button>
                      </div>
                    </div>
                  </Card>
                )}
              </div>
            )}
          </Loadable>
        </div>
      </section>
    </div>
  );
}
