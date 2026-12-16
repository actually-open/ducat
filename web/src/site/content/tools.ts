import type { ToolPage } from '../types';

export const TOOLS: ToolPage[] = [
  {
    kind: 'tool', path: '/tools/runway-calculator', name: 'Runway calculator', calculator: 'runway',
    title: 'Startup Runway and Burn Rate Calculator',
    description: 'Free runway calculator. Enter cash, monthly spending and monthly receipts to see net burn, months of runway and what a 10% cut would add.',
    h1: 'Runway calculator',
    lede: 'See how many months your cash will last at today’s burn rate.',
    formula: 'Runway = cash ÷ (cash spent each month − cash received each month)',
    notes: [
      'Use an average of the last three months. One month with an annual bill or a late customer payment will mislead you.',
      'Leave investor money out of cash received. Put it in the bank balance instead.',
      'Add hires and contracts you have agreed to, even if they have not started costing you yet.',
    ],
    faq: [
      { question: 'How much runway should a startup have?', answer: 'Many founders raise enough for 18 to 24 months and start the next raise with nine to twelve left. The right number depends on how long a round takes you and how easily you could cut costs.' },
      { question: 'Should I use gross or net burn?', answer: 'Net burn for runway, because it counts what customers pay you. Also look at gross burn, which shows how exposed you are if that revenue stops.' },
    ],
    related: ['/glossary/runway', '/glossary/burn-rate', '/industries/startups'],
  },
  {
    kind: 'tool', path: '/tools/break-even-calculator', name: 'Break-even calculator', calculator: 'break-even',
    title: 'Break-Even Point Calculator for Small Business',
    description: 'Free break-even calculator. Enter fixed costs, price and cost per unit to see how many sales you need each month before you make a profit.',
    h1: 'Break-even calculator',
    lede: 'See how many units you need to sell each month before you start making money.',
    formula: 'Break-even units = fixed costs ÷ (price − variable cost per unit)',
    notes: [
      'Fixed costs stay the same when you sell one more: rent, salaries, software, insurance.',
      'Variable costs come with each sale: materials, shipping, payment fees, commissions.',
      'Try a lower price before you run a sale. A small discount can raise the number of units you need by a lot.',
    ],
    faq: [
      { question: 'Can a service business use this?', answer: 'Yes. Use an hour, a project or a client as the unit, and the cost of the people who deliver it as the variable cost.' },
      { question: 'Why does the answer round up?', answer: 'You cannot sell part of a unit, so break-even is the first whole unit that covers your fixed costs.' },
    ],
    related: ['/glossary/break-even-point', '/glossary/operating-expenses', '/tools/gross-margin-calculator'],
  },
  {
    kind: 'tool', path: '/tools/gross-margin-calculator', name: 'Gross margin calculator', calculator: 'gross-margin',
    title: 'Gross Margin and Markup Calculator',
    description: 'Free gross margin calculator. Enter revenue and cost of goods sold to see margin, gross profit and markup, and how margin and markup differ.',
    h1: 'Gross margin calculator',
    lede: 'Turn revenue and direct costs into margin, gross profit and markup.',
    formula: 'Gross margin = (revenue − cost of goods sold) ÷ revenue',
    notes: [
      'Margin is profit as a share of the price. Markup is profit as a share of the cost. A 50% markup is a 33.3% margin.',
      'Count only direct costs in cost of goods sold. Rent, marketing and office salaries belong further down.',
      'Use the same period for both numbers, after refunds.',
    ],
    faq: [
      { question: 'What is a good gross margin?', answer: 'It depends on the business. Software is often above 70%, while grocers run far lower. Your own trend and your closest competitors tell you more than an average.' },
      { question: 'Do payment fees count as cost of goods sold?', answer: 'Companies do it both ways. Choose one and keep to it, so your months can be compared.' },
    ],
    related: ['/glossary/gross-margin', '/glossary/cost-of-goods-sold', '/tools/break-even-calculator'],
  },
  {
    kind: 'tool', path: '/tools/stripe-fee-calculator', name: 'Stripe fee calculator', calculator: 'stripe-fees',
    title: 'Stripe Fee Calculator: What You Keep',
    description: 'Free Stripe fee calculator. See the fee on a charge, what reaches your balance and how much to charge to receive an exact amount after fees.',
    h1: 'Stripe fee calculator',
    lede: 'See what you keep from a charge, and what to charge if you need an exact amount.',
    formula: 'Fee = charge × percentage + fixed fee',
    notes: [
      'It starts with 2.9% plus 30 cents, Stripe’s standard US rate for online card payments. Check your own rate, since in-person, international and currency conversion fees differ.',
      'The fixed fee matters most on small charges. On $5 it is 6% of the sale before the percentage.',
      'Adding a surcharge for cards is restricted in some states and by card networks. Check before you pass fees on.',
    ],
    faq: [
      { question: 'Does Stripe return the fee when I refund?', answer: 'Generally no. Stripe keeps the original processing fee on a refunded charge, so a full refund still costs you the fee.' },
      { question: 'How do I record Stripe fees?', answer: 'Book the full charge as revenue and the fee as an expense. Ducat does this for you when you connect Stripe.' },
    ],
    related: ['/guides/how-to-record-stripe-payouts', '/integrations/stripe', '/industries/ecommerce'],
  },
];
