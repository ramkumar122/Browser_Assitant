/**
 * Content Script — injected into every webpage
 *
 * Research findings applied here:
 * 1. React: needs nativeInputValueSetter + InputEvent('input', bubbles:true) + inputType:'insertText'
 * 2. Vue:   needs both 'input' and 'change' events with bubbles:true
 * 3. Angular: needs 'input' for text, 'change' for selects, plus blur to trigger validators
 * 4. All frameworks: need blur after fill to clear validation errors
 * 5. Comboboxes (Google Flights): click outer div → focus moves to inner <input> → type there
 * 6. Click: try 7 strategies in order, prefer modal/centered elements
 *
 * Source: https://www.mockfill.com/blog/testing-react-vue-angular-forms-with-browser-form-filler
 */

chrome.runtime.onMessage.addListener((msg, _sender, respond) => {
  const p = msg.params ?? {};
  switch (msg.type) {
    case 'READ_PAGE':          respond(readPage(p));              return true;
    case 'READ_STRUCTURE':     respond(readStructure());          return true;
    case 'CLICK':              clickEl(p, respond);               return true;
    case 'FILL':               fillEl(p, respond);                return true;
    case 'FILL_AUTOCOMPLETE':  fillAutocomplete(p, respond);      return true;
    case 'SCROLL':             respond(scrollPage(p));            return true;
    case 'EXTRACT_TABLE':      respond(extractTable(p));          return true;
    case 'EXTRACT_LINKS':      respond(extractLinks(p));          return true;
    case 'WAIT_FOR':           waitFor(p, respond);               return true;
    case 'HIGHLIGHT':          respond(highlight(p));             return true;
    default: return false;
  }
});

// ── Page reading ──────────────────────────────────────────────────────────────

function readPage(p: { selector?: string; max?: number }) {
  const el = p.selector ? document.querySelector(p.selector) : document.body;
  return { ok: true, data: (el as HTMLElement)?.innerText?.slice(0, p.max ?? 5000) ?? '' };
}

function readStructure() {
  const interactiveItems = buildItemAwareStructure();

  const inputSelectors = [
    'input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=reset])',
    'textarea',
    'select',
    '[role="textbox"]',
    '[role="combobox"]',
    '[role="searchbox"]',
    '[contenteditable="true"]',
  ].join(',');

  const buttonSelectors = [
    'button',
    '[role="button"]',
    'input[type=submit]',
    'input[type=button]',
    '[role="option"]',
    '[role="menuitem"]',
    '[role="tab"]',
  ].join(',');

  return {
    ok: true,
    data: {
      title: document.title,
      url: location.href,
      headings: [...document.querySelectorAll('h1,h2,h3')].slice(0, 20)
        .map(h => ({ tag: h.tagName, text: h.textContent?.trim().slice(0, 80) })),
      items: interactiveItems,
      inputs: [...document.querySelectorAll(inputSelectors)]
        .slice(0, 30)
        .map(i => {
          const el = i as HTMLElement;
          const innerInput = el.getAttribute('role') === 'combobox'
            ? el.querySelector('input')
            : null;
          return {
            tag: el.tagName.toLowerCase(),
            role: el.getAttribute('role') || '',
            type: (el as HTMLInputElement).type || '',
            id: el.id || '',
            name: (el as HTMLInputElement).name || '',
            ariaLabel: el.getAttribute('aria-label') || '',
            placeholder: (el as HTMLInputElement).placeholder || el.getAttribute('placeholder') || '',
            value: (el as HTMLInputElement).value || el.textContent?.trim() || '',
            sel: uniqSel(el),
            innerInputSel: innerInput ? uniqSel(innerInput) : undefined,
          };
        }),
      buttons: [...document.querySelectorAll(buttonSelectors)]
        .slice(0, 50)
        .map(b => ({
          text: (b.textContent?.trim() || (b as HTMLInputElement).value || b.getAttribute('aria-label') || '').slice(0, 60),
          sel: uniqSel(b),
          nearItem: getNearestItemName(b),
        }))
        .filter(b => b.text),
    },
  };
}

// ── Item-aware structure (for cart/list pages) ────────────────────────────────

function getNearestItemName(el: Element): string {
  let current: Element | null = el.parentElement;
  for (let depth = 0; depth < 8; depth++) {
    if (!current || current === document.body) break;
    const heading = current.querySelector('h1,h2,h3,h4,h5,[role="heading"]');
    if (heading && heading !== el) {
      const text = heading.textContent?.trim().slice(0, 80);
      if (text && text.length > 3) return text;
    }
    const titleLink = [...current.querySelectorAll('a[href]')]
      .find(a => { const t = a.textContent?.trim() || ''; return t.length > 10 && t.length < 120; });
    if (titleLink) {
      const text = titleLink.textContent?.trim().slice(0, 80);
      if (text) return text;
    }
    current = current.parentElement;
  }
  return '';
}

