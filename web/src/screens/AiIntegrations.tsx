import { useEffect, useState } from 'react';
import type { CompanyModelSettings, ModelProvider } from '@florin/shared';
import { useAction, useQuery } from '../lib/hooks';
import { useCompany } from '../state/company';
import { useConfirm, useToast } from '../ui/overlay';
import { Badge, Button, Card, cx, Field, FormError, Input, Loadable, Notice } from '../ui/primitives';
import { SettingsBlock } from './Settings';

/** The providers a company can connect, in the order they are offered. */
const PROVIDERS: {
  key: ModelProvider;
  name: string;
  detail: string;
  keysUrl: string;
  keysLabel: string;
  placeholder: string;
  /** A few models people are likely to want. Any other the provider has can be typed. */
  models: string[];
}[] = [
  {
    key: 'anthropic',
    name: 'Claude',
    detail: 'Anthropic’s Claude models, billed to your Anthropic account.',
    keysUrl: 'https://console.anthropic.com/settings/keys',
    keysLabel: 'console.anthropic.com',
    placeholder: 'sk-ant-…',
    models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'],
  },
  {
    key: 'openai',
    name: 'ChatGPT',
    detail: 'OpenAI’s GPT models, billed to your OpenAI account.',
    keysUrl: 'https://platform.openai.com/api-keys',
    keysLabel: 'platform.openai.com',
    placeholder: 'sk-…',
    models: ['gpt-5', 'gpt-5-mini'],
  },
  {
    key: 'openrouter',
    name: 'OpenRouter',
    detail: 'Hundreds of models from many makers, billed to your OpenRouter account.',
    keysUrl: 'https://openrouter.ai/settings/keys',
    keysLabel: 'openrouter.ai',
    placeholder: 'sk-or-v1-…',
    models: ['anthropic/claude-opus-5.5', 'anthropic/claude-sonnet-5.5', 'openai/gpt-5'],
  },
];
const providerOf = (key: ModelProvider) => PROVIDERS.find((p) => p.key === key)!;

/**
 * AI integrations: the company runs Ask Ducat, the categorizer and website reading on its own Claude, ChatGPT
 * or OpenRouter account, with the model it picks. One at a time, for the whole company, changed by an owner.
 */
export function AiIntegrationsSection() {
  const { api, company, setCompany, isOwner } = useCompany();
  const query = useQuery(() => api.modelSettings(), [api]);
  return (
    <div className="settings">
      {!isOwner && <Notice icon="close">Only an owner of {company.name} can change these settings. You can see them but not edit them.</Notice>}
      <SettingsBlock
        title="AI Integrations"
        description={`Run Ducat’s assistant and categorizer on your own Claude, ChatGPT or OpenRouter account, with the model you choose. This applies to everyone in ${company.name}.`}
      >
        <Loadable query={query} rows={4}>
          {(data) => (
            <IntegrationsForm
              data={data}
              disabled={!isOwner}
              onSaved={(next) => {
                query.setData(next);
                // Ask Ducat and the categorizer may have just been switched on or off
                void api.get().then(setCompany).catch(() => undefined);
              }}
            />
          )}
        </Loadable>
      </SettingsBlock>
    </div>
  );
}

