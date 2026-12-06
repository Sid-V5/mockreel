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
      css.position === 'fixed' && box.width > innerWidth * .55 && /cookie|consent|newsletter/i.test(el.innerText?.slice(0, 500))) {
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

export async function withSitePage(browser, url, viewport, mobile, visit, init) {
  const ctx = await browser.newContext({
    viewport, isMobile: mobile, hasTouch: mobile,
    deviceScaleFactor: mobile ? 2 : 1.5, serviceWorkers: 'block', acceptDownloads: false, bypassCSP: true
  });
  try {
    await ctx.addInitScript(guardActions);
    const page = await ctx.newPage();
    let tick = ms => page.clock.runFor(ms);
    try {
      // Freeze the empty tab before any site code runs. Pausing after hydration
      // would fast-forward outstanding timers and could open a different hero.
      const today = new Date().setHours(12, 0, 0, 0);
      await page.clock.install({ time: today });
      await page.clock.pauseAt(today + 1000);
    } catch {
      await page.clock.resume().catch(() => { });
      console.error('  Timer clock unavailable. Using sampled CSS and animation frames.');
      tick = ms => new Promise(done => setTimeout(done, ms));
    }
    if (init) await page.addInitScript(init);
    await openDocument(page, url);
    await prepareDocument(page, tick);
    return await visit(page, tick);
  } finally { await ctx.close(); }
}

export function measurePage() {
  const tidy = s => s?.replace(/\s+/g, ' ').trim() || '';
  const meta = key => tidy(document.querySelector('meta[property="' + key + '"],meta[name="' + key + '"]')?.content);
  const h1 = document.querySelector('h1');
  const fullTitle = meta('og:title') || tidy(document.title) || tidy(h1?.innerText) || location.hostname;
  // "Brand: tagline" titles read as a headline and a subtitle; the whole string is too long for one line.
  const [, brand, tagline] = fullTitle.match(/^(.{1,24}?)\s*(?:[:|–—]|\s-)\s+(.{8,64})$/) || [];
  const title = brand || fullTitle;
  const description = tagline || meta('og:description') || meta('description');
  const subtitle = (description.match(/^.{1,96}(?:[.!?](?=\s|$)|$)/)?.[0] || description.slice(0, 94).replace(/\s+\S*$/, '') + '…');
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
    let cta = null, best = -Infinity;
    for (const el of document.querySelectorAll('button,a[href],[role="button"]')) {
      const box = el.getBoundingClientRect(), css = getComputedStyle(el);
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      const label = tidy(el.innerText || el.getAttribute('aria-label'));
      if (!label || /cookie|consent|sign in|log in|accept terms/i.test(label) || el.closest('form') ||
        box.width < 35 || box.height < 18 || css.opacity === '0' || !el.contains(document.elementFromPoint(x, y))) continue;
      const score = (el.closest('header,nav') ? -5 : 2) + (rgb(css.backgroundColor) ? 4 : 0) +
        (el.matches('button,[role="button"]') ? 2 : 0) + Math.min(3, box.width * box.height / 4000);
      if (score > best) { best = score; cta = { x: x / innerWidth, y: y / innerHeight, label }; }
    }
    return cta;
  }

  const maxY = Math.max(0, document.documentElement.scrollHeight - innerHeight);
  function featureSections() {
    const sections = [];
    for (const el of document.querySelectorAll('h2,main h3,section,article,[role="region"],main > div')) {
      if (el.closest('footer,nav,aside')) continue;
      const heading = el.matches('h2,h3') ? el : el.querySelector('h2,h3') || el;
      const box = heading.getBoundingClientRect(), label = tidy(heading.innerText).slice(0, 90);
      if (!label || box.width < 40 || !box.height || (heading === el && !el.matches('h2,h3') && box.height < innerHeight * .45)) continue;
      const y = Math.min(maxY, Math.max(0, Math.round(box.top - innerHeight * .20)));
      if (y < innerHeight * .45) continue;
      const score = (heading.matches('h2') ? 4 : 0) + (el.closest('main') ? 2 : 0) +
        (/pricing|contact|faq/i.test(label) ? -3 : 0) + Math.min(2, parseFloat(getComputedStyle(heading).fontSize) / 32);
      sections.push({
        label, y, score, x: Math.min(.85, Math.max(.15, (box.left + Math.min(box.width / 2, 220)) / innerWidth)),
        headingY: Math.min(.85, Math.max(.15, (box.top - y + Math.min(box.height / 2, 50)) / innerHeight))
      });
    }
    const selected = [];
    for (const section of sections.sort((a, b) => b.score - a.score || a.y - b.y)) {
      if (selected.every(other => Math.abs(other.y - section.y) > innerHeight * .55)) selected.push(section);
      if (selected.length === 3) break;
    }
    return selected.sort((a, b) => a.y - b.y);
  }

  const background = heroBackground();
  const hero = h1 || document.querySelector('main') || document.body;
  const box = hero.getBoundingClientRect();
  const text = document.createRange();
  text.selectNodeContents(hero);
  return {
    title, subtitle: description ? subtitle : '', background, theme: rgb(meta('theme-color')) || background,
    dark: background[0] * .2126 + background[1] * .7152 + background[2] * .0722 < 128,
    sections: featureSections(), cta: primaryAction(), maxY,
    layout: {
      width: innerWidth, overflow: document.documentElement.scrollWidth, heroWidth: box.width, heroHeight: box.height,
      font: parseFloat(getComputedStyle(hero).fontSize), heroRight: box.right, heroLeft: box.left,
      navItems: Array.from(document.querySelectorAll('nav, nav a')).filter(el => el.getClientRects().length).length,
      lines: text.getClientRects().length, contentHeight: document.documentElement.scrollHeight
    }
  };
}
