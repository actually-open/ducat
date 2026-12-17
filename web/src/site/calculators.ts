/**
 * The free calculators: what each asks for and how it answers. The page is written out with the answer to the
 * starting values already in it; startCalculators then keeps it up to date as someone types.
 */

export interface Calculator {
  inputs: { key: string; label: string; value: number; unit?: '$' | '%' }[];
  /** The first answer is the one shown large. */
  compute: (v: Record<string, number>) => { label: string; value: string }[];
}

const money = (n: number, cents = true) =>
  n.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 });
export const dollars = (n: number) => money(n, false);
export const percent = (n: number) => `${(n * 100).toLocaleString('en-US', { maximumFractionDigits: 1 })}%`;
export const runway = (cash: number, burn: number) => {
  if (burn <= 0) return 'Not burning cash';
  const months = (cash / burn).toLocaleString('en-US', { maximumFractionDigits: 1 });
  return `${months} ${months === '1' ? 'month' : 'months'}`;
};

export const CALCULATORS = {
  runway: {
    inputs: [
      { key: 'cash', label: 'Cash in the bank', value: 600000, unit: '$' },
      { key: 'out', label: 'Cash spent each month', value: 90000, unit: '$' },
      { key: 'in', label: 'Cash received each month', value: 40000, unit: '$' },
    ],
    compute: ({ cash = 0, out = 0, in: received = 0 }) => {
      const burn = out - received;
      return [
        { label: 'Runway', value: runway(cash, burn) },
        { label: 'Net burn', value: `${money(Math.max(burn, 0), false)} a month` },
        { label: 'Runway if you cut spending by 10%', value: runway(cash, out * 0.9 - received) },
      ];
    },
  },
  'break-even': {
    inputs: [
      { key: 'fixed', label: 'Fixed costs each month', value: 6000, unit: '$' },
      { key: 'price', label: 'Price per unit', value: 50, unit: '$' },
      { key: 'cost', label: 'Variable cost per unit', value: 20, unit: '$' },
    ],
    compute: ({ fixed = 0, price = 0, cost = 0 }) => {
      const each = price - cost;
      const units = Math.ceil(fixed / each);
      const ok = each > 0;
      return [
        { label: 'Break-even', value: ok ? `${units.toLocaleString('en-US')} ${units === 1 ? 'unit' : 'units'} a month` : 'Price must be above cost' },
        { label: 'Sales at break-even', value: ok ? money(units * price) : '–' },
        { label: 'Each sale contributes', value: money(each) },
      ];
    },
  },
  'gross-margin': {
    inputs: [
      { key: 'revenue', label: 'Revenue', value: 50000, unit: '$' },
      { key: 'cogs', label: 'Cost of goods sold', value: 20000, unit: '$' },
    ],
    compute: ({ revenue = 0, cogs = 0 }) => [
      { label: 'Gross margin', value: revenue > 0 ? percent((revenue - cogs) / revenue) : '–' },
      { label: 'Gross profit', value: money(revenue - cogs) },
      { label: 'Markup on cost', value: cogs > 0 ? percent((revenue - cogs) / cogs) : '–' },
    ],
  },
  'stripe-fees': {
    inputs: [
      { key: 'amount', label: 'Amount you charge', value: 100, unit: '$' },
      { key: 'rate', label: 'Percentage fee', value: 2.9, unit: '%' },
      { key: 'fixed', label: 'Fixed fee per charge', value: 0.3, unit: '$' },
    ],
    compute: ({ amount = 0, rate = 0, fixed = 0 }) => {
      const fee = amount > 0 ? Math.round(amount * rate + fixed * 100) / 100 : 0;
      return [
        { label: 'You receive', value: money(amount - fee) },
        { label: 'Fee', value: money(fee) },
        { label: `To receive the full ${money(amount)}, charge`, value: rate < 100 ? money((amount + fixed) / (1 - rate / 100)) : '–' },
      ];
    },
  },
} satisfies Record<string, Calculator>;

export type CalculatorId = keyof typeof CALCULATORS;

/** Answer for the starting values. */
export function startingAnswer(id: CalculatorId) {
  const calculator: Calculator = CALCULATORS[id];
  return calculator.compute(Object.fromEntries(calculator.inputs.map((input) => [input.key, input.value])));
}

/** Bring every calculator on the page to life. */
export function startCalculators(): () => void {
  const stop = new AbortController();
  for (const form of document.querySelectorAll<HTMLFormElement>('form[data-calculator]')) {
    const calculator: Calculator | undefined = CALCULATORS[form.dataset.calculator as CalculatorId];
    if (!calculator) continue;
    const update = () => {
      const values = Object.fromEntries(
        calculator.inputs.map(({ key }) => {
          const typed = Number(form.querySelector<HTMLInputElement>(`[name="${key}"]`)?.value);
          return [key, Number.isFinite(typed) && typed > 0 ? typed : 0];
        }),
      );
      calculator.compute(values).forEach((line, i) => {
        form.querySelector(`[data-label="${i}"]`)!.textContent = line.label;
        form.querySelector(`[data-answer="${i}"]`)!.textContent = line.value;
      });
    };
    // The browser restores the defaults after dispatching the reset event.
    form.addEventListener('reset', () => requestAnimationFrame(update), { signal: stop.signal });
    form.addEventListener('input', update, { signal: stop.signal });
    form.addEventListener('submit', (e) => e.preventDefault(), { signal: stop.signal });
    update(); // a browser may have kept what was typed before a reload
  }
  return () => stop.abort();
}
