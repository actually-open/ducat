import type { Plan } from '@florin/shared';

/** What Ducat costs, for the front page and for Settings. The amounts charged are the prices in Stripe (pnpm stripe:setup). */
export const PLANS: { key: Plan; name: string; price: string; summary: string; features: string[] }[] = [
  {
    key: 'free',
    name: 'Free',
    price: '$0',
    summary: 'The software is free. You bring your AI.',
    features: ['Use your own agent or AI API key', 'Up to 3 bank, card or crypto connections', 'Import transactions by CSV'],
  },
  {
    key: 'pro',
    name: 'Pro',
    price: '$50',
    summary: 'You pay for our AI. No API key needed.',
    features: ['Unlimited use of our AI', 'Unlimited connections', 'Customer support', 'Everything in Free'],
  },
  {
    key: 'verified',
    name: 'Verified',
    price: '$250',
    summary: 'You pay for human review. Only needed if you want us to file your taxes for you.',
    features: ['A person reviews your books', 'We sign off on your books every month', 'Everything in Pro, including support'],
  },
];
