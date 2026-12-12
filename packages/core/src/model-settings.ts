import { audit } from './audit';
import { decryptCredentials, encryptCredentials } from './connections';
import { type Ctx, fail } from './ctx';
import type { Db } from './db';

/**
 * AI integrations: a company can run its assistant and categorizer on its own account with OpenRouter,
 * Anthropic (Claude) or OpenAI (ChatGPT), with a model of its choosing. One at a time, for the whole company,
 * set by an owner. The key is sealed at rest and never handed back; the apps see only that there is one and
 * how it ends.
 */

/** Where a company's own key is for. */
export type ModelProvider = 'openrouter' | 'anthropic' | 'openai';

export const MODEL_PROVIDERS: readonly ModelProvider[] = ['openrouter', 'anthropic', 'openai'];

/** What the apps are told about a company's own model key. */
export interface ModelSettings {
  /** Which provider the company's own key is for; null when it has none. */
  provider: ModelProvider | null;
  /** Whether the company has its own key. */
  hasKey: boolean;
  /** The last few characters of the key, so a person can tell which one it is. */
  keyHint: string | null;
  /** The model the company chose, as its provider names it; null for that provider's default. */
  model: string | null;
}

/** The longest key or model id accepted: far past any real one, short of anything abusive. */
const MAX = 300;
/** How each provider names a model: OpenRouter as maker/model, the makers themselves without the maker. */
const MODEL_ID: Record<ModelProvider, RegExp> = {
  openrouter: /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._:-]*$/i,
  anthropic: /^[a-z0-9][a-z0-9._:-]*$/i,
  openai: /^[a-z0-9][a-z0-9._:-]*$/i,
};
const MODEL_EXAMPLE: Record<ModelProvider, string> = {
  openrouter: 'anthropic/claude-opus-5.5',
  anthropic: 'claude-opus-5-5',
  openai: 'gpt-5',
};

/** Whether `model` is named the way `provider` names models; the reason in words when not. */
export function modelIdProblem(provider: ModelProvider, model: string): string | null {
  if (model.length <= MAX && MODEL_ID[provider].test(model)) return null;
  return `Name the model as ${provider === 'openrouter' ? 'OpenRouter' : provider === 'anthropic' ? 'Anthropic' : 'OpenAI'} does, such as ${MODEL_EXAMPLE[provider]}.`;
}

const hintOf = (key: string) => `…${key.slice(-4)}`;

function readKey(stored: string | null): string | null {
  if (!stored) return null;
  try {
    return decryptCredentials(stored).key || null;
  } catch {
    // sealed with a key the server no longer has: as good as none
    return null;
  }
}

type Row = { model_key: string | null; model_provider: ModelProvider | null; model: string | null };

async function row(db: Db, companyId: string): Promise<Row | undefined> {
  const [r] = await db.query<Row>(`select model_key, model_provider, model from companies where id = $1`, [companyId]);
  return r;
}

export async function getModelSettings(ctx: Ctx): Promise<ModelSettings> {
  const r = await row(ctx.db, ctx.companyId);
  if (!r) fail('not_found', 'Company not found.');
  const key = readKey(r!.model_key);
  return { provider: key ? r!.model_provider ?? 'openrouter' : null, hasKey: !!key, keyHint: key ? hintOf(key) : null, model: key ? r!.model : null };
}

/**
 * Connect a provider, change the model, or remove the company's key. A new provider needs its key; the same
 * provider may change only its model. `key: null` removes the integration. The caller checks a new key with
 * the provider first.
 */
export async function setModelSettings(
  ctx: Ctx,
  patch: { provider?: ModelProvider; key?: string | null; model?: string | null },
): Promise<ModelSettings> {
  if (ctx.actor.kind !== 'user' || ctx.role !== 'owner') fail('forbidden', 'Only an owner can change the company’s AI integrations.');
  const current = await getModelSettings(ctx);

  if (patch.key === null) {
    await ctx.db.query(`update companies set model_key = null, model_provider = null, model = null where id = $1`, [ctx.companyId]);
    await audit(ctx, 'company.model_settings_changed', 'company', ctx.companyId, { provider: current.provider, key: 'removed' });
    return getModelSettings(ctx);
  }

  const provider = patch.provider ?? current.provider;
  if (!provider || !MODEL_PROVIDERS.includes(provider)) fail('validation', 'Choose OpenRouter, Claude or ChatGPT.');
  const key = patch.key?.trim() || undefined;
  if (!key && provider !== current.provider) fail('validation', 'Paste the API key to connect.');
  if (key && (key.length > MAX || /\s/.test(key))) fail('validation', 'That does not look like an API key.');
  // a different provider starts from its own default model unless one is named
  const model = patch.model !== undefined ? patch.model?.trim() || null : provider === current.provider ? current.model : null;
  if (model) {
    const problem = modelIdProblem(provider!, model);
    if (problem) fail('validation', problem);
  }

  await ctx.db.query(
    `update companies
        set model_key = coalesce($2, model_key),
            model_provider = $3,
            model = $4
      where id = $1`,
    [ctx.companyId, key ? encryptCredentials({ key }) : null, provider, model],
  );
  // the key itself never goes in the log
  await audit(ctx, 'company.model_settings_changed', 'company', ctx.companyId, {
    provider,
    ...(key ? { key: `set (${hintOf(key)})` } : {}),
    model,
  });
  return getModelSettings(ctx);
}

/** The company's own provider, key and model, for the server to call the model with. Never hand this to an app. */
export async function companyModelKey(db: Db, companyId: string): Promise<{ provider: ModelProvider; key: string; model: string | null } | null> {
  const r = await row(db, companyId);
  const key = readKey(r?.model_key ?? null);
  return key ? { provider: r!.model_provider ?? 'openrouter', key, model: r!.model } : null;
}
