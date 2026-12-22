import { type Dispatch, type SetStateAction, useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { errorMessage } from '../lib/api';
import { useCompany } from '../state/company';
import { Icon } from '../ui/Icon';
import { Markdown } from '../ui/Markdown';
import { Drawer } from '../ui/overlay';
import { Button, IconButton, Notice, Spinner } from '../ui/primitives';

export interface AskMessage {
  role: 'user' | 'assistant';
  content: string;
  /** Shown in the thread but never sent back as history. */
  kind?: 'error' | 'unconfigured';
}

const STARTERS = [
  'How much cash do we have, and how long will it last?',
  'What were our five biggest expenses last month?',
  'Summarize profit and loss for this quarter.',
  'Which transactions still need a category?',
];

export function AskPanel({
  messages,
  setMessages,
  seed,
  onSeedUsed,
  onClose,
}: {
  messages: AskMessage[];
  setMessages: Dispatch<SetStateAction<AskMessage[]>>;
  seed: { id: number; question: string } | null;
  onSeedUsed: () => void;
  onClose: () => void;
}) {
  const { api, company, path } = useCompany();
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const current = useRef(messages);
  current.current = messages;
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const send = useCallback(
    async (question: string) => {
      const text = question.trim();
      if (!text) return;
      const history = current.current
        .filter((m) => !m.kind)
        .slice(-20)
        .map(({ role, content }) => ({ role, content: content.slice(0, 8000) }));
      setMessages((list) => [...list, { role: 'user', content: text }]);
      setDraft('');
      setBusy(true);
      try {
        const result = await api.ask(text.slice(0, 4000), history);
        if (!result.configured || result.answer == null) {
          setMessages((list) => [...list, { role: 'assistant', content: '', kind: 'unconfigured' }]);
        } else {
          setMessages((list) => [...list, { role: 'assistant', content: result.answer ?? '' }]);
        }
      } catch (err) {
        setMessages((list) => [...list, { role: 'assistant', content: errorMessage(err), kind: 'error' }]);
      } finally {
        if (alive.current) {
          setBusy(false);
          input.current?.focus();
        }
      }
    },
    [api, setMessages],
  );

  // a question handed over from the command palette is sent once
  const usedSeed = useRef<number | null>(null);
  useEffect(() => {
    if (seed && usedSeed.current !== seed.id) {
      usedSeed.current = seed.id;
      onSeedUsed();
      void send(seed.question);
    }
  }, [seed, send, onSeedUsed]);

  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [messages, busy]);

  const lastUser = [...messages].reverse().find((m) => m.role === 'user');

  return (
    <Drawer
      title={
        <span className="ask-title">
          <Icon name="sparkle" size={17} />
          Ask Ducat
        </span>
      }
      onClose={onClose}
      width={480}
      modal={false}
      footer={
        <form
          className="ask-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy) void send(draft);
          }}
        >
          <textarea
            ref={input}
            className="input ask-input"
            data-autofocus
            rows={2}
            value={draft}
            maxLength={4000}
            placeholder="Ask about your books"
            aria-label="Your question"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (!busy) void send(draft);
              }
            }}
          />
          <Button variant="primary" type="submit" icon="send" disabled={!draft.trim() || busy}>
            Send
          </Button>
        </form>
      }
    >
      <div className="ask-thread">
        {messages.length === 0 && !busy && !company.features.ask && (
          <Notice tone="warn" title="Ask Ducat is not connected yet">
            It needs an AI model. An owner can connect your company’s own Claude, ChatGPT or OpenRouter account in{' '}
            <Link to={path('settings/ai')} className="link">
              Settings, AI Integrations
            </Link>
            , or{' '}
            <Link to={path('settings/plan')} className="link">
              choose a plan that includes AI
            </Link>
            . Until then, Reports and the ledger search answer most questions, and Claude can still work on these books through{' '}
            <Link to={path('api-keys')} className="link">
              Claude and agents
            </Link>
            .
          </Notice>
        )}
        {messages.length === 0 && !busy && company.features.ask && (
          <div className="ask-empty">
            <p className="muted">Try one of these, or ask in your own words.</p>
            <div className="ask-starters">
              {STARTERS.map((s) => (
                <button key={s} type="button" className="ask-starter" onClick={() => void send(s)}>
                  {s}
                  <Icon name="arrowRight" size={14} />
                </button>
              ))}
            </div>
          </div>
        )}
        {messages.map((m, i) =>
          m.role === 'user' ? (
            <div key={i} className="ask-msg ask-msg-user">
              {m.content}
            </div>
          ) : m.kind === 'unconfigured' ? (
            <Notice key={i} tone="warn" title="Ask Ducat has no model yet">
              It needs an AI model. An owner can connect Claude, ChatGPT or OpenRouter in{' '}
              <Link to={path('settings/ai')} className="link">
                Settings, AI Integrations
              </Link>
              . Everything else in Ducat works without it.
            </Notice>
          ) : m.kind === 'error' ? (
            <Notice
              key={i}
              tone="neg"
              title="That question did not get an answer"
              action={
                i === messages.length - 1 && lastUser ? (
                  <Button size="sm" onClick={() => void send(lastUser.content)} disabled={busy}>
                    Try again
                  </Button>
                ) : undefined
              }
            >
              {m.content}
            </Notice>
          ) : (
            <div key={i} className="ask-msg ask-msg-assistant">
              <Markdown text={m.content} />
            </div>
          ),
        )}
        {busy && (
          <div className="ask-msg ask-msg-assistant ask-thinking">
            <Spinner size={14} />
            <span>Reading the ledger…</span>
          </div>
        )}
      </div>
      {messages.length > 0 && !busy && (
        <div className="ask-clear">
          <IconButton icon="trash" label="Clear conversation" onClick={() => setMessages([])} />
        </div>
      )}
      <div ref={end} />
    </Drawer>
  );
}
