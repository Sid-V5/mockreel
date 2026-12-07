const overlays = [
  '#onetrust-consent-sdk', '#onetrust-banner-sdk', '#CybotCookiebotDialog', '.cc-window',
  '[id*="cookie-banner" i]', '[class*="cookie-banner" i]', '[id*="cookiebanner" i]',
  '[id*="cookie-consent" i]', '[class*="cookie-consent" i]', '[id*="cookieconsent" i]',
  '[aria-label*="cookie" i][role="dialog"]', '[id*="didomi-host" i]', '.qc-cmp2-container',
].join(',');

function guardActions() {
  // Install before application listeners. Even a button with an onclick or a
  // form with a JS submit handler receives no activation during the film.
  const cancel = event => { event.preventDefault(); event.stopImmediatePropagation(); };
  for (const name of ['click', 'auxclick', 'dblclick', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'submit']) {
    window.addEventListener(name, cancel, { capture: true, passive: false });
  }
  HTMLFormElement.prototype.submit = HTMLFormElement.prototype.requestSubmit = () => { };
  window.open = () => null;
  window.navigation?.addEventListener('navigate', event => { if (event.cancelable) event.preventDefault(); });
}

async function openDocument(page, input) {
  const ctx = page.context();
  let expected, redirect, fetchError;
  await ctx.route('**/*', async route => {
    const req = route.request();
    if (!['GET', 'HEAD'].includes(req.method())) return route.abort();
    if (!req.isNavigationRequest()) return route.continue();
    if (req.url() !== expected || req.frame() !== page.mainFrame()) return route.abort();
    expected = undefined;
    // Inspect redirects before Chromium follows them. Keep the canonical URL
    // as the real document URL so relative assets and location work normally.
    let response;
    try {
      response = await route.fetch({ maxRedirects: 0, timeout: 25000 });
      const location = response.headers().location;
      if (response.status() >= 300 && response.status() < 400 && location) {
        redirect = new URL(location, req.url());
        // Commit an inert document. Aborting here races the next goto against
        // Chromium's pending chrome-error document.
        return await route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title></title>' });
      }
      return await route.fulfill({ response });
    } catch (err) {
      fetchError = new Error('Could not load ' + req.url() + ' (' + (err.code || err.message.split('\n')[0]) + ').');
      await route.abort().catch(() => { });
    } finally { await response?.dispose(); }
  });
  const original = new URL(input);
  if (original.username || original.password) throw new Error('Website capture requires a URL without sign-in credentials.');
  let address = original;
  for (let i = 0; i < 8; i++) {
    expected = address.href.split('#')[0];
    redirect = null;
    try {
      const response = await page.goto(address.href, { waitUntil: 'commit', timeout: 30000 });
      if (!response?.ok()) throw new Error('Website returned HTTP ' + response?.status());
    } catch (err) {
      throw fetchError || err;
    }
    if (!redirect) return;
    if (redirect.username || redirect.password || (redirect.origin !== original.origin &&
      !(original.protocol === 'http:' && redirect.protocol === 'https:' && redirect.host === original.host))) {
      throw new Error('Website redirects outside the supplied origin: ' + redirect.origin);
    }
    address = redirect;
  }
  throw new Error('Too many website redirects.');
}

function hideOverlays(selector) {
  const style = document.createElement('style');
  style.textContent = selector + ',[data-mockreel-hidden]{display:none!important}html{scrollbar-width:none!important;scroll-behavior:auto!important}::-webkit-scrollbar{display:none!important}';
  document.documentElement.append(style);
  const hide = el => {
    const css = getComputedStyle(el);
    if (css.position !== 'fixed' && css.position !== 'sticky') return;
    const box = el.getBoundingClientRect();
    if (box.height > 28 && box.bottom >= innerHeight * .87 && box.top > innerHeight * .35 ||
      css.position === 'fixed' && /cookie|consent|newsletter/i.test(el.innerText?.slice(0, 500))) {
      el.setAttribute('data-mockreel-hidden', '');
    }
  };
  const inspect = node => {
    if (!(node instanceof HTMLElement)) return;
    hide(node);
    for (const el of node.querySelectorAll('*')) hide(el);
  };
  inspect(document.body);
  new MutationObserver(records => {
    for (const record of records) {
      if (record.type === 'attributes') hide(record.target);
      else for (const node of record.addedNodes) inspect(node);
    }
  }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'open'] });
}

