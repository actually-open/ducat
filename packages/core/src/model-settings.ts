import { audit } from './audit';
import { decryptCredentials, encryptCredentials } from './connections';
import { type Ctx, fail } from './ctx';
import type { Db } from './db';

/**
 * Bring your own keys: a company can run its assistant and categorizer on its own OpenRouter account, with a
 * model of its choosing. The setting is the whole company's, set by an owner. The key is sealed at rest and
 * never handed back; the apps see only that there is one and how it ends.
 */

/** What the apps are told about a company's own model key. */
export interface ModelSettings {
  /** Whether the company has its own OpenRouter key. */
  hasKey: boolean;
  /** The last few characters of the key, so a person can tell which one it is. */
  keyHint: string | null;
  /** The model the company chose, as OpenRouter names it; null for the default. Used only with its own key. */
  model: string | null;
}

/** The longest key or model id accepted: far past any real one, short of anything abusive. */
const MAX = 300;
/** How OpenRouter names a model: provider/model, with an optional :variant. */
export const MODEL_ID = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._:-]*$/i;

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

export async function getModelSettings(ctx: Ctx): Promise<ModelSettings> {
  const [r] = await ctx.db.query<{ openrouter_key: string | null; model: string | null }>(
    `select openrouter_key, model from companies where id = $1`,
    [ctx.companyId],
  );
  if (!r) fail('not_found', 'Company not found.');
  const key = readKey(r!.openrouter_key);
  return { hasKey: !!key, keyHint: key ? hintOf(key) : null, model: r!.model };
}

/**
 * Set, replace or remove the company's key and model. Undefined leaves a field as it is; null clears it. The
 * caller checks a new key with OpenRouter first.
 */
export async function setModelSettings(ctx: Ctx, patch: { key?: string | null; model?: string | null }): Promise<ModelSettings> {
  if (ctx.actor.kind !== 'user' || ctx.role !== 'owner') fail('forbidden', 'Only an owner can change the company’s model key.');
  const key = patch.key === undefined ? undefined : patch.key?.trim() || null;
  const model = patch.model === undefined ? undefined : patch.model?.trim() || null;
  if (key && (key.length > MAX || /\s/.test(key))) fail('validation', 'That does not look like an OpenRouter key.');
  if (model && (model.length > MAX || !MODEL_ID.test(model))) {
    fail('validation', 'Name the model as OpenRouter does, such as anthropic/claude-opus-5.5.');
  }
  await ctx.db.query(
    `update companies
        set openrouter_key = case when $2 then $3 else openrouter_key end,
            model = case when $4 then $5 else model end
      where id = $1`,
    [ctx.companyId, key !== undefined, key ? encryptCredentials({ key }) : null, model !== undefined, model ?? null],
  );
  // the key itself never goes in the log
  await audit(ctx, 'company.model_settings_changed', 'company', ctx.companyId, {
    ...(key !== undefined ? { key: key ? `set (${hintOf(key)})` : 'removed' } : {}),
    ...(model !== undefined ? { model } : {}),
  });
  return getModelSettings(ctx);
}

/** The company's own key and model, for the server to call the model with. Never hand this to an app. */
export async function companyModelKey(db: Db, companyId: string): Promise<{ key: string | null; model: string | null }> {
  const [r] = await db.query<{ openrouter_key: string | null; model: string | null }>(
    `select openrouter_key, model from companies where id = $1`,
    [companyId],
  );
  return { key: readKey(r?.openrouter_key ?? null), model: r?.model ?? null };
}
