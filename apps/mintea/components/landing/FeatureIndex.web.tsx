import { useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import {
  featureCount, featureGuide, featureResource, featureTopics, matchingFeatures, mentionsPrivateDetails, type FeatureKey,
} from './featureGuide';
import { FeatureJournal } from './FeatureJournal.web';
import { LandingLink } from './LandingLink.web';

// On a phone the longest category would otherwise list seventeen names
// before the reader reaches the next button. Counts always come from the list.
const highlights: Record<FeatureKey, string> = {
  accounts: 'Balances and property',
  activity: 'Imports, splits and rules',
  budget: 'Limits and rollovers',
  bills: 'Schedules and renewals',
  goal: 'Goals and debt payoff',
  report: 'Cash flow and trends',
  investing: 'Holdings and returns',
  credit: 'Scores and card usage',
  privacy: 'App lock and sign-in',
};

const exampleSearches = ['Statement imports', 'Debt payoff', 'Receipt calculator'];

const resources = {
  web: {
    status: 'Mintea on the web', title: 'Try Mintea in your browser',
    description: 'Explore a sample budget without installing anything, signing in or connecting a bank.',
  },
  mobile: {
    status: 'Mintea on mobile', title: 'Try Mintea in your browser',
    description: 'Explore a sample budget on your phone or tablet without signing in. This page doesn’t offer iOS or Android downloads.',
  },
  bank: {
    status: 'Bank and card services', title: 'Contact your bank directly',
    description: 'Use the official app for your bank or card issuer, or call the number on your card or statement. Report lost or stolen cards right away. Mintea can’t open or close bank accounts, replace cards or reset bank passwords. Never send passwords or verification codes to Mintea support.',
  },
  safety: {
    status: 'Account safety', title: 'Keep account details private',
    description: 'Never share passwords, PINs or verification codes. Leave card and account numbers out of support messages. For help, open the provider’s official app or call the number on your card or statement. Act right away if you shared these details.',
  },
  policy: {
    status: 'Mintea privacy policy', title: 'How Mintea uses your data',
    description: 'Read what Mintea stores, who can see it and how to make a privacy request.',
  },
  support: {
    status: 'Help and contact options', title: 'How can we help?',
    description: 'Find answers, get back into your account or see how to reach us.',
  },
};

const icons: Record<FeatureKey, string> = {
  budget: 'M10 3a9 9 0 1 0 11 11H10ZM14 2v8h8a9 9 0 0 0-8-8Z',
  bills: 'M5 3l2 1.5L9.5 3 12 4.5 14.5 3 17 4.5 19 3v18l-2-1.5-2.5 1.5-2.5-1.5L9.5 21 7 19.5 5 21ZM9 9h6m-6 5h3',
  goal: 'M4 21V4C10-1 14 9 20 4v11C14 20 10 10 4 15',
  accounts: 'M4 7l13-4v4M4 7a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h15a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2ZM21 11h-5a2.5 2.5 0 0 0 0 5h5',
  activity: 'M3 7h17m-4-4 4 4-4 4m5 6H4m4 4-4-4 4-4',
  report: 'M3 20V10h4v10ZM10 20V4h4v16ZM17 20v-7h4v7Z',
  investing: 'M2.5 17.5 9 11l4.5 4.5 8-9M15 6h6.5v6.5',
  credit: 'M2 7a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2ZM2 10h20M6 15h4',
  privacy: 'M12 2 4 5v6c0 5 3.8 9 8 11 4.2-2 8-6 8-11V5ZM8 12l3 3 5-6',
};

export function FeatureIcon({ name }: { name: FeatureKey }) {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" stroke="currentColor" fill="none"
      strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={icons[name]} />
    </svg>
  );
}

export function jumpToFeature(id: string) {
  const target = document.getElementById(id);
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ block: 'start' });
}

export type FeatureIndexState = { search: string; expanded: readonly FeatureKey[] };
export type FeatureIndexHandle = { show: (key: FeatureKey) => void; snapshot: () => FeatureIndexState };

