/*
 * Wishlist: heart buttons, the header count, and the /pages/wishlist grid.
 * Guests keep their list in localStorage. Signed-in customers keep it in their account through the
 * store's app proxy; a guest list merges into the account on the first page after sign-in.
 * Every text from the network is written with textContent, never innerHTML.
 */
(() => {
  const config = window.WishlistConfig;
  if (!config || !config.endpoint) return;

  const GUEST_KEY = 'wishlist:guest:v1';
  const CACHE_KEY = config.customerId ? `wishlist:customer:${config.customerId}` : null;
  const CACHE_TTL = 5 * 60 * 1000;
  const MAX_GUEST = 50;
  const strings = config.strings || {};

  /** @type {{ items: { productId: string, handle: string, added: string | null }[], signedIn: boolean, ready: boolean }} */
  const state = { items: [], signedIn: false, ready: false };
  let blockedUntil = 0;
  let loading = null;

  // ---------- storage ----------
  function readJSON(storage, key) {
    try {
      return JSON.parse(storage.getItem(key) || 'null');
    } catch {
      return null;
    }
  }
  function writeJSON(storage, key, value) {
    try {
      if (value === null) storage.removeItem(key);
      else storage.setItem(key, JSON.stringify(value));
    } catch {
      /* storage full or blocked: the list still works for this page */
    }
  }
  function clean(list) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const items = [];
    for (const entry of list) {
      if (!entry || typeof entry !== 'object') continue;
      const productId = String(entry.productId ?? '');
      const handle = typeof entry.handle === 'string' ? entry.handle : '';
      if (!/^\d{1,20}$/.test(productId) || !handle || handle.length > 255 || seen.has(productId)) continue;
      seen.add(productId);
      items.push({ productId, handle, added: typeof entry.added === 'string' ? entry.added : null });
    }
    return items;
  }
  const guestItems = () => clean(readJSON(localStorage, GUEST_KEY));
  const saveGuest = (items) => writeJSON(localStorage, GUEST_KEY, items.length ? items.slice(0, MAX_GUEST) : null);
  const saveCache = (items) => CACHE_KEY && writeJSON(sessionStorage, CACHE_KEY, { at: Date.now(), items });

  // ---------- network ----------
  async function call(method, body) {
    if (Date.now() < blockedUntil) throw Object.assign(new Error('busy'), { busy: true });
    const headers = { Accept: 'application/json' };
    if (body) headers['Content-Type'] = 'application/json';
    const response = await fetch(config.endpoint, {
      method,
      headers,
      credentials: 'same-origin',
      body: body ? JSON.stringify(body) : undefined,
    });
    if (response.status === 429) {
      const wait = Number(response.headers.get('Retry-After')) || 10;
      blockedUntil = Date.now() + wait * 1000;
      throw Object.assign(new Error('busy'), { busy: true });
    }
    const data = await response.json().catch(() => null);
    if (!response.ok) throw Object.assign(new Error((data && data.error) || 'failed'), { status: response.status, data });
    return data || {};
  }

  // ---------- state ----------
  async function load({ fresh = false } = {}) {
    if (!config.signedIn) {
      state.items = guestItems();
      state.signedIn = false;
      return state.items;
    }
    const pending = guestItems();
    if (pending.length) {
      try {
        const data = await call('POST', { action: 'merge', productIds: pending.map((item) => item.productId) });
        if (data.signedIn) {
          state.items = clean(data.items);
          state.signedIn = true;
          saveGuest([]);
          saveCache(state.items);
          return state.items;
        }
      } catch {
        /* keep the guest list for the next page */
      }
    }
    const cached = CACHE_KEY ? readJSON(sessionStorage, CACHE_KEY) : null;
    if (!fresh && cached && Date.now() - Number(cached.at) < CACHE_TTL) {
      state.items = clean(cached.items);
      state.signedIn = true;
      return state.items;
    }
    const data = await call('GET');
    if (!data.signedIn) {
      // The store could not confirm the account: fall back to this device's list.
      state.items = guestItems();
      state.signedIn = false;
      return state.items;
    }
    state.items = clean(data.items);
    state.signedIn = true;
    saveCache(state.items);
    return state.items;
  }

  function ensureLoaded(options) {
    if (!loading || (options && options.fresh)) {
      loading = load(options)
        .catch((error) => {
          state.items = config.signedIn ? [] : guestItems();
          throw error;
        })
        .finally(() => {
          state.ready = true;
          sync();
        });
    }
    return loading;
  }

  const has = (productId) => state.items.some((item) => item.productId === String(productId));

  async function toggle(productId, handle) {
    productId = String(productId);
    const wasSaved = has(productId);
    const before = state.items.slice();
    state.items = wasSaved
      ? state.items.filter((item) => item.productId !== productId)
      : [{ productId, handle, added: new Date().toISOString() }, ...state.items];
    sync();

    if (!state.signedIn) {
      if (state.items.length > MAX_GUEST) state.items = state.items.slice(0, MAX_GUEST);
      saveGuest(state.items);
      sync();
      return { saved: !wasSaved, guest: true };
    }
    try {
      await call('POST', { action: wasSaved ? 'remove' : 'add', productId });
      saveCache(state.items);
      return { saved: !wasSaved, guest: false };
    } catch (error) {
      state.items = before;
      sync();
      throw error;
    }
  }

  // ---------- header counts and heart buttons ----------
  function sync() {
    const count = state.items.length;
    document.querySelectorAll('[data-wishlist-count]').forEach((bubble) => {
      const number = bubble.querySelector('[data-wishlist-count-number]');
      if (number) number.textContent = count > 99 ? '99+' : String(count);
      bubble.hidden = !state.ready || count === 0;
    });
    document.querySelectorAll('[data-wishlist-link]').forEach((link) => {
      const label = link.getAttribute('data-label') || strings.header_label || 'Wishlist';
      link.setAttribute('aria-label', count ? `${label} (${count})` : label);
    });
    document.querySelectorAll('[data-wishlist-toggle]').forEach((button) => {
      const saved = has(button.getAttribute('data-product-id'));
      button.setAttribute('aria-pressed', saved ? 'true' : 'false');
      button.classList.toggle('is-saved', saved);
      button.toggleAttribute('data-wishlist-ready', state.ready);
    });
    document.dispatchEvent(new CustomEvent('wishlist:change', { detail: { count } }));
  }

  function announce(button, text) {
    const holder = button.closest('[data-wishlist-block]');
    const status = holder && holder.querySelector('[data-wishlist-status]');
    if (!status) return;
    status.textContent = text;
    clearTimeout(status._timer);
    status._timer = setTimeout(() => (status.textContent = ''), 6000);
  }

  document.addEventListener('click', async (event) => {
    const button = event.target instanceof Element ? event.target.closest('[data-wishlist-toggle]') : null;
    if (!button || button.getAttribute('aria-busy') === 'true') return;
    event.preventDefault();
    const productId = button.getAttribute('data-product-id');
    const handle = button.getAttribute('data-product-handle');
    if (!productId || !handle) return;
    button.setAttribute('aria-busy', 'true');
    try {
      await ensureLoaded().catch(() => {});
      const result = await toggle(productId, handle);
      if (result.saved) announce(button, result.guest ? strings.saved_guest : strings.saved);
      else announce(button, strings.removed);
    } catch (error) {
      announce(button, error && error.busy ? strings.busy : (error && error.data && error.data.error) || strings.error);
    } finally {
      button.removeAttribute('aria-busy');
    }
  });

  // Sections re-render on variant changes; keep hearts in step without reloading the list.
  let pendingSync = 0;
  new MutationObserver(() => {
    if (pendingSync) return;
    pendingSync = requestAnimationFrame(() => {
      pendingSync = 0;
      if (state.ready && document.querySelector('[data-wishlist-toggle]:not([data-wishlist-ready])')) sync();
    });
  }).observe(document.body, { childList: true, subtree: true });

  // ---------- the wishlist page ----------
  function money(cents) {
    try {
      return new Intl.NumberFormat(config.locale || undefined, {
        style: 'currency',
        currency: config.currency || 'USD',
      }).format(Number(cents) / 100);
    } catch {
      return (Number(cents) / 100).toFixed(2);
    }
  }

  function imageUrl(src, width) {
    if (!src) return '';
    try {
      const url = new URL(src, window.location.href);
      if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
      url.searchParams.set('width', String(width));
      return url.toString();
    } catch {
      return '';
    }
  }

  function productUrl(handle) {
    const root = String(config.root || '/');
    return `${root.endsWith('/') ? root : `${root}/`}products/${encodeURIComponent(handle)}`;
  }

  async function fetchProduct(item) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch(`${productUrl(item.handle)}.js`, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!response.ok) return null;
      const product = await response.json();
      if (!product || String(product.id) !== item.productId) return null;
      return product;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function card(item, product, page) {
    const li = element('li', 'wishlist-card');
    li.setAttribute('data-product-id', item.productId);
    const href = productUrl(product.handle || item.handle);

    const media = element('a', 'wishlist-card__media');
    media.href = href;
    media.tabIndex = -1;
    media.setAttribute('aria-hidden', 'true');
    const src = imageUrl(product.featured_image, 720);
    if (src) {
      const img = element('img', 'wishlist-card__image');
      img.src = src;
      img.alt = '';
      img.loading = 'lazy';
      img.width = 720;
      img.height = 900;
      media.append(img);
    }
    if (!product.available) media.append(element('span', 'wishlist-card__badge', strings.sold_out));
    else if (product.compare_at_price && product.compare_at_price > product.price)
      media.append(element('span', 'wishlist-card__badge wishlist-card__badge--sale', strings.on_sale));

    const info = element('div', 'wishlist-card__info');
    const title = element('a', 'wishlist-card__title', product.title);
    title.href = href;
    const price = element('p', 'wishlist-card__price');
    const amount = product.price_varies ? product.price_min : product.price;
    price.append(element('span', 'wishlist-card__price-current', money(amount)));
    if (product.compare_at_price && product.compare_at_price > amount) {
      price.append(' ', element('s', 'wishlist-card__price-compare', money(product.compare_at_price)));
    }
    info.append(title, price);

    const remove = element('button', 'wishlist-card__remove', strings.remove);
    remove.type = 'button';
    remove.setAttribute(
      'aria-label',
      (strings.remove_label || 'Remove __TITLE__').replace('__TITLE__', String(product.title || '')),
    );
    remove.addEventListener('click', async () => {
      remove.disabled = true;
      li.setAttribute('aria-busy', 'true');
      try {
        if (has(item.productId)) await toggle(item.productId, item.handle);
        li.remove();
        page.status.textContent = strings.removed;
        if (!page.grid.children.length) showEmpty(page);
      } catch (error) {
        page.status.textContent = error && error.busy ? strings.busy : strings.error;
        remove.disabled = false;
        li.removeAttribute('aria-busy');
      }
    });
    info.append(remove);

    li.append(media, info);
    return li;
  }

  function showEmpty(page) {
    page.grid.hidden = true;
    page.empty.hidden = false;
  }

  async function renderPage(root) {
    const page = {
      grid: root.querySelector('[data-wishlist-grid]'),
      empty: root.querySelector('[data-wishlist-empty]'),
      error: root.querySelector('[data-wishlist-error]'),
      status: root.querySelector('[data-wishlist-page-status]'),
    };
    if (!page.grid || !page.empty || !page.error || !page.status) return;
    const loadingLine = root.querySelector('[data-wishlist-loading]');
    try {
      const items = await ensureLoaded({ fresh: true });
      const products = await Promise.all(items.slice(0, 100).map(fetchProduct));
      const cards = [];
      items.slice(0, 100).forEach((item, index) => {
        if (products[index]) cards.push(card(item, products[index], page));
      });
      page.grid.replaceChildren(...cards);
      if (!cards.length) showEmpty(page);
    } catch {
      page.grid.replaceChildren();
      page.grid.hidden = true;
      page.error.hidden = false;
    } finally {
      page.grid.removeAttribute('aria-busy');
      if (loadingLine) loadingLine.remove();
    }
  }

  function start() {
    const pageRoot = document.querySelector('[data-wishlist-page]');
    if (pageRoot) renderPage(pageRoot);
    else ensureLoaded().catch(() => {});
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