async function prepareDocument(page, tick) {
  // Some pages await timers in a module before DOMContentLoaded. Let them
  // hydrate on a moving clock, with a wall-time bound for slow network assets.
  const deadline = Date.now() + 15000;
  while (await page.evaluate(() => !document.body || document.readyState === 'loading')) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for the website document.');
    await tick(50);
  }
  await page.evaluate(hideOverlays, overlays);
  await tick(300);
  const { height, end } = await page.evaluate(() => ({
    height: innerHeight, end: Math.max(0, document.documentElement.scrollHeight - innerHeight),
  }));
  const stride = Math.max(1, Math.floor(height * .85), Math.ceil(end / 48));
  for (let y = 0; y < end + stride; y += stride) {
    await page.evaluate(y => window.scrollTo({ top: y, behavior: 'instant' }), Math.min(end, y));
    await tick(48);
  }
  await page.evaluate(() => {
    window.scrollTo({ top: 0, behavior: 'instant' });
    for (const img of document.images) img.loading = 'eager';
  });
  await tick(96);
  let timer;
  try {
    await Promise.race([
      page.evaluate(() => Promise.all([document.fonts.ready.then(() => true),
      ...Array.from(document.images, img => img.decode().catch(() => { }))])),
      new Promise(done => { timer = setTimeout(done, 5000); }),
    ]);
  } finally { clearTimeout(timer); }
}

export async function freezeClock(page) {
  try {
    const today = new Date().setHours(12, 0, 0, 0);
    await page.clock.install({ time: today });
    await page.clock.pauseAt(today + 1000);
    return ms => page.clock.runFor(ms);
  } catch {
    await page.clock.resume().catch(() => { });
    console.error('  Timer clock unavailable. Using sampled CSS and animation frames.');
    return ms => new Promise(done => setTimeout(done, ms));
  }
}

export async function withSitePage(browser, url, viewport, mobile, visit, init, density = mobile ? 2 : 1.5) {
  const ctx = await browser.newContext({
    viewport, isMobile: mobile, hasTouch: mobile,
    deviceScaleFactor: density, serviceWorkers: 'block', acceptDownloads: false, bypassCSP: true
  });
  try {
    await ctx.addInitScript(guardActions);
    const page = await ctx.newPage();
    const tick = await freezeClock(page);
    if (init) await page.addInitScript(init);
    await openDocument(page, url);
    await prepareDocument(page, tick);
    return await visit(page, tick);
  } finally { await ctx.close(); }
}

// Run in the live page. Screenshot DPR changes pixel count, not DOM or mouse coordinates.
export function visibleTarget({ selector, action = false }) {
  const el = document.querySelector(selector);
  if (!el?.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true }) ||
      el.closest('[inert],[aria-hidden="true"]') || (action && el.matches(':disabled,[aria-disabled="true"]'))) return null;
  const box = el.getBoundingClientRect();
  if (box.width < 2 || box.height < 2) return null;
  const text = document.createRange();
  text.selectNodeContents(el);
  const rects = action ? [box] : [...text.getClientRects()];
  for (const rect of rects) {
    const left = Math.max(0, rect.left), right = Math.min(innerWidth, rect.right);
    const top = Math.max(0, rect.top), bottom = Math.min(innerHeight, rect.bottom);
    if (right - left < 4 || bottom - top < 4) continue;
    const y = (top + bottom) / 2;
    for (const fraction of [.5, .25, .75]) {
      const x = left + (right - left) * fraction;
      if (el.contains(document.elementFromPoint(x, y))) return {
        x: x / innerWidth, y: y / innerHeight, scrollY, dpr: devicePixelRatio,
        box: { left: box.left, top: box.top, width: box.width, height: box.height },
      };
    }
  }
  return null;
}