function buildItemAwareStructure() {
  // Structural detection — no hardcoded class names
  // An item container: has buttons + meaningful text + reasonable size
  const allElements = [...document.querySelectorAll('li, article, [role="listitem"], [role="row"], div, section')];

  const containers = allElements.filter(c => {
    const el = c as HTMLElement;
    const buttons = c.querySelectorAll('button,[role=button],a[href]');
    if (buttons.length === 0 || buttons.length > 15) return false;
    const text = el.innerText?.trim() || '';
    if (text.length < 20 || text.length > 3000) return false;
    if (c === document.body || c === document.documentElement) return false;
    return true;
  });

  // Keep only the most specific containers (remove ancestors)
  const specific = containers.filter(c =>
    !containers.some(other => other !== c && c.contains(other))
  );

  return specific.slice(0, 20).map(container => {
    const el = container as HTMLElement;
    const nameEl = container.querySelector('h1,h2,h3,h4,h5,[role="heading"]') ||
      container.querySelector('a[href]:not([aria-label])');
    const name = nameEl?.textContent?.trim().slice(0, 100) ||
      el.innerText.split('\n').find(l => l.trim().length > 10 && l.trim().length < 120)?.trim() || '';

    const buttons = [...container.querySelectorAll('button,[role=button],a[href]')]
      .map(b => ({
        text: (b.textContent?.trim() || b.getAttribute('aria-label') || '').slice(0, 50),
        sel: uniqSel(b),
      }))
      .filter(b => b.text);

    return { name, buttons };
  }).filter(item => item.name && item.buttons.length > 0);
}

// ── Click element ─────────────────────────────────────────────────────────────

function clickEl(
  p: { selector: string; method?: string; nearText?: string },
  respond: (r: unknown) => void
) {
  const sel = p.selector;
  let el: Element | null = null;

  if (p.method === 'near' && p.nearText) {
    el = findElementNearText(sel, p.nearText);
  } else if (p.method === 'text') {
    el = findByText(sel);
  } else if (p.method === 'aria') {
    el = document.querySelector(`[aria-label*="${sel}"]`) ||
         document.querySelector(`[aria-label="${sel}"]`);
  } else {
    // Try 7 strategies in order
    try { el = document.querySelector(sel); } catch { el = null; }
    if (!el) el = document.querySelector(`[aria-label*="${sel}"]`);
    if (!el) el = document.querySelector(`[aria-label="${sel}"]`);
    if (!el) el = findByText(sel);
    if (!el) el = document.querySelector(`[title*="${sel}"]`);
    if (!el) el = document.querySelector(`input[value*="${sel}"]`);
    if (!el) el = document.querySelector(`[placeholder*="${sel}"]`);
  }

  if (!el) {
    respond({ ok: false, error: `Not found: "${sel}". Tried CSS, aria-label, text, title, value.` });
    return;
  }

  flash(el);
  setTimeout(() => {
    (el as HTMLElement).click();
    const label = el!.textContent?.trim().slice(0, 60) ||
                  el!.getAttribute('aria-label') ||
                  el!.getAttribute('title') || sel;
    respond({ ok: true, data: `Clicked: ${label}` });
  }, 250);
}

// Find any clickable element by text — prefers modal/centered elements
function findByText(text: string): Element | null {
  const lower = text.toLowerCase();
  const candidates = [...document.querySelectorAll(
    'button, [role="button"], a, input[type="submit"], input[type="button"], [role="link"], [role="menuitem"], [role="option"], [role="tab"]'
  )].filter(e => {
    const rect = (e as HTMLElement).getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  });

  const scored = candidates.map(e => {
    const eText = (e.textContent?.trim() || e.getAttribute('aria-label') || '').toLowerCase();
    let score = 0;
    if (eText === lower) score += 100;
    else if (eText.startsWith(lower)) score += 50;
    else if (eText.includes(lower)) score += 10;
    if (score === 0) return null;

    // Boost for modal/overlay elements (high z-index parent)
    let node: HTMLElement | null = e as HTMLElement;
    while (node) {
      const z = parseInt(window.getComputedStyle(node).zIndex || '0');
      if (z > 100) { score += 20; break; }
      node = node.parentElement;
    }

    // Boost for elements near viewport center
    const rect = (e as HTMLElement).getBoundingClientRect();
    const distFromCenter = Math.abs(rect.left + rect.width / 2 - window.innerWidth / 2) +
                           Math.abs(rect.top + rect.height / 2 - window.innerHeight / 2);
    if (distFromCenter < 300) score += 15;

    return { el: e, score };
  }).filter(Boolean) as { el: Element; score: number }[];

  if (scored.length === 0) return null;
  scored.sort((a, b) => b.score - a.score);
  return scored[0].el;
}

