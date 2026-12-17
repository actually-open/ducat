import { dollars, runway } from './calculators';

export const budget = { cash: 1240000, received: 38000, spending: 118000 };

/** Shared by the standalone HTML and React. All examples are already in the HTML. */
export function startStories() {
  const controller = new AbortController();
  const options = { signal: controller.signal };

  for (const deck of document.querySelectorAll<HTMLElement>('[data-deck]')) {
    const views = deck.querySelectorAll<HTMLElement>('[data-view]');
    const choices = deck.querySelectorAll<HTMLButtonElement>('[data-choice]');
    const select = (index: number) => {
      deck.dataset.index = String(index);
      choices.forEach((button, i) => button.setAttribute('aria-pressed', String(i === index)));
      views.forEach((view) => { view.hidden = Number(view.dataset.view) !== index; });
    };
    choices.forEach((button, i) => button.addEventListener('click', () => select(i), options));
  }

  // Keep the image URL as a normal link for modified clicks and script-free pages.
  const viewer = document.querySelector<HTMLDialogElement>('.screen-viewer');
  if (viewer?.showModal) {
    for (const link of document.querySelectorAll<HTMLAnchorElement>('.screen-preview, .site-shot')) {
      link.addEventListener('click', (event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        const image = new Image();
        image.alt = link.querySelector('img')!.alt;
        image.src = link.href;
        viewer.append(image);
        viewer.showModal();
      }, options);
    }
    viewer.addEventListener('click', (event) => {
      if (event.target === viewer) viewer.close();
    }, options);
    viewer.addEventListener('close', () => viewer.querySelector('img')?.remove(), options);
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