export function FeatureIndex({ ref, onExplore, returnGroup, initialIndex }: {
  ref?: Ref<FeatureIndexHandle>;
  initialIndex?: FeatureIndexState | undefined;
  onExplore: (key: FeatureKey) => void; returnGroup?: string | null | undefined;
}) {
  const [search, setSearch] = useState(initialIndex?.search ?? '');
  const input = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const alignResults = useRef(false);
  const [expanded, setExpanded] = useState<readonly FeatureKey[]>(() => initialIndex?.expanded ??
    featureGuide.filter(group => group.key === returnGroup).map(group => group.key));
  // Wait for React to replace the example button or reveal the requested
  // category before moving focus. A normal keystroke stays in the field.
  const requested = useRef<FeatureKey | 'results' | null>(null);
  useImperativeHandle(ref, () => ({
    // Filtering temporarily opens every match. Keep the reader's own
    // choices so clearing a restored search brings back exactly those groups.
    snapshot: () => ({ search, expanded }),
    show(key) {
      alignResults.current = false;
      requested.current = key;
      setSearch('');
      setExpanded(current => [...current.filter(item => item !== key), key]);
    },
  }), [search, expanded]);
  useLayoutEffect(() => {
    if (requested.current && (requested.current === 'results' || !search)) {
      jumpToFeature(requested.current === 'results' ? 'feature-groups' : 'feature-group-' + requested.current);
      requested.current = null;
    }
    // Filtering a long list can leave the first match above the viewport
    // or behind the search field. Use the same clearance as keyboard jumps.
    // Leave the page still while the beginning of the list is already visible.
    if (!alignResults.current) return;
    alignResults.current = false;
    const list = results.current;
    const pane = list?.closest('.mintea-landing');
    if (!list || !pane) return;
    const clearance = Number.parseFloat(getComputedStyle(list).scrollMarginTop) || 0;
    if (list.getBoundingClientRect().top + 1 < pane.getBoundingClientRect().top + clearance) {
      list.scrollIntoView({ block: 'start', behavior: 'instant' });
    }
  }, [search, expanded]);
  const showAll = expanded.length === featureGuide.length;
  const filtered = Boolean(search.trim());
  const groups = matchingFeatures(search);
  const count = groups.reduce((total, group) => total + group.tools.length, 0);
  const resource = count ? undefined : featureResource(search) ?? (mentionsPrivateDetails(search) ? 'safety' : undefined);
  const notice = resource === 'bank' || resource === 'safety';
  const info = resource && resources[resource];
  const showDemo = resource === 'mobile' || resource === 'web';
  const filter = (value: string) => {
    alignResults.current = value !== search;
    setSearch(value);
  };
  const clear = () => {
    input.current?.focus();
    filter('');
  };
  const backToSearch = () => {
    const field = input.current;
    if (!field) return;
    field.focus({ preventScroll: true });
    // A pinned field is already in view when the last result is visible.
    // Scroll the list back to its start too, so the reader can browse again.
    const toolbar = field.closest('.mt-index-toolbar');
    if (toolbar && getComputedStyle(toolbar).position === 'sticky') {
      results.current?.scrollIntoView({ block: 'start' });
    } else {
      field.scrollIntoView({ block: 'center' });
    }
  };
  return (
    <section id="feature-index" className="mt-shell mt-index" aria-labelledby="feature-index-title" tabIndex={-1}>
      <div className="mt-index-intro">
        <h2 id="feature-index-title">All <em>{featureCount} features.</em></h2>
        <p>Search for a task or open a category. The arrow beside a tool opens its guide.</p>
        <div className="mt-index-toolbar">
          <div className="mt-index-search">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <circle cx="10" cy="10" r="7" /><path d="m15 15 6 6" />
            </svg>
            <input ref={input} type="search" autoComplete="off" autoCorrect="off" autoCapitalize="none"
              enterKeyHint="search" maxLength={80} spellCheck={false}
              aria-label="Search all features" placeholder="Find a feature" value={search} aria-controls="feature-groups"
              onChange={event => filter(event.currentTarget.value)}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === 'Escape' && search) {
                  event.preventDefault();
                  clear();
                }
                if (event.key === 'Enter' && filtered) {
                  event.preventDefault();
                  jumpToFeature(resource && !notice ? 'feature-' + resource : 'feature-groups');
                }
              }} />
            {search && <button type="button" aria-label="Clear feature search" onClick={clear}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="m6 6 12 12M6 18 18 6" />
              </svg>
            </button>}
          </div>
        </div>
        <div className="mt-index-info">
          <span role="status" aria-atomic="true">{info ? info.status : filtered
            ? count === 1 ? '1 matching feature' : count + ' matching features'
            : featureGuide.length + ' categories'}</span>
          {!filtered && <button type="button" aria-controls="feature-groups"
            onClick={() => {
              alignResults.current = true;
              setExpanded(showAll ? [] : featureGuide.map(group => group.key));
            }}>
            {showAll ? 'Collapse all' : 'Expand all'}
          </button>}
        </div>
        {!filtered && <FeatureJournal />}
      </div>
      <div id="feature-groups" ref={results} tabIndex={-1} role="group"
        aria-label={notice ? info?.title : 'Feature results'}
        aria-describedby={!count ? 'feature-message' : undefined}>
        {groups.map(({ key, name, tools }) => {
          const open = filtered || expanded.includes(key);
          const title = <><FeatureIcon name={key} /><span>{name}</span></>;
          return (
            <div key={key} className="mt-index-group">
              <h3>{filtered ? title : (
                <button id={'feature-group-' + key} type="button" aria-expanded={open} aria-controls={'tools-' + key}
                  aria-label={name} aria-describedby={open ? undefined : 'feature-summary-' + key}
                  onClick={() => setExpanded(current => open ? current.filter(item => item !== key) : [...current, key])}>
                  {title}<span className="mt-index-plus" aria-hidden="true" />
                  {!open && <>
                    <span className="mt-index-summary" id={'feature-summary-' + key}>
                      {tools.length} tools · {highlights[key]}
                    </span>
                    <span className="mt-index-names">{tools.map(([tool]) => tool).join('\u00a0· ')}</span>
                  </>}
                </button>
              )}</h3>
              <div id={'tools-' + key} hidden={!open}>
                {/* Keep an aria-controls target, but mount guide links only when shown. */}
                {open && <dl>
                  {tools.map(([tool, description]) => {
                    const topic = featureTopics[tool];
                    return (
                      <div key={tool}>
                        <dt>{topic ? (
                          <LandingLink href={topic} data-landing-guide={key} data-landing-tool={tool} aria-label={tool + ' guide'}>
                            {tool}
                            <svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor"
                              strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                              <path d="M4 16 16 4M5 4h11v11" />
                            </svg>
                          </LandingLink>
                        ) : tool}</dt>
                        <dd>{description}</dd>
                      </div>
                    );
                  })}
                </dl>}
                {open && <button type="button" onClick={() => onExplore(key)}>
                  See the {name.toLowerCase()} example <span aria-hidden="true">↗</span>
                </button>}
              </div>
            </div>
          );
        })}
        {!count && (
          <div className="mt-index-empty">
            <h3>{info?.title ?? 'No matching features'}</h3>
            <p id="feature-message">{info?.description ?? 'Try fewer words or choose an example search.'}</p>
            {!info && (
              <div className="mt-index-examples" role="group" aria-label="Example searches">
                {exampleSearches.map(term => (
                  <button key={term} type="button" onClick={() => {
                    requested.current = 'results';
                    setSearch(term);
                  }}>
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                      strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" aria-hidden="true">
                      <path d="M19 18 6 5m0 11V5h11" />
                    </svg>
                    {term}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        <div className="mt-index-actions">
          {showDemo && (
            <LandingLink href="/preview" data-landing-guide={resource} id={'feature-' + resource} aria-describedby="feature-message">
              Open the web demo <span aria-hidden="true">↗</span>
            </LandingLink>
          )}
          {!count && <button type="button" onClick={clear}>Show all features</button>}
          {count > 0 && (filtered || expanded.length > 0) && (
            <button type="button" onClick={backToSearch}>
              Back to feature search <span aria-hidden="true">↑</span>
            </button>
          )}
          {(resource === 'policy' || (!filtered && !expanded.length)) && (
            <LandingLink href="/privacy" data-landing-guide="policy" id="feature-policy">
              Read the privacy policy <span aria-hidden="true">↗</span>
            </LandingLink>
          )}
          {!notice && !showDemo && (
            <LandingLink href="/help" data-landing-guide="support" id="feature-support">
              Open Mintea support <span aria-hidden="true">↗</span>
            </LandingLink>
          )}
        </div>
      </div>
    </section>
  );
}