// Find a button near a specific item (for "delete Aveeno" type operations)
function findElementNearText(actionText: string, itemText: string): Element | null {
  const lowerItem   = itemText.toLowerCase();
  const lowerAction = actionText.toLowerCase();

  const itemContainers = [...document.querySelectorAll('*')].filter(el => {
    const text = (el as HTMLElement).innerText;
    return text && text.toLowerCase().includes(lowerItem) &&
      text.length < 2000 &&
      el !== document.body && el !== document.documentElement;
  });

  itemContainers.sort((a, b) =>
    (a as HTMLElement).innerText.length - (b as HTMLElement).innerText.length
  );

  for (const container of itemContainers.slice(0, 5)) {
    const actionEl = [...container.querySelectorAll('button,[role=button],a,input[type=submit]')]
      .find(b => {
        const bText = (b.textContent?.trim() || b.getAttribute('aria-label') || '').toLowerCase();
        return bText.includes(lowerAction);
      });
    if (actionEl) return actionEl;
  }
  return null;
}

// ── Fill input — framework-aware ──────────────────────────────────────────────
/**
 * Filling strategy based on research:
 *
 * React:   nativeInputValueSetter.call(el, value) + InputEvent('input', {bubbles, inputType:'insertText'})
 * Vue:     same as React + also dispatch 'change' event
 * Angular: same as React + dispatch 'blur' to trigger validators
 * All:     dispatch 'blur' at the end to clear validation errors
 *
 * For comboboxes (Google Flights, etc.):
 *   1. Click the outer combobox div to expand it
 *   2. Wait 200ms for the inner <input> to become active
 *   3. Check document.activeElement — the framework moves focus to the real input
 *   4. Type into that real input
 *   5. Wait for autocomplete suggestions, click best match
 */
function fillEl(p: { selector: string; value: string; clear?: boolean }, respond: (r: unknown) => void) {
  const el = document.querySelector(p.selector) as HTMLElement | null;
  if (!el) { respond({ ok: false, error: `Not found: ${p.selector}` }); return; }

  flash(el);
  el.click();
  el.focus();

  // Wait for combobox to expand and reveal inner input
  setTimeout(() => {
    // Determine the actual target to type into
    const activeEl = document.activeElement as HTMLElement;
    const innerInput = el.querySelector('input') as HTMLInputElement | null;

    let target: HTMLElement;
    if (activeEl && activeEl !== el && activeEl.tagName === 'INPUT' && el.contains(activeEl)) {
      target = activeEl; // combobox moved focus to inner input
    } else if (innerInput && el.getAttribute('role') === 'combobox') {
      target = innerInput;
      innerInput.click();
      innerInput.focus();
    } else {
      target = el;
    }

    const isInput = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
    const isSelect = target instanceof HTMLSelectElement;

    // ── Clear existing value ──
    if (p.clear !== false) {
      if (isInput) {
        setNativeValue(target as HTMLInputElement, '');
        dispatchFrameworkEvents(target, '');
      } else if (!isSelect) {
        target.textContent = '';
        target.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }

    if (isSelect) {
      // Select element — find matching option
      const select = target as HTMLSelectElement;
      const option = [...select.options].find(o =>
        o.text.toLowerCase().includes(p.value.toLowerCase()) ||
        o.value.toLowerCase().includes(p.value.toLowerCase())
      );
      if (option) {
        select.value = option.value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        select.dispatchEvent(new Event('input', { bubbles: true }));
        respond({ ok: true, data: `Selected: ${option.text}` });
      } else {
        respond({ ok: false, error: `Option not found: ${p.value}` });
      }
      return;
    }

    // ── Type character by character ──
    // This triggers autocomplete on every keystroke, just like real user typing
    let i = 0;
    const typeChar = () => {
      if (i >= p.value.length) {
        // All characters typed — wait for autocomplete dropdown
        setTimeout(() => {
          const selected = trySelectSuggestion(p.value);
          if (selected) {
            respond({ ok: true, data: `Filled and selected: "${selected}"` });
          } else {
            // No dropdown — fire final events and blur to trigger validation
            dispatchFrameworkEvents(target, p.value);
            target.dispatchEvent(new Event('blur', { bubbles: true }));
            respond({ ok: true, data: `Filled: ${p.value}` });
          }
        }, 800);
        return;
      }

      const char = p.value[i++];

      if (isInput) {
        const cur = (target as HTMLInputElement).value;
        setNativeValue(target as HTMLInputElement, cur + char);
      } else {
        document.execCommand('insertText', false, char);
      }

      // Fire all framework events for this keystroke
      target.dispatchEvent(new KeyboardEvent('keydown',  { key: char, bubbles: true }));
      target.dispatchEvent(new KeyboardEvent('keypress', { key: char, bubbles: true }));
      // InputEvent with inputType is what Playwright uses — more reliable than plain Event
      target.dispatchEvent(new InputEvent('input', {
        bubbles: true,
        cancelable: true,
        inputType: 'insertText',
        data: char,
      }));
      target.dispatchEvent(new KeyboardEvent('keyup', { key: char, bubbles: true }));

      setTimeout(typeChar, 50);
    };

    setTimeout(typeChar, 100);
  }, 200);
}

/**
 * Set input value using the native prototype setter.
 * This bypasses React's override so React's onChange fires correctly.
 * Without this, React compares old value to new value at prototype level
 * and may not detect the change.
 */
function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement
    ? window.HTMLTextAreaElement.prototype
    : window.HTMLInputElement.prototype;
  const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (nativeSetter) {
    nativeSetter.call(el, value);
  } else {
    el.value = value;
  }
}