function IntegrationsForm({ data, onSaved, disabled }: { data: CompanyModelSettings; onSaved: (next: CompanyModelSettings) => void; disabled: boolean }) {
  const { api } = useCompany();
  const toast = useToast();
  const confirm = useConfirm();
  const [chosen, setChosen] = useState<ModelProvider>(data.provider ?? 'anthropic');
  const [key, setKey] = useState('');
  const connected = data.provider === chosen;
  const savedModel = connected ? data.model ?? '' : '';
  const [model, setModel] = useState(savedModel);
  // a different provider has different models: start from what is saved for it, or its default
  useEffect(() => {
    setModel(savedModel);
    setKey('');
  }, [chosen, savedModel]);
  const action = useAction();
  const removing = useAction();

  const provider = providerOf(chosen);
  const defaultModel = data.defaultModels?.[chosen] ?? provider.models[0]!;
  const changed = key.trim().length > 0 || (connected && model.trim() !== savedModel);
  const needsKey = !connected && !key.trim();

  const save = async () => {
    if (data.provider && !connected) {
      const ok = await confirm({
        title: `Switch to ${provider.name}?`,
        body: `${providerOf(data.provider).name} is connected now. Its key is removed and Ducat uses ${provider.name} from here on.`,
        confirmLabel: `Use ${provider.name}`,
      });
      if (!ok) return;
    }
    await action.run(async () => {
      const next = await api.setModelSettings({
        provider: chosen,
        ...(key.trim() ? { key: key.trim() } : {}),
        model: model.trim() || null,
      });
      setKey('');
      onSaved(next);
      toast({ tone: 'success', title: `${provider.name} connected`, body: `Ducat now uses ${next.model ?? defaultModel} on your ${provider.name} account.` });
    });
  };

  const remove = async () => {
    if (!data.provider) return;
    const name = providerOf(data.provider).name;
    const ok = await confirm({
      title: `Disconnect ${name}?`,
      body: data.serverHasKey
        ? 'Ducat goes back to running on its own account and default model.'
        : 'Ask Ducat and AI categorizing turn off until an AI is connected again. Rules and history keep working.',
      confirmLabel: 'Disconnect',
      danger: true,
    });
    if (!ok) return;
    await removing.run(async () => {
      onSaved(await api.setModelSettings({ key: null }));
      toast({ tone: 'success', title: `${name} disconnected` });
    });
  };

  return (
    <div className="stack">
      <Card>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div>
            {data.provider ? (
              <>
                <strong>{providerOf(data.provider).name}</strong> <Badge tone="pos">In use</Badge>
                <p className="muted small">
                  Your key ending in <code>{data.keyHint?.replace('…', '')}</code>, running <code>{data.model ?? data.defaultModels?.[data.provider] ?? 'the default model'}</code>
                  {!data.model && ' (default)'}.
                </p>
              </>
            ) : data.serverHasKey ? (
              <>
                <strong>Ducat’s own account</strong> <Badge>In use</Badge>
                <p className="muted small">Connect your own AI below to use your account and choose the model.</p>
              </>
            ) : (
              <>
                <strong>No AI connected</strong> <Badge tone="warn">Off</Badge>
                <p className="muted small">Ask Ducat and AI categorizing are off until an owner connects one or chooses a plan that includes AI. Rules and history still categorize.</p>
              </>
            )}
          </div>
          {data.provider && !disabled && (
            <Button size="sm" variant="danger" busy={removing.busy} onClick={() => void remove()}>
              Disconnect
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
            if (changed && !needsKey) void save();
          }}
        >
          <fieldset disabled={action.busy} className="settings-fieldset">
            <div className="choice-list" role="radiogroup" aria-label="AI provider">
              {PROVIDERS.map((p) => (
                <label key={p.key} className={cx('choice', chosen === p.key && 'is-selected')}>
                  <input type="radio" name="provider" value={p.key} checked={chosen === p.key} onChange={() => setChosen(p.key)} />
                  <span>
                    <span className="choice-title">
                      {p.name}
                      {data.provider === p.key && <Badge tone="pos">Connected</Badge>}
                    </span>
                    <span className="choice-detail">{p.detail}</span>
                  </span>
                </label>
              ))}
            </div>
            <Field
              label={connected ? `Replace the ${provider.name} key` : `${provider.name} API key`}
              optional={connected}
              hint={
                <>
                  Make one at{' '}
                  <a href={provider.keysUrl} target="_blank" rel="noreferrer">
                    {provider.keysLabel}
                  </a>
                  {chosen !== 'openrouter' && ` (a ${provider.name} subscription does not include API keys)`}. Ducat checks it with {provider.name === 'ChatGPT' ? 'OpenAI' : provider.name === 'Claude' ? 'Anthropic' : 'OpenRouter'}, keeps it encrypted, and never shows it again.
                </>
              }
            >
              <Input
                type="password"
                value={key}
                onChange={(e) => setKey(e.target.value)}
                placeholder={connected ? 'Paste a new key to replace the current one' : provider.placeholder}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={300}
              />
            </Field>
            <Field
              label="Model"
              optional
              hint={`As ${chosen === 'openrouter' ? 'OpenRouter' : chosen === 'anthropic' ? 'Anthropic' : 'OpenAI'} names it. Leave empty for ${defaultModel}.${
                chosen === 'anthropic' ? '' : ' Ducat is built and tested on Claude; other models may not handle every task as well.'
              }`}
            >
              <Input
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder={defaultModel}
                list={`models-${chosen}`}
                autoCapitalize="none"
                spellCheck={false}
                maxLength={300}
              />
              <datalist id={`models-${chosen}`}>
                {provider.models.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </Field>
          </fieldset>
          <div className="settings-save">
            <FormError message={action.error} />
            <Button variant="primary" type="submit" busy={action.busy} disabled={!changed || needsKey}>
              {connected ? 'Save' : `Connect ${provider.name}`}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