export function measurePage() {
  const tidy = s => s?.replace(/\s+/g, ' ').trim() || '';
  const junk = /^(?:home|welcome|menu|loading|untitled|sign in|log in)$|cookie|consent|privacy preferences/i;
  const chrome = 'nav,aside,footer,[role="navigation"],[role="dialog"],[data-mockreel-hidden]';
  const visible = el => el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
    !el.closest(chrome + ',[inert],[aria-hidden="true"]');
  const meta = key => tidy(document.querySelector('meta[property="' + key + '"],meta[name="' + key + '"]')?.content);
  const h1 = [...document.querySelectorAll('h1')].find(el => {
    const box = el.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && box.top < innerHeight && box.bottom > 0 &&
      box.left < innerWidth && box.right > 0 && visible(el) && !junk.test(tidy(el.innerText));
  });
  const primary = [meta('og:title'), tidy(document.title), tidy(h1?.innerText)].filter(text => text && !junk.test(text));
  const fullTitle = primary.find(text => text.length <= 92) || location.hostname;
  const [, brand, tagline] = fullTitle.match(/^(.{1,28}?)\s*(?:[:|\u2013\u2014]|\s-)\s+(.{8,90})$/) || [];
  const title = brand || fullTitle;
  const description = [tagline, meta('og:description'), meta('description')].find(text => text && !junk.test(text)) || '';
  const sentence = description.match(/^.{1,100}?[.!?](?=\s|$)/)?.[0];
  const subtitle = sentence || (description.length <= 100 ? description : '');
  function selector(el) {
    if (el.id && document.querySelectorAll('#' + CSS.escape(el.id)).length === 1) return '#' + CSS.escape(el.id);
    const path = [];
    for (let node = el; node && node !== document.body; node = node.parentElement) {
      path.unshift(node.localName + ':nth-child(' + ([...node.parentElement.children].indexOf(node) + 1) + ')');
    }
    return ['body', ...path].join(' > ');
  }
  const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  function rgb(css) {
    if (!css || !CSS.supports('color', css)) return null;
    canvas.clearRect(0, 0, 1, 1);
    canvas.fillStyle = css;
    canvas.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data;
    return a > 180 ? [r, g, b] : null;
  }
  function heroBackground() {
    const colors = new Map();
    for (const x of [.12, .42, .78]) for (const y of [.22, .48, .74]) {
      let color;
      for (const el of document.elementsFromPoint(innerWidth * x, innerHeight * y)) {
        color = rgb(getComputedStyle(el).backgroundColor);
        if (color) break;
      }
      const key = (color || [255, 255, 255]).join(',');
      colors.set(key, (colors.get(key) || 0) + 1);
    }
    return [...colors].sort((a, b) => b[1] - a[1])[0][0].split(',').map(Number);
  }


  function primaryAction() {
    const actions = [];
    for (const el of document.querySelectorAll('button,a[href],[role="button"]')) {
      const box = el.getBoundingClientRect(), css = getComputedStyle(el);
      const label = tidy(el.innerText || el.getAttribute('aria-label'));
      if (!visible(el) || el.closest('form,header') || el.matches(':disabled,[aria-disabled="true"]') ||
          !label || junk.test(label) || box.width < 35 || box.height < 18 || box.top < 0 || box.bottom > innerHeight ||
          !el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))) continue;
      const score = (rgb(css.backgroundColor) ? 4 : 0) + (el.matches('button,[role="button"]') ? 2 : 0) +
        (/start|try|demo|explore|launch|download|get/i.test(label) ? 3 : 0) + Math.min(3, box.width * box.height / 4000);
      actions.push({ selector: selector(el), label, score });
    }
    return actions.sort((a, b) => b.score - a.score)[0];
  }

  const maxY = Math.max(0, document.documentElement.scrollHeight - innerHeight);
  const sections = [];
  for (const el of document.querySelectorAll('h2,main h3,[role="heading"][aria-level="2"]')) {
    if (!visible(el) || ['fixed', 'sticky'].includes(getComputedStyle(el).position) || (el.closest('header') && !el.closest('main,article'))) continue;
    const box = el.getBoundingClientRect(), label = tidy(el.innerText);
    if (!label || junk.test(label) || label.length > 110 || box.width < 30 || box.height < 4) continue;
    // Align the heading with the upper reading area, leaving room for a sticky bar.
    const y = Math.min(maxY, Math.max(0, Math.round(box.top - innerHeight * .23)));
    if (box.top < innerHeight * .96 || y < innerHeight * .40) continue;
    const score = (el.matches('h2,[aria-level="2"]') ? 4 : 0) + (el.closest('main,article') ? 2 : 0) -
      (/pricing|contact|faq|terms|privacy/i.test(label) ? 4 : 0);
    sections.push({ selector: selector(el), label, y, score });
  }

  const background = heroBackground();
  const hero = h1 || document.querySelector('main') || document.body;
  const box = hero.getBoundingClientRect();
  const text = document.createRange();
  text.selectNodeContents(hero);
  return {
    title, subtitle: subtitle === title ? '' : subtitle, brand: [meta('og:site_name'), brand].find(text => text && text.length <= 45 && !junk.test(text)),
    background, theme: rgb(meta('theme-color')) || background,
    dark: background[0] * .2126 + background[1] * .7152 + background[2] * .0722 < 128,
    sections: sections.sort((a, b) => b.score - a.score || a.y - b.y), cta: primaryAction(),
    layout: {
      width: innerWidth, overflow: document.documentElement.scrollWidth, heroWidth: box.width, heroHeight: box.height,
      hasHeading: !!h1, font: parseFloat(getComputedStyle(hero).fontSize), heroRight: box.right, heroLeft: box.left,
      navItems: Array.from(document.querySelectorAll('nav, nav a')).filter(el => el.getClientRects().length).length,
      lines: text.getClientRects().length, contentHeight: document.documentElement.scrollHeight
    }
  };
}