/**
 * Dispatch the full set of events that React, Vue, and Angular all need:
 * - InputEvent('input') with inputType — React's synthetic event system picks this up
 * - Event('change') — Vue v-model and Angular template-driven forms need this
 * - Event('blur') — Angular validators run on blur; also clears validation errors
 */
function dispatchFrameworkEvents(el: HTMLElement, _value: string) {
  el.dispatchEvent(new InputEvent('input', {
    bubbles: true,
    cancelable: true,
    inputType: 'insertText',
  }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

// ── Autocomplete suggestion detection ─────────────────────────────────────────

function trySelectSuggestion(typedValue: string, selectText?: string): string | null {
  const target = (selectText || typedValue).toLowerCase();

  const selectors = [
    '[role="listbox"] [role="option"]',   // Google Flights, ARIA-compliant
    '[role="option"]',                     // Generic ARIA
    '[role="listbox"] li',
    'ul[role="listbox"] li',
    '.pac-item',                           // Google Maps/Places
    '[class*="suggestion"]:not([class*="container"])',
    '[class*="autocomplete-item"]',
    '[class*="dropdown-item"]',
    '[class*="result-item"]',
    '[class*="option-item"]',
    'datalist option',
    '[data-value]',
    '[jsname] [role="option"]',
  ].join(',');

  const suggestions = [...document.querySelectorAll(selectors)]
    .filter(el => {
      const text = el.textContent?.trim() || '';
      const rect = (el as HTMLElement).getBoundingClientRect();
      return text.length > 0 && rect.width > 0 && rect.height > 0;
    });

  if (suggestions.length === 0) return null;

  const best =
    suggestions.find(s => s.textContent?.toLowerCase().startsWith(target)) ||
    suggestions.find(s => s.textContent?.toLowerCase().includes(target)) ||
    suggestions[0];

  const text = best.textContent?.trim().slice(0, 80) || '';
  flash(best, 800);
  setTimeout(() => (best as HTMLElement).click(), 50);
  return text;
}

// ── Fill autocomplete (explicit with polling) ─────────────────────────────────

function fillAutocomplete(
  p: { selector: string; value: string; selectText?: string },
  respond: (r: unknown) => void
) {
  const el = document.querySelector(p.selector) as HTMLElement | null;
  if (!el) { respond({ ok: false, error: `Not found: ${p.selector}` }); return; }

  flash(el);
  el.click();
  el.focus();

  const isInput = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
  if (isInput) {
    setNativeValue(el as HTMLInputElement, '');
  } else {
    el.textContent = '';
  }
  dispatchFrameworkEvents(el, '');

  let i = 0;
  const typeChar = () => {
    if (i >= p.value.length) {
      // Poll for suggestions every 200ms up to 3 seconds
      let attempts = 0;
      const poll = () => {
        const selected = trySelectSuggestion(p.value, p.selectText);
        if (selected) {
          respond({ ok: true, data: `Filled "${p.value}" → selected: "${selected}"` });
        } else if (attempts++ < 15) {
          setTimeout(poll, 200);
        } else {
          respond({ ok: false, error: `Typed "${p.value}" but no suggestion appeared` });
        }
      };
      setTimeout(poll, 400);
      return;
    }

    const char = p.value[i++];
    if (isInput) {
      const cur = (el as HTMLInputElement).value;
      setNativeValue(el as HTMLInputElement, cur + char);
    } else {
      document.execCommand('insertText', false, char);
    }
    el.dispatchEvent(new KeyboardEvent('keydown', { key: char, bubbles: true }));
    el.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText', data: char }));
    el.dispatchEvent(new KeyboardEvent('keyup', { key: char, bubbles: true }));
    setTimeout(typeChar, 50);
  };
  setTimeout(typeChar, 100);
}

// ── Other actions ─────────────────────────────────────────────────────────────

function scrollPage(p: { direction: string; amount?: number }) {
  const amt = p.amount ?? 500;
  if (p.direction === 'up')         window.scrollBy(0, -amt);
  else if (p.direction === 'down')  window.scrollBy(0, amt);
  else if (p.direction === 'top')   window.scrollTo(0, 0);
  else if (p.direction === 'bottom') window.scrollTo(0, document.body.scrollHeight);
  return { ok: true, data: `Scrolled ${p.direction}` };
}

function extractTable(p: { selector?: string }) {
  const tables = p.selector
    ? [...document.querySelectorAll(p.selector)]
    : [...document.querySelectorAll('table')];
  const data = tables.map(t => ({
    headers: [...t.querySelectorAll('th')].map(h => h.textContent?.trim() ?? ''),
    rows: [...t.querySelectorAll('tr')]
      .map(r => [...r.querySelectorAll('td,th')].map(c => c.textContent?.trim() ?? ''))
      .filter(r => r.some(c => c)),
  }));
  return { ok: true, data };
}

function extractLinks(p: { filter?: string }) {
  const links = [...document.querySelectorAll('a[href]')].map(a => ({
    text: a.textContent?.trim() ?? '',
    href: (a as HTMLAnchorElement).href,
  }));
  return {
    ok: true,
    data: p.filter
      ? links.filter(l => l.text.toLowerCase().includes(p.filter!.toLowerCase()))
      : links.slice(0, 80),
  };
}

function waitFor(p: { selector: string; timeout?: number }, respond: (r: unknown) => void) {
  const deadline = Date.now() + (p.timeout ?? 10000);
  const check = () => {
    const el = document.querySelector(p.selector);
    if (el) { flash(el); respond({ ok: true, data: `Found: ${p.selector}` }); return; }
    if (Date.now() > deadline) { respond({ ok: false, error: `Timeout: ${p.selector}` }); return; }
    setTimeout(check, 200);
  };
  check();
}

function highlight(p: { selector: string }) {
  const el = document.querySelector(p.selector);
  if (!el) return { ok: false, error: `Not found: ${p.selector}` };
  flash(el, 2000);
  return { ok: true, data: `Highlighted: ${p.selector}` };
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function flash(el: Element, ms = 1200) {
  const r = el.getBoundingClientRect();
  const d = document.createElement('div');
  Object.assign(d.style, {
    position: 'fixed',
    top:    `${r.top  - 2}px`,
    left:   `${r.left - 2}px`,
    width:  `${r.width  + 4}px`,
    height: `${r.height + 4}px`,
    border: '2px solid #6366f1',
    borderRadius: '4px',
    background: 'rgba(99,102,241,0.12)',
    zIndex: '2147483647',
    pointerEvents: 'none',
    transition: 'opacity 0.3s',
  });
  document.body.appendChild(d);
  setTimeout(() => { d.style.opacity = '0'; setTimeout(() => d.remove(), 300); }, ms);
}

function uniqSel(el: Element): string {
  if (el.id) return `#${CSS.escape(el.id)}`;
  const testId = el.getAttribute('data-testid') || el.getAttribute('data-cy');
  if (testId) return `[data-testid="${testId}"]`;
  const name = el.getAttribute('name');
  if (name) return `${el.tagName.toLowerCase()}[name="${name}"]`;
  const aria = el.getAttribute('aria-label');
  if (aria) return `[aria-label="${CSS.escape(aria)}"]`;
  const cls = el.className && typeof el.className === 'string'
    ? el.className.trim().split(/\s+/).slice(0, 2).map(c => `.${CSS.escape(c)}`).join('')
    : '';
  return `${el.tagName.toLowerCase()}${cls}` || el.tagName.toLowerCase();
}
