import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import type { ApiToken, Scope } from '@florin/shared';
import claudeLogo from '../assets/agents/claude.svg';
import grokLogo from '../assets/agents/grokbot.svg';
import museLogo from '../assets/agents/muse.svg';
import openaiLogo from '../assets/agents/openai.png';
import { errorMessage } from '../lib/api';
import { dateTime, scopeLabel, timeAgo } from '../lib/format';
import { useAction, useDocumentTitle, useQuery } from '../lib/hooks';
import { useCompany } from '../state/company';
import { Icon, type IconName } from '../ui/Icon';
import { Modal, useConfirm, useToast } from '../ui/overlay';
import { Badge, Button, Card, CopyButton, CopyField, cx, EmptyState, ErrorState, Field, FormError, IconButton, Input, Notice, PageHeader, SkeletonRows } from '../ui/primitives';

type AgentKey = 'claude' | 'muse' | 'codex' | 'grok' | 'other';

/** Each agent, and whether it signs in through Ducat's consent screen or carries a key. */
const AGENTS: { key: AgentKey; name: string; detail: string; logo?: string; icon?: IconName; needsKey: boolean }[] = [
  { key: 'claude', name: 'Claude', detail: 'Desktop, web and phone', logo: claudeLogo, needsKey: false },
  { key: 'muse', name: 'Muse', detail: 'Set up in a chat', logo: museLogo, needsKey: false },
  { key: 'codex', name: 'Codex', detail: 'OpenAI’s coding agent', logo: openaiLogo, needsKey: true },
  { key: 'grok', name: 'Grok Bot', detail: 'Desktop app', logo: grokLogo, needsKey: false },
  { key: 'other', name: 'Another agent', detail: 'Anything that speaks MCP', icon: 'plug', needsKey: true },
];

const STARTER_PROMPT = 'Use Ducat to tell me how much cash we have, what we spent last month by category, and which transactions still need a category.';
const KEY_PLACEHOLDER = 'YOUR_API_KEY';

/** A message to paste into Claude that connects it to these books with a new key. */
function connectPrompt(mcpUrl: string, token: string, companyName: string): string {
  return [
    `Connect to Ducat, the accounting system for ${companyName}. It is an MCP server over streamable HTTP.`,
    '',
    `MCP server URL: ${mcpUrl}`,
    `Header: Authorization: Bearer ${token}`,
    '',
    'If you are Claude Code, add it by running:',
    `claude mcp add --transport http ducat ${mcpUrl} --header "Authorization: Bearer ${token}"`,
    '',
    'Otherwise add it as an MCP server with that URL and header. Then call get_company and tell me what you can see in the books.',
    'Treat the key like a password: do not print it again or save it anywhere else.',
  ].join('\n');
}

function CodeBlock({ label, value }: { label: string; value: string }) {
  return (
    <div className="code-card">
      <div className="code-card-head">
        <span>{label}</span>
        <CopyButton text={value} label="Copy" />
      </div>
      <pre className="code-card-body">
        <code>{value}</code>
      </pre>
    </div>
  );
}

interface Step {
  title: string;
  body: ReactNode;
}

function AgentLogo({ agent, size = 28 }: { agent: (typeof AGENTS)[number]; size?: number }) {
  return (
    <span className="agent-logo" style={{ width: size, height: size }}>
      {agent.logo ? <img src={agent.logo} alt="" /> : <Icon name={agent.icon ?? 'code'} size={Math.round(size * 0.6)} />}
    </span>
  );
}

