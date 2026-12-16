import type { Plan } from '@florin/shared';

/** What Ducat costs, for the front page and for Settings. The amounts charged are the prices in Stripe (pnpm stripe:setup). */
export const PLANS: { key: Plan; name: string; price: string; summary: string; features: string[] }[] = [
  {
    key: 'free',
    name: 'Free',
    price: '$0',
    summary: 'Bring your own AI.',
    features: ['Use your own agent or AI API key', 'Up to 3 bank, card or crypto connections', 'Import transactions by CSV'],
  },
  {
    key: 'pro',
    name: 'Pro',
    price: '$50',
    summary: 'We run the AI for you.',
    features: ['Unlimited AI, with no API key needed', 'Unlimited connections', 'Everything in Free'],
  },
  {
    key: 'verified',
    name: 'Verified',
    price: '$250',
    summary: 'A person reviews your books.',
    features: ['Verified review to close your books', 'Everything in Pro'],
  },
];
