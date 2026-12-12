import { useEffect, useState } from 'react';
import type { CompanyModelSettings } from '@florin/shared';
import { useAction, useQuery } from '../lib/hooks';
import { useCompany } from '../state/company';
import { useConfirm, useToast } from '../ui/overlay';
import { Badge, Button, Card, Field, FormError, Input, Loadable, Notice } from '../ui/primitives';
import { SettingsBlock } from './Settings';

/** A few models people are likely to want, as OpenRouter names them. Any other OpenRouter model can be typed. */
const SUGGESTED_MODELS = ['anthropic/claude-opus-5.5', 'anthropic/claude-sonnet-5.5', 'anthropic/claude-haiku-5.5'];

/**
 * Bring your own keys: the company runs Ask Ducat, the categorizer and website reading on its own OpenRouter
 * account, with the model it picks. One setting for the whole company, changed by an owner.
 */
export function ModelKeysSection() {
  const { api, company, setCompany, isOwner } = useCompany();
  const query = useQuery(() => api.modelSettings(), [api]);
  return (
    <div className="settings">
      {!isOwner && <Notice icon="close">Only an owner of {company.name} can change these settings. You can see them but not edit them.</Notice>}
      <SettingsBlock
        title="OpenRouter"
        description={`Run Ducat’s assistant and categorizer on your own OpenRouter account, with the model you choose. This applies to everyone in ${company.name}.`}
      >
        <Loadable query={query} rows={3}>
          {(data) => <ModelKeysForm data={data} onSaved={(next) => {
            query.setData(next);
            // Ask Ducat and the categorizer may have just been switched on or off
            void api.get().then(setCompany).catch(() => undefined);
          }} disabled={!isOwner} />}
        </Loadable>
      </SettingsBlock>
    </div>
  );
}

function ModelKeysForm({ data, onSaved, disabled }: { data: CompanyModelSettings; onSaved: (next: CompanyModelSettings) => void; disabled: boolean }) {
  const { api } = useCompany();
  const toast = useToast();
  const confirm = useConfirm();
  const [key, setKey] = useState('');
  const [model, setModel] = useState(data.model ?? '');
  useEffect(() => setModel(data.model ?? ''), [data.model]);
  const action = useAction();
  const removing = useAction();

  const modelChanged = model.trim() !== (data.model ?? '');
  const changed = key.trim().length > 0 || modelChanged;
  // a model runs only on the company's own key
  const noKeyForModel = !data.hasKey && !key.trim() && !!model.trim();

  const save = () =>
    action.run(async () => {
      const next = await api.setModelSettings({
        ...(key.trim() ? { key: key.trim() } : {}),
        ...(modelChanged ? { model: model.trim() || null } : {}),
      });
      setKey('');
      onSaved(next);
      toast({ tone: 'success', title: key.trim() ? 'Key saved' : 'Model saved', body: `Ducat now uses ${next.model ?? data.defaultModel ?? 'the default model'} on your OpenRouter account.` });
    });

  const remove = async () => {
    const ok = await confirm({
      title: 'Remove your OpenRouter key?',
      body: data.serverHasKey
        ? 'Ducat goes back to running on its own key and default model.'
        : 'Ask Ducat and AI categorizing turn off until a key is added again. Rules and history keep working.',
      confirmLabel: 'Remove key',
      danger: true,
    });
    if (!ok) return;
    await removing.run(async () => {
      const next = await api.setModelSettings({ key: null });
      onSaved(next);
      toast({ tone: 'success', title: 'Key removed' });
    });
  };

  return (
    <div className="stack">
      <Card>
        <div className="row" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div>
            {data.hasKey ? (
              <>
                <strong>Your OpenRouter key</strong> <Badge tone="pos">In use</Badge>
                <p className="muted small">
                  Ends in <code>{data.keyHint}</code>. Model: <code>{data.model ?? data.defaultModel ?? 'default'}</code>
                  {!data.model && ' (default)'}.
                </p>
              </>
            ) : data.serverHasKey ? (
              <>
                <strong>Ducat’s key</strong> <Badge>In use</Badge>
                <p className="muted small">Your company runs on Ducat’s OpenRouter account. Add your own key to use your account and pick the model.</p>
              </>
            ) : (
              <>
                <strong>No key</strong> <Badge tone="warn">Off</Badge>
                <p className="muted small">Ask Ducat and AI categorizing are off until an owner adds an OpenRouter key. Rules and history still categorize.</p>
              </>
            )}
          </div>
          {data.hasKey && !disabled && (
            <Button size="sm" variant="danger" busy={removing.busy} onClick={() => void remove()}>
              Remove key
            </Button>
          )}
        </div>
        <FormError message={removing.error} />
      </Card>

      {!disabled && (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            if (changed && !noKeyForModel) void save();
          }}
        >
          <fieldset disabled={action.busy} className="settings-fieldset">
            <Field
              label={data.hasKey ? 'Replace the key' : 'OpenRouter API key'}
              hint={
                <>
                  Make one at{' '}
                  <a href="https://openrouter.ai/settings/keys" target="_blank" rel="noreferrer">
                    openrouter.ai/settings/keys
                  </a>
                  . Ducat checks it with OpenRouter, keeps it encrypted, and never shows it again.
                </>
              }
            >
              <Input
                type="password"
                value={key}
                onChange={(e) => setKey(e.target.value)}
                placeholder={data.hasKey ? `Paste a new key to replace the one ending in ${data.keyHint?.replace('…', '')}` : 'sk-or-v1-…'}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={300}
              />
            </Field>
            <Field
              label="Model"
              optional
              hint={`As OpenRouter names it. Leave empty for ${data.defaultModel ?? 'the default'}. Ducat is built and tested on Anthropic’s models; others may not handle every task.`}
              error={noKeyForModel ? 'A model runs on your own key. Add a key to choose one.' : null}
            >
              <Input
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder={data.defaultModel ?? 'anthropic/claude-opus-5.5'}
                list="byok-models"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={300}
              />
              <datalist id="byok-models">
                {SUGGESTED_MODELS.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </Field>
          </fieldset>
          <div className="settings-save">
            <FormError message={action.error} />
            <Button variant="primary" type="submit" busy={action.busy} disabled={!changed || noKeyForModel}>
              Save
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
