import { useEffect } from 'react';
import { Icon } from '../ui/Icon';
import { LOGOS } from './art';
import { startChecklist, startGlossarySearch } from './library-controls';
import { NAV } from './nav';
import { findPage } from './pages';
import type { Guide, HubPage, Page, Term } from './types';

const formatDate = (iso: string) => new Date(iso).toLocaleDateString('en-US', {
  month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC',
});

function Glossary({ terms }: { terms: Page[] }) {
  useEffect(startGlossarySearch, []);
  const groups: Record<string, Page[]> = {};
  for (const term of terms) (groups[term.name.charAt(0)] ??= []).push(term);
  const letters = Object.entries(groups);
  return (
    <div className="site-glossary">
      <div className="site-search" hidden>
        <label>
          <Icon name="search" size={18} />
          <input type="search" placeholder="Find a term" aria-label="Find a term" />
        </label>
        <output />
      </div>
      <nav className="site-alphabet" aria-label="Jump to a letter">
        {letters.map(([letter]) => <a key={letter} href={`#${letter}`}>{letter}</a>)}
      </nav>
      {letters.map(([letter, pages]) => (
        <section className="site-letter" key={letter} id={letter}>
          <h2>{letter}</h2>
          <ul>
            {pages.map((term) => (
              <li key={term.path}>
                <a href={term.path}>{term.name}<Icon name="arrowRight" size={17} /></a>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

export function Hub({ page }: { page: HubPage }) {
  const children = page.children.map(findPage).filter((p) => p !== undefined);
  const group = NAV.find((item) => item.path === page.path);
  return (
    <div className="site-directory lp-wrap">
      {page.path === '/glossary' ? (
        <Glossary terms={children} />
      ) : (
        <ul className="site-index" aria-label={page.name} data-directory={page.path.slice(1)}>
          {children.map((child) => {
            const link = group?.links.find((item) => item.path === child.path);
            const logo = LOGOS[child.path];
            return (
              <li key={child.path}>
                <a href={child.path}>
                  {logo ? <img src={logo} alt="" width="48" height="48" /> : <span className="site-vignette" aria-hidden="true" />}
                  <div>
                    <h2>{link?.label ?? child.name}</h2>
                    {link && <p>{link.text}</p>}
                    {child.kind === 'tool' && <p>{child.lede}</p>}
                    {child.kind === 'guide' && <p>{child.path.endsWith('-checklist') ? 'Checklist' : 'Guide'} · {child.sections.length} sections</p>}
                    {logo && child.kind === 'landing' && <p>{child.lede}</p>}
                  </div>
                  <Icon name="arrowRight" size={22} />
                </a>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export function GuideArticle({ page }: { page: Guide }) {
  const checklist = page.path.endsWith('-checklist');
  useEffect(startChecklist, [page.path]);
  return (
    <article className="lp-wrap">
      <div className="site-reading">
        <nav aria-label="In this guide">
          <strong>In this guide</strong>
          {checklist && (
            <div className="site-progress" hidden>
              <output />
              <progress aria-label="Checklist progress" />
            </div>
          )}
          {page.sections.map((section, i) => (
            <a href={`#section-${i + 1}`} key={section.title}>{section.title}</a>
          ))}
          <a href="#faq">Common questions</a>
        </nav>
        <div className="site-prose">
          <p className="site-answer">{page.lede}</p>
          <p className="site-byline">
            By Ducat <span>Updated <time dateTime={page.updated}>{formatDate(page.updated)}</time></span>
          </p>
          {page.sections.map((section, i) => (
            <section key={section.title} id={`section-${i + 1}`}>
              <h2>{section.title}</h2>
              {section.text?.map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
              {section.list && (
                <ul className={checklist ? 'site-checklist' : undefined}>
                  {section.list.map((line) => (
                    <li key={line}>{checklist ? <label><input type="checkbox" />{line}</label> : line}</li>
                  ))}
                </ul>
              )}
              {section.after && <p>{section.after}</p>}
            </section>
          ))}
          <p className="site-note">This guide is general information for US businesses. It is not tax, legal or accounting advice.</p>
        </div>
      </div>
    </article>
  );
}

export function Definition({ page }: { page: Term }) {
  const product = page.inDucat && findPage(page.inDucat.path);
  return (
    <article className="site-definition lp-wrap">
      <div className="site-prose">
        <p className="site-answer">{page.lede}</p>
        <p>{page.body}</p>
        {page.formula && <p className="site-formula">{page.formula}</p>}
        {page.inDucat && product && (
          <section>
            <h2>In Ducat</h2>
            <p>{page.inDucat.text}</p>
            <a className="site-text-link" href={product.path}>{product.name} <Icon name="arrowRight" /></a>
          </section>
        )}
      </div>
      <aside>
        <h2>Example</h2>
        <p>{page.example}</p>
      </aside>
    </article>
  );
}