export function ApiKeys() {
  const { api, isOwner, canPost, company } = useCompany();
  useDocumentTitle('API keys');
  const toast = useToast();
  const confirm = useConfirm();
  const query = useQuery(() => api.tokens(), [api]);

  // the form for a new key; `then` is the setup guide to come back to once the key exists
  const [creating, setCreating] = useState<{ then: AgentKey | null } | null>(null);
  const [name, setName] = useState('');
  const [propose, setPropose] = useState(true);
  const [post, setPost] = useState(false);
  // a key is shown once, straight after it is made; the guides fill it in until the page is left
  const [created, setCreated] = useState<{ name: string; token: string } | null>(null);
  const [showing, setShowing] = useState<{ then: AgentKey | null } | null>(null);
  const [guide, setGuide] = useState<AgentKey | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const action = useAction();

  // the agents sit in one row that slides; the arrows by the heading move it a tile at a time
  const row = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ back: false, on: false });
  const measure = useCallback(() => {
    const el = row.current;
    if (!el) return;
    const back = el.scrollLeft > 1;
    const on = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setMore((was) => (was.back === back && was.on === on ? was : { back, on }));
  }, []);
  useEffect(() => {
    const el = row.current;
    if (!el) return;
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [measure]);
  const step = (direction: 1 | -1) => {
    const el = row.current;
    const tile = el?.firstElementChild as HTMLElement | null;
    if (!el || !tile) return;
    const gap = parseFloat(getComputedStyle(el).columnGap) || 0;
    el.scrollBy({ left: direction * (tile.offsetWidth + gap), behavior: 'smooth' });
  };

  const mcpUrl = query.data?.mcpUrl ?? '';
  const local = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(mcpUrl);
  const key = created?.token ?? KEY_PLACEHOLDER;

  const startCreating = (then: AgentKey | null = null) => {
    setGuide(null);
    setName('');
    setPropose(true);
    setPost(false);
    action.setError(null);
    setCreating({ then });
  };

  const create = () =>
    action.run(async () => {
      const scopes: Scope[] = ['ledger:read'];
      if (propose && canPost) scopes.push('ledger:propose');
      if (post && isOwner) scopes.push('ledger:post');
      const label = name.trim();
      const result = await api.createToken(label, scopes);
      setCreated({ name: label, token: result.token });
      setShowing({ then: creating?.then ?? null });
      setCreating(null);
      await query.reload();
    });

  const revoke = async (token: ApiToken) => {
    const label = token.name ?? token.clientName ?? 'this access';
    const ok = await confirm({
      title: `Revoke ${label}?`,
      body:
        token.kind === 'oauth_access'
          ? 'The app is signed out of Ducat straight away. It can ask to connect again, and you would have to allow it.'
          : 'Anything using this key stops working straight away. This cannot be undone; you would need to create a new key.',
      confirmLabel: 'Revoke',
      danger: true,
    });
    if (!ok) return;
    setRevoking(token.id);
    try {
      await api.revokeToken(token.id);
      await query.reload();
      toast({ tone: 'success', title: `Revoked ${label}` });
    } catch (err) {
      toast({ tone: 'error', title: 'Could not revoke', body: errorMessage(err) });
    } finally {
      setRevoking(null);
    }
  };

  const keyStep = (then: AgentKey): Step => ({
    title: 'Create a key',
    body: created ? (
      <p className="muted">
        Your key “{created.name}” is filled in below. It is shown only until you leave this page, so finish the setup now or keep the key somewhere safe.
      </p>
    ) : (
      <>
        <p className="muted">Read access is enough for questions and reports. Add Propose to let the agent suggest categories and entries for you to approve.</p>
        <div>
          <Button icon="key" onClick={() => startCreating(then)}>
            Create a key
          </Button>
        </div>
      </>
    ),
  });
  const tryStep = (where: string): Step => ({
    title: 'Ask your first question',
    body: (
      <>
        <p className="muted">{where}</p>
        <CodeBlock label="Starter prompt" value={STARTER_PROMPT} />
      </>
    ),
  });
  const replaceNote = created ? null : <p className="muted small">Replace {KEY_PLACEHOLDER} with your key.</p>;

  const steps = (agent: AgentKey): Step[] => {
    if (agent === 'claude') {
      return [
        {
          title: 'Add Ducat as a connector',
          body: (
            <>
              <p className="muted">In Claude, open Settings, then Connectors, and choose Add custom connector. Name it Ducat and paste this server URL.</p>
              <CodeBlock label="Server URL" value={mcpUrl} />
              {local && (
                <Notice tone="warn">
                  This server is only reachable from your own computer. Claude connects from Anthropic’s servers, so it needs a publicly reachable URL, not
                  localhost.
                </Notice>
              )}
            </>
          ),
        },
        {
          title: 'Sign in and choose your company',
          body: <p className="muted">Claude opens Ducat’s consent screen. Sign in, pick the company and what Claude may do, then press Allow. No key is needed.</p>,
        },
        tryStep('Start a new chat in Claude, turn on the Ducat connector, and paste this.'),
      ];
    }
    if (agent === 'muse') {
      return [
        {
          title: 'Ask Muse to add Ducat',
          body: (
            <>
              <p className="muted">Muse has no form for adding a connector by its URL: it sets one up when you ask it to. Open Muse, start a chat and send this.</p>
              <CodeBlock label="Message to send Muse" value={`Create a custom connector called Ducat. It is a hosted MCP server over streamable HTTP at ${mcpUrl}`} />
              {local && (
                <Notice tone="warn">
                  This server is only reachable from your own computer. Muse connects from its own servers, so it needs a publicly reachable URL, not localhost.
                </Notice>
              )}
            </>
          ),
        },
        {
          title: 'Sign in and choose your company',
          body: <p className="muted">Follow Muse’s prompts. It opens Ducat’s consent screen: sign in, pick the company and what Muse may do, then press Allow. No key is needed.</p>,
        },
        tryStep('In the same chat, or a new one with the Ducat connector on, paste this.'),
      ];
    }
    if (agent === 'codex') {
      return [
        keyStep(agent),
        {
          title: 'Add Ducat to Codex',
          body: (
            <>
              <p className="muted">Codex reads the key from your environment. Put the first line in your shell profile so it is there every time, then run the second.</p>
              <CodeBlock label="Terminal" value={`export DUCAT_API_KEY="${key}"\n\ncodex mcp add ducat \\\n  --url ${mcpUrl} \\\n  --bearer-token-env-var DUCAT_API_KEY`} />
              {replaceNote}
            </>
          ),
        },
        tryStep('Start a new Codex session and paste this.'),
      ];
    }
    if (agent === 'grok') {
      return [
        {
          title: 'Add Ducat as a connector',
          body: (
            <>
              <p className="muted">
                In the Grok Bot desktop app, open Connect apps and choose Add a custom connector at the bottom. Name it Ducat, set Type to Remote HTTPS, paste
                this as the Server URL, then choose Add plugin.
              </p>
              <CodeBlock label="Server URL" value={mcpUrl} />
              {local && (
                <Notice tone="warn">
                  This server is only reachable from your own computer. Grok Bot connects from its own servers, so it needs a publicly reachable URL, not
                  localhost.
                </Notice>
              )}
            </>
          ),
        },
        {
          title: 'Sign in and choose your company',
          body: <p className="muted">When Grok Bot asks you to Authorize, sign in to Ducat, pick the company and what Grok Bot may do, then press Allow. No key is needed.</p>,
        },
        tryStep('Start a new chat in Grok Bot and paste this.'),
      ];
    }
    return [
      keyStep(agent),
      {
        title: 'Point your agent at Ducat',
        body: (
          <>
            <p className="muted">Ducat is a remote MCP server over streamable HTTP. Give your agent the server URL, and send the key as a bearer token on every request.</p>
            <CodeBlock label="Server URL" value={mcpUrl} />
            <CodeBlock label="Header" value={`Authorization: Bearer ${key}`} />
            {replaceNote}
          </>
        ),
      },
      tryStep('Start a new conversation with your agent and paste this.'),
    ];
  };

  const tokens = query.data?.tokens ?? [];
  const guideAgent = AGENTS.find((a) => a.key === guide);

  return (
    <>
      <PageHeader title="Connect your agent" />

      <section className="agents-section">
        <div className="agents-section-head">
          <h2>API keys</h2>
          <Button variant="primary" icon="plus" onClick={() => startCreating()}>
            Create key
          </Button>
        </div>
        <Card flush>
          {query.loading ? (
            <SkeletonRows rows={2} />
          ) : query.error !== undefined ? (
            <ErrorState error={query.error} onRetry={() => void query.reload()} />
          ) : tokens.length === 0 ? (
            <EmptyState icon="key" title="No keys yet" columns={['Name', 'Type', 'Access', 'Last used', 'Created']} />
          ) : (
            <div className="table-scroll">
              <table className="table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Type</th>
                    <th>Access</th>
                    <th>Last used</th>
                    <th>Created</th>
                    <th className="col-actions" aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {tokens.map((t) => (
                    <tr key={t.id} className={cx(revoking === t.id && 'is-busy')}>
                      <td>{t.name ?? t.clientName ?? 'Unnamed'}</td>
                      <td className="muted">{t.kind === 'oauth_access' ? 'Connected app' : t.kind === 'api_token' ? 'API key' : t.kind}</td>
                      <td>
                        <span className="scope-list">
                          {t.scopes.map((s) => (
                            <Badge key={s} tone={s === 'ledger:post' ? 'warn' : 'neutral'}>
                              {scopeLabel(s)}
                            </Badge>
                          ))}
                        </span>
                      </td>
                      <td className="muted nowrap">{t.lastUsedAt ? timeAgo(t.lastUsedAt) : 'Never'}</td>
                      <td className="muted nowrap">{dateTime(t.createdAt)}</td>
                      <td className="col-actions">
                        <Button size="sm" variant="ghost" onClick={() => void revoke(t)} disabled={revoking === t.id}>
                          Revoke
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </section>

      <section className="agents-section">
        <div className="agents-section-head">
          <h2>Connect to agent</h2>
          <div className="agent-arrows">
            <IconButton icon="chevronLeft" label="Earlier agents" disabled={!more.back} onClick={() => step(-1)} />
            <IconButton icon="chevronRight" label="More agents" disabled={!more.on} onClick={() => step(1)} />
          </div>
        </div>
        <div className="agent-row" ref={row} onScroll={measure}>
          {AGENTS.map((agent) => (
            <button key={agent.key} type="button" className="agent-tile" onClick={() => setGuide(agent.key)} disabled={!mcpUrl}>
              <AgentLogo agent={agent} />
              <span className="agent-tile-text">
                <span className="agent-tile-name">{agent.name}</span>
                <span className="agent-tile-detail">{agent.detail}</span>
              </span>
              <Icon name="chevronRight" size={15} />
            </button>
          ))}
        </div>
        <Card>
          <CopyField label="MCP server URL" value={mcpUrl} />
        </Card>
      </section>

      {creating && (
        <Modal
          title="Create API key"
          onClose={() => setCreating(null)}
          busy={action.busy}
          footer={
            <>
              <Button onClick={() => setCreating(null)} disabled={action.busy}>
                Cancel
              </Button>
              <Button variant="primary" form="new-key" type="submit" busy={action.busy} disabled={!name.trim()}>
                Create key
              </Button>
            </>
          }
        >
          <form
            id="new-key"
            className="form"
            onSubmit={(e) => {
              e.preventDefault();
              if (name.trim()) void create();
            }}
          >
            <Field label="Name" hint="Where it will be used, so you can recognise it later.">
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Codex on my laptop" maxLength={80} data-autofocus />
            </Field>
            <fieldset className="scopes">
              <legend className="field-label">Access</legend>
              <label className="check-row is-locked">
                <input type="checkbox" className="checkbox" checked disabled readOnly />
                <span>
                  <span className="check-row-title">Read</span>
                  <span className="check-row-detail">See accounts, transactions, entries and reports. Always included.</span>
                </span>
              </label>
              <label className={cx('check-row', !canPost && 'is-locked')}>
                <input type="checkbox" className="checkbox" checked={propose && canPost} disabled={!canPost} onChange={(e) => setPropose(e.target.checked)} />
                <span>
                  <span className="check-row-title">Propose</span>
                  <span className="check-row-detail">Suggest categories and entries as proposals for a person to approve.</span>
                </span>
              </label>
              <label className={cx('check-row', 'check-row-danger', !isOwner && 'is-locked')}>
                <input type="checkbox" className="checkbox" checked={post && isOwner} disabled={!isOwner} onChange={(e) => setPost(e.target.checked)} />
                <span>
                  <span className="check-row-title">
                    Post <Badge tone="warn">No review</Badge>
                  </span>
                  <span className="check-row-detail">
                    {isOwner
                      ? 'Lets the agent post to the ledger directly, without anyone approving it first. Only for automation you fully trust.'
                      : 'Only an owner can create a key that posts to the ledger.'}
                  </span>
                </span>
              </label>
            </fieldset>
            {post && isOwner && <Notice tone="warn">Whoever holds this key can write journal entries to {company.name} with no approval step.</Notice>}
            <FormError message={action.error} />
          </form>
        </Modal>
      )}

      {showing && created && (
        <Modal
          title="Copy your key"
          description={`“${created.name}” is shown once. Copy it now; Ducat keeps no copy you can read later.`}
          onClose={() => {
            setGuide(showing.then);
            setShowing(null);
          }}
          footer={
            <Button
              variant="primary"
              onClick={() => {
                setGuide(showing.then);
                setShowing(null);
              }}
            >
              {showing.then ? 'Continue setup' : 'I have saved it'}
            </Button>
          }
        >
          <CopyField value={created.token} secret />
          <div className="connect-prompt">
            <p className="connect-prompt-title">Or paste this to Claude</p>
            <p className="connect-prompt-detail">It has your key and Ducat’s MCP address, and tells Claude how to connect. It works best in Claude Code or another agent that can run commands.</p>
            <CodeBlock label="Prompt" value={connectPrompt(mcpUrl, created.token, company.name)} />
          </div>
        </Modal>
      )}

      {guideAgent && (
        <Modal title={`Connect ${guideAgent.name}`} onClose={() => setGuide(null)} width={600}>
          <ol className="guide-steps">
            {steps(guideAgent.key).map((step, index) => (
              <li key={step.title} className="guide-step">
                <span className="guide-step-number">{index + 1}</span>
                <div className="guide-step-body">
                  <h3>{step.title}</h3>
                  {step.body}
                </div>
              </li>
            ))}
          </ol>
        </Modal>
      )}
    </>
  );
}
