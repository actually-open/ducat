import { dollars, runway } from './calculators';

export const budget = { cash: 1240000, received: 38000, spending: 118000 };

/** Shared by the standalone HTML and React. All examples are already in the HTML. */
export function startStories() {
  const controller = new AbortController();
  const options = { signal: controller.signal };

  for (const deck of document.querySelectorAll<HTMLElement>('[data-deck]')) {
    const views = deck.querySelectorAll<HTMLElement>('[data-view]');
    const choices = deck.querySelectorAll<HTMLButtonElement>('[data-choice]');
    const counter = deck.querySelector<HTMLElement>('[data-counter]');
    const size = Number(deck.dataset.deck);
    const select = (index: number) => {
      deck.dataset.index = String(index);
      choices.forEach((button, i) => button.setAttribute('aria-pressed', String(i === index)));
      views.forEach((view) => { view.hidden = Number(view.dataset.view) !== index; });
      if (counter) counter.textContent = `${index + 1} of ${size}`;
    };
    choices.forEach((button, i) => button.addEventListener('click', () => select(i), options));
    for (const button of deck.querySelectorAll<HTMLButtonElement>('[data-turn]')) {
      button.addEventListener('click', () => {
        select((Number(deck.dataset.index) + Number(button.dataset.turn) + size) % size);
      }, options);
    }
  }

  const slider = document.querySelector<HTMLInputElement>('#monthly-spending');
  if (slider) {
    const update = () => {
      const spending = slider.valueAsNumber;
      const burn = spending - budget.received;
      const percent = (spending - Number(slider.min)) / (Number(slider.max) - Number(slider.min));
      slider.style.setProperty('--pct', percent * 100 + '%');
      slider.setAttribute('aria-valuetext', dollars(spending) + ' per month');
      document.querySelector('[data-spending]')!.textContent = dollars(spending);
      document.querySelector('[data-burn]')!.textContent = dollars(burn);
      document.querySelector('[data-runway]')!.textContent = runway(budget.cash, burn);
    };
    slider.addEventListener('input', update, options);
    update();
  }
  return () => controller.abort();
}
