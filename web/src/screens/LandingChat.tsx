import { useLayoutEffect, useRef, useState } from 'react';
import { Icon, Mark } from '../ui/Icon';

const CHANNELS = ['iMessage', 'Telegram'] as const;
type Channel = (typeof CHANNELS)[number];

type Message = { from: 'You' | 'Ducat'; text: string; time?: string } | { from: 'Ducat'; chart: true };

interface Example {
  messages: Message[];
  followUps: { question: string; answer: string }[];
}

const EXAMPLES: Record<Channel, Example> = {
  iMessage: {
    messages: [
      { from: 'You', text: 'can you chart our spending?' },
      { from: 'You', text: 'last 6 months, skip payroll' },
      { from: 'Ducat', chart: true },
      { from: 'Ducat', text: 'You spent $18,420 in November, up $3,100 from October. AWS accounts for $2,600 of that.' },
    ],
    followUps: [
      {
        question: 'what happened at aws?',
        answer: 'There’s a $2,500 Marketplace charge on Nov 8. Your usual AWS bill only went up $100.',
      },
      {
        question: 'and without that charge?',
        answer: '$15,920 without it. That’s $600 more than October.',
      },
    ],
  },
  Telegram: {
    messages: [
      { from: 'You', text: 'anything left to review?', time: '9:41' },
      { from: 'Ducat', text: 'Just 3 Uber rides from your trip to Austin. They add up to $84.20.', time: '9:41' },
      { from: 'Ducat', text: 'Should I put them under Travel?', time: '9:41' },
      { from: 'You', text: 'yes, all three', time: '9:42' },
      { from: 'Ducat', text: 'Done. I filed all 3 rides under Travel. Your review inbox is empty.', time: '9:42' },
    ],
    followUps: [
      {
        question: 'how much on travel this month?',
        answer: '$612 so far, including those rides. The other $527.80 was for flights.',
      },
    ],
  },
};

const SPENDING = [
  ['Jun', 9800],
  ['Jul', 12600],
  ['Aug', 10700],
  ['Sep', 14200],
  ['Oct', 15320],
  ['Nov', 18420],
] as const;

function SpendingChart() {
  return (
    <figure className="lp-chart">
      <figcaption>Monthly spending <span>Excl. payroll</span></figcaption>
      <div className="lp-bars">
        {SPENDING.map(([month, amount]) => (
          <div key={month}>
            <span className="lp-speaker">{month} ${amount.toLocaleString('en-US')}</span>
            <span className="lp-bar" aria-hidden="true" style={{ height: (amount / 20000) * 100 + '%' }}>
              <span>${(amount / 1000).toFixed(1)}k</span>
            </span>
            <span aria-hidden="true">{month}</span>
          </div>
        ))}
      </div>
    </figure>
  );
}

function ChannelIcon({ channel }: { channel: Channel }) {
  return channel === 'iMessage' ? (
    <svg width="19" height="19" viewBox="0 0 24 24" aria-hidden="true">
      <defs>
        <linearGradient id="lp-green" x2="0" y2="1">
          <stop stopColor="#58e773" />
          <stop offset="1" stopColor="#11bd3c" />
        </linearGradient>
      </defs>
      <rect width="24" height="24" rx="5.6" fill="url(#lp-green)" />
      <path fill="#fff" d="M12 4.5c-4.9 0-8.8 3.1-8.8 7 0 2.3 1.3 4.3 3.4 5.6-.2 1.1-.9 2-1.8 2.8 1.8-.1 3.5-.8 4.7-1.7.8.2 1.6.3 2.5.3 4.9 0 8.8-3.1 8.8-7s-3.9-7-8.8-7Z" />
    </svg>
  ) : (
    <svg width="19" height="19" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="12" fill="#26a5e4" />
      <path fill="#fff" d="m5 11.4 12.6-5c.8-.3 1.3 0 1.1 1.1L17 17.8c-.1.9-.7 1.1-1.5.6L11 15.1c-.6-.4-.5-.9 0-1.4l4.5-4.2c.3-.3 0-.5-.3-.3l-6.1 4c-.5.3-.9.4-1.5.2L5 12.6c-.9-.3-.9-.8 0-1.2Z" />
    </svg>
  );
}

/** A local, scripted exchange. The send button plays the suggested follow-up without sending a real message. */
function Conversation({ channel }: { channel: Channel }) {
  const [step, setStep] = useState(0);
  const thread = useRef<HTMLDivElement>(null);
  const telegram = channel === 'Telegram';
  const example = EXAMPLES[channel];
  const next = example.followUps[step];
  const messages = [...example.messages];
  for (const { question, answer } of example.followUps.slice(0, step)) {
    messages.push({ from: 'You', text: question, time: '9:43' }, { from: 'Ducat', text: answer, time: '9:43' });
  }

  useLayoutEffect(() => {
    const el = thread.current;
    if (el) el.scrollTop = step ? el.scrollHeight : 0;
  }, [step]);

  return (
    <div className="lp-chat" data-channel={channel}>
      <div className="lp-contact">
        {telegram && <Icon name="chevronLeft" size={27} strokeWidth={2.3} />}
        <Mark size={42} />
        <strong>Ducat</strong>
        {telegram && <span>bot</span>}
      </div>
      <div ref={thread} className="lp-thread" role="log" aria-label={channel + ' example conversation'}>
        <span className="lp-time">{telegram ? 'Today' : 'Today 9:41 AM'}</span>
        {messages.map((message, i) => {
          if ('chart' in message) return <SpendingChart key="chart" />;
          const { from, text, time } = message;
          return (
            <div className="lp-bubble" key={text} data-from={from} data-tail={messages[i + 1]?.from !== from}>
              <span className="lp-speaker">{from} </span>
              {text}
              {telegram && (
                <span className="lp-stamp">
                  {time}
                  {from === 'You' && (
                    <svg viewBox="0 0 17 10" width="16" height="10" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                      <path d="m1 5 4 4 7-8m-4 6 2 2 7-8" />
                    </svg>
                  )}
                </span>
              )}
            </div>
          );
        })}
      </div>
      <button
        className="lp-compose"
        type="button"
        data-sent={step > 0}
        data-replay={!next}
        onClick={() => setStep(next ? step + 1 : 0)}
        aria-label={next ? 'Try the follow-up “' + next.question + '”' : 'Replay conversation'}
      >
        {next ? (
          <>
            {next.question}
            <span>
              {telegram ? <Icon name="send" size={21} strokeWidth={2} /> : <Icon name="arrowRight" size={21} strokeWidth={2.5} />}
            </span>
          </>
        ) : (
          <><Icon name="refresh" size={18} /> Replay conversation</>
        )}
      </button>
    </div>
  );
}

export function LandingChat() {
  const [channel, setChannel] = useState<Channel>('iMessage');
  return (
    <div className="lp-demo">
      <div className="lp-channels" role="group" aria-label="Preview a conversation">
        {CHANNELS.map((name) => (
          <button key={name} type="button" aria-pressed={channel === name} onClick={() => setChannel(name)}>
            <ChannelIcon channel={name} />
            {name}
          </button>
        ))}
      </div>
      <Conversation key={channel} channel={channel} />
    </div>
  );
}
