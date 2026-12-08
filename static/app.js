(() => {
'use strict';
const $ = (s, r = document) => r.querySelector(s);
const app = $('#app');
const SITE = document.body.dataset.site || 'PicFinder';
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ICONS = {
  download: '<path d="M12 3v12m0 0l-4-4m4 4l4-4M4 21h16"/>', copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/>',
  heart: '<path d="M20.8 5.6a5.5 5.5 0 0 0-7.8 0L12 6.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 22l8.8-8.6a5.5 5.5 0 0 0 0-7.8z"/>',
  edit: '<path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>', plus: '<path d="M12 5v14M5 12h14"/>', x: '<path d="M18 6L6 18M6 6l12 12"/>',
  crop: '<path d="M6 2v14a2 2 0 0 0 2 2h14M2 6h14a2 2 0 0 1 2 2v14"/>', text: '<path d="M4 7V4h16v3M9 20h6M12 4v16"/>',
  sliders: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/>',
  resize: '<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>', check: '<path d="M5 13l4 4L19 7"/>', search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.35-4.35"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>', trash: '<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/>'
};
const ic = n => '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true">' + ICONS[n] + '</svg>';
const FOLDER = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';

// ── small tools ──
let toastTimer;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}
async function copyText(text, okMsg) {
  try { await navigator.clipboard.writeText(text); toast(okMsg || 'Copied'); return; } catch (e) { /* fall through */ }
  const ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select();
  try { document.execCommand('copy'); toast(okMsg || 'Copied'); } catch (e) { toast('Could not copy. Select the text and copy it by hand.'); }
  ta.remove();
}
async function api(url, opts) {
  const o = { headers: { Accept: 'application/json' } };
  if (opts && opts.method) {
    o.method = opts.method; o.headers['X-PF'] = '1';
    if (opts.body !== undefined) { o.headers['Content-Type'] = 'application/json'; o.body = JSON.stringify(opts.body); }
  }
  let r;
  try { r = await fetch(url, o); }
  catch (e) { throw new Error(navigator.onLine === false ? 'You are offline. Check your internet and try again.' : 'Could not reach ' + SITE + '. Try again in a moment.'); }
  let d = {}; try { d = await r.json(); } catch (e) { /* not json */ }
  if (!r.ok) { const er = new Error(d.error || (r.status === 429 ? 'Too many requests. Wait a minute and try again.' : 'Something went wrong (error ' + r.status + ').')); er.status = r.status; throw er; }
  return d;
}
let ME = { accounts: false, user: null };
const bigNum = n => n >= 1e9 ? (n / 1e9).toFixed(1).replace(/\.0$/, '') + ' billion' : n >= 1e6 ? (Math.floor(n / 1e5) / 10) + ' million' : n.toLocaleString();
const isOV = p => p && p.src === 'openverse';
const PID = /^(\d{1,12}|ov_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
const titleOf = p => { if (p.title) return p.title; const t = (p.tags || '').split(',')[0].trim(); return t ? t.charAt(0).toUpperCase() + t.slice(1) : 'Picture'; };
const kindOf = p => /illustration|digitized/i.test(p.type) ? 'Illustration' : /vector/i.test(p.type) ? 'Vector graphic' : 'Photograph';
const srcName = p => isOV(p) ? (p.source || 'Openverse') : 'Pixabay';
const creditLine = p => isOV(p)
  ? '"' + titleOf(p) + '" by ' + p.user + (p.lic_name ? ' is licensed under ' + p.lic_name + (p.license_url ? ' (' + p.license_url + ')' : '') : '') + '. Source: ' + p.page + ' via Openverse'
  : 'Image by ' + p.user + ' from Pixabay (' + p.page + ')';
const apaLine = p => p.user + '. (n.d.). ' + titleOf(p) + ' [' + kindOf(p) + ']. ' + srcName(p) + '. ' + p.page;
const noEdits = p => isOV(p) && /nd/.test(p.license || '');

// ── collections (kept in this browser only) ──
const store = {
  get() { try { const v = JSON.parse(localStorage.getItem('pf_collections') || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; } },
  set(v) { try { localStorage.setItem('pf_collections', JSON.stringify(v)); return true; } catch (e) { toast('Could not save. Your browser may block storage.'); return false; } }
};
const cleanName = s => String(s || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 30);

// ── routing ──
let renderId = 0;
function setNav(name) { document.querySelectorAll('[data-nav]').forEach(a => a.classList.toggle('on', a.dataset.nav === name)); }
function route() {
  const h = location.hash.replace(/^#/, '') || '/';
  const [path, qs] = h.split('?');
  const q = new URLSearchParams(qs || '');
  const parts = path.split('/').filter(Boolean).map(decodeURIComponent);
  const id = ++renderId;
  window.scrollTo(0, 0);
  const name = parts[0] || 'home';
  setNav(name === 'image' || name === 'edit' ? 'search' : name === 'collection' ? 'collections' : name);
  const views = { home, search, image: viewImage, collections, collection: viewCollection, edit: viewEdit, account, about };
  (views[name] || home)(parts, q, id).catch(e => { if (id === renderId) app.innerHTML = '<div class="error">' + esc(e.message) + '</div>'; });
  document.title = SITE + ' - free pictures for your school work';
}
window.addEventListener('hashchange', route);

// ── shared pieces ──
const CHIPS = [['nature', 'Nature'], ['science', 'Science'], ['education', 'School'], ['people', 'People'], ['computer', 'Technology'], ['food', 'Food']];
function srcSwitch(cur, q) {
  const link = v => { const p = new URLSearchParams(q || ''); p.set('src', v); ['colors', 'minw', 'category', 'lic'].forEach(k => p.delete(k)); return '#/search?' + p; };
  return '<div class="seg" id="srcs" role="group" aria-label="Where to search"><a class="segb' + (cur !== 'openverse' ? ' on' : '') + '" href="' + link('pixabay') + '">Pixabay</a>'
    + '<a class="segb' + (cur === 'openverse' ? ' on' : '') + '" href="' + link('openverse') + '">Creative Commons</a></div>';
}
function searchForm(q) {
  return '<form class="searchbar" id="sf" role="search"><input type="search" name="q" value="' + esc(q || '') + '" placeholder="Search free images..." maxlength="100" aria-label="Search pictures" autocomplete="off">'
    + '<button class="btn primary" type="submit" aria-label="Search">' + ic('search') + '</button></form>';
}
function wireSearch(extra) {
  const f = $('#sf'); if (!f) return;
  f.addEventListener('submit', e => {
    e.preventDefault();
    const p = new URLSearchParams(extra || ''); const v = f.q.value.trim();
    if (v) p.set('q', v); else p.delete('q');
    location.hash = '#/search' + (p.toString() ? '?' + p : '');
  });
}
function cardHtml(p) {
  return '<div class="card"><a href="#/image/' + p.id + '" aria-label="' + esc(titleOf(p)) + '"><img src="' + esc(p.thumb) + '" alt="' + esc(p.tags) + '" loading="lazy" width="' + (p.tw || 640) + '" height="' + (p.th || 480) + '"></a>'
    + '<button class="dl" data-dl="' + p.id + '" aria-label="Download ' + esc(titleOf(p)) + '">' + ic('download') + '</button></div>';
}
function wireDownloads(root) {
  root.querySelectorAll('[data-dl]').forEach(b => b.addEventListener('click', e => { e.preventDefault(); location.assign('/img/' + b.dataset.dl + '/small?dl=1'); }));
}

// ── home ──
async function home(parts, q, id) {
  app.innerHTML = '<section class="hero"><h1>Find free pictures<br>for your school work</h1><p>Every picture shows who made it and how to credit them.</p>' + searchForm('') + '<div class="stats" id="stats" hidden></div></section>'
    + '<div class="chips">' + CHIPS.map(c => '<a class="chip" href="#/search?category=' + c[0] + '">' + c[1] + '</a>').join('') + '</div>'
    + '<div class="row"><h2>Popular today</h2><a href="#/search">See all &rarr;</a></div><div id="pop" class="grid"></div>';
  wireSearch();
  api('/api/stats').then(d => {
    const el = $('#stats'); if (!el || id !== renderId) return;
    el.hidden = false;
    el.innerHTML = '<b>Over ' + bigNum(d.total) + '</b> free images and media to search<small>Pixabay ' + bigNum(d.pixabay) + '+' + (d.openverse ? ' &middot; Openverse ' + bigNum(d.openverse) + '+' : '') + ' &middot; approximate (Pixabay\'s number also counts videos and music)</small>';
  }).catch(() => {});
  try {
    const d = await api('/api/search');
    if (id !== renderId) return;
    $('#pop').innerHTML = d.hits.slice(0, 8).map(cardHtml).join('');
    wireDownloads($('#pop'));
  } catch (e) { if (id === renderId) $('#pop').outerHTML = '<div class="error" style="grid-column:1/-1">' + esc(e.message) + '</div>'; }
}

// ── search ──
const OPTS = {
  type: ['Photos|photo', 'Illustrations|illustration', 'Vectors|vector', 'All types|all'],
  orientation: ['Any shape|all', 'Wide|horizontal', 'Tall|vertical'],
  lic: ['Any license|', 'Can be edited|modification', 'Can be used commercially|commercial'],
  colors: ['Any colour|', 'Black & white|grayscale', 'Red|red', 'Orange|orange', 'Yellow|yellow', 'Green|green', 'Turquoise|turquoise', 'Blue|blue', 'Lilac|lilac', 'Pink|pink', 'White|white', 'Gray|gray', 'Black|black', 'Brown|brown', 'Transparent|transparent'],
  minw: ['Any size|0', 'Large (1280px+)|1280', 'Very large (1920px+)|1920']
};
const DEFAULTS = { type: 'photo', orientation: 'all', colors: '', minw: '0', lic: '' };
async function search(parts, q, id) {
  const text = q.get('q') || '', ov = q.get('src') === 'openverse', cat = ov ? '' : (q.get('category') || '');
  const catName = (CHIPS.find(c => c[0] === cat) || [])[1];
  const sel = k => '<select data-f="' + k + '" aria-label="' + k + '" class="' + ((q.get(k) || DEFAULTS[k]) !== DEFAULTS[k] ? 'on' : '') + '">'
    + OPTS[k].map(o => { const [l, v] = o.split('|'); return '<option value="' + v + '"' + ((q.get(k) || DEFAULTS[k]) === v ? ' selected' : '') + '>' + l + '</option>'; }).join('') + '</select>';
  app.innerHTML = srcSwitch(ov ? 'openverse' : 'pixabay', q) + searchForm(text) + '<div class="filters">' + (ov ? sel('orientation') + sel('lic') + sel('type') : sel('orientation') + sel('colors') + sel('minw') + sel('type')) + '</div>'
    + (ov ? '<p class="muted" style="font-size:.85rem;margin:4px 0 8px">Creative Commons pictures from museums, Flickr, Wikimedia and more. Each one has its own license: check it on the picture page.</p>'
      : '<div class="chips" style="justify-content:flex-start">' + CHIPS.map(c => '<a class="chip' + (c[0] === cat ? ' on' : '') + '" href="#/search?category=' + (c[0] === cat ? '' : c[0]) + '">' + c[1] + '</a>').join('') + '</div>')
    + '<div class="row"><h2 id="sh">' + esc(text ? 'Results for "' + text + '"' : (ov ? 'Creative Commons pictures' : (catName || 'Popular pictures'))) + '</h2><span class="muted" id="cnt"></span></div>'
    + '<div id="res" class="grid"></div><div id="msg"></div><div class="more" id="more"></div>';
  const keep = new URLSearchParams(); ['src', 'category', 'type', 'orientation', 'colors', 'minw', 'lic'].forEach(k => { if (q.get(k)) keep.set(k, q.get(k)); });
  wireSearch(keep);
  document.querySelectorAll('[data-f]').forEach(s => s.addEventListener('change', () => {
    const p = new URLSearchParams(q); p.set(s.dataset.f, s.value);
    if (p.get(s.dataset.f) === DEFAULTS[s.dataset.f]) p.delete(s.dataset.f);
    location.hash = '#/search' + (p.toString() ? '?' + p : '');
  }));
  let page = 0, busy = false;
  async function load() {
    if (busy) return; busy = true;
    const more = $('#more'); more.innerHTML = ''; $('#msg').innerHTML = page ? '' : '<p class="state">Searching...</p>';
    const p = new URLSearchParams(q); p.set('page', page + 1);
    try {
      const d = await api('/api/search?' + p);
      if (id !== renderId) return;
      page = d.page; $('#msg').innerHTML = '';
      if (d.need_query) {
        $('#msg').innerHTML = '<div class="state"><div class="big">&#128269;</div><h2>Type a word to search</h2><p>For example: volcano, map, cell, market.</p></div>'; $('#cnt').textContent = '';
      } else if (!d.hits.length && page === 1) {
        $('#msg').innerHTML = '<div class="state"><div class="big">&#128269;</div><h2>No pictures found</h2><p>Try a different word, or remove a filter.</p></div>'; $('#cnt').textContent = '';
      } else {
        $('#res').insertAdjacentHTML('beforeend', d.hits.map(cardHtml).join(''));
        wireDownloads($('#res'));
        $('#cnt').textContent = d.total.toLocaleString() + ' found';
        if (d.has_more) more.innerHTML = '<button class="btn" id="mb">Load more</button>', $('#mb').addEventListener('click', load);
      }
    } catch (e) {
      if (id !== renderId) return;
      $('#msg').innerHTML = '<div class="error">' + esc(e.message) + ' <button class="btn" id="retry" style="margin-left:8px;padding:6px 12px">Try again</button></div>';
      $('#retry').addEventListener('click', () => { busy = false; load(); });
    } finally { busy = false; }
  }
  await load();
}

// ── picture page ──
async function viewImage(parts, q, id) {
  const pid = parts[1];
  if (!PID.test(pid || '')) throw new Error('That picture link is not valid.');
  app.innerHTML = '<p class="loading">Loading...</p>';
  const p = await api('/api/image/' + pid);
  if (id !== renderId) return;
  let size = 'small';
  const tags = (p.tags || '').split(',').map(t => t.trim()).filter(Boolean);
  app.innerHTML = '<p><a href="javascript:history.back()">&larr; Back</a></p><div class="detail"><div class="photo"><img src="/img/' + p.id + '/small" alt="' + esc(p.tags) + '"></div>'
    + '<div class="stack"><h1>' + esc(titleOf(p)) + '</h1>'
    + (isOV(p)
      ? '<div class="by">By ' + (p.creator_url ? '<a href="' + esc(p.creator_url) + '" target="_blank" rel="noopener">' + esc(p.user) + '</a>' : esc(p.user)) + ' &middot; ' + (p.page ? '<a href="' + esc(p.page) + '" target="_blank" rel="noopener">original page (' + esc(srcName(p)) + ')</a>' : esc(srcName(p))) + '</div>'
        + '<div class="lic">' + ic('info') + '<span>License: ' + (p.license_url ? '<a href="' + esc(p.license_url) + '" target="_blank" rel="noopener">' + esc(p.lic_name) + '</a>' : esc(p.lic_name)) + '. '
        + (/^cc0|^pdm/.test(p.license) ? 'No credit is required, but it is good practice. ' : '<b>You must give credit.</b> Use "Copy credit". ')
        + (/nc/.test(p.license) ? 'Not for commercial use. ' : '') + (/nd/.test(p.license) ? 'No changes allowed, so editing is turned off. ' : '') + (/sa/.test(p.license) ? 'If you change it, share your version under the same license. ' : '')
        + '<a href="https://creativecommons.org/share-your-work/cclicenses/" target="_blank" rel="noopener">What do these mean?</a></span></div>'
      : '<div class="by">Photo by <a href="' + esc(p.page) + '" target="_blank" rel="noopener">' + esc(p.user) + '</a> on Pixabay</div>'
        + '<div class="lic">' + ic('info') + '<span>Free to use under the <a href="https://pixabay.com/service/terms/" target="_blank" rel="noopener">Pixabay Content License</a>. Giving credit is not required, but it is good practice for school work. Do not sell the picture unchanged.</span></div>')
    + '<div><b>Size</b><div class="seg" id="seg"><button data-s="small" class="on">' + (isOV(p) ? 'Standard' : 'Small (640px wide)') + '</button><button data-s="large">' + (isOV(p) ? 'Large (if available)' : 'Large (up to 1280px)') + '</button></div>'
    + '<small class="muted">Original: ' + esc(p.ow) + ' x ' + esc(p.oh) + ' px. ' + (isOV(p) ? 'The full original is on the original page.' : 'The full original needs Pixabay\'s own site.') + '</small></div>'
    + '<a class="btn primary block" id="dl" href="/img/' + p.id + '/small?dl=1">' + ic('download') + ' Download</a>'
    + '<button class="btn block" id="cc">' + ic('copy') + ' Copy credit</button>'
    + '<div class="credit" id="cr">' + esc(creditLine(p)) + '</div>'
    + '<button class="btn block" id="apa">' + ic('copy') + ' Copy APA-style reference</button>'
    + '<button class="btn block" id="sv">' + ic('heart') + ' Save to collection</button>'
    + (noEdits(p) ? '' : '<a class="btn block" href="#/edit/' + p.id + '">' + ic('edit') + ' Edit this picture</a>')
    + (tags.length ? '<div class="tags">' + tags.map(t => '<span>' + esc(t) + '</span>').join('') + '</div>' : '') + '</div></div>';
  $('#seg').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return; size = b.dataset.s;
    $('#seg').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
    $('#dl').href = '/img/' + p.id + '/' + size + '?dl=1';
  });
  $('#cc').addEventListener('click', () => copyText(creditLine(p), 'Credit copied'));
  $('#apa').addEventListener('click', () => copyText(apaLine(p), 'Reference copied. Check the format with your teacher.'));
  $('#sv').addEventListener('click', () => saveSheet(p));
}

// ── collections ──
function sheet(html) {
  const o = document.createElement('div'); o.className = 'overlay';
  o.innerHTML = '<div class="sheet" role="dialog" aria-modal="true">' + html + '</div>';
  o.addEventListener('click', e => { if (e.target === o) o.remove(); });
  document.addEventListener('keydown', function esc1(e) { if (e.key === 'Escape') { o.remove(); document.removeEventListener('keydown', esc1); } });
  document.body.appendChild(o); return o;
}
// Signed-in people keep collections in their account; guests keep them in this browser.
const guestCols = () => store.get().map(c => ({ id: c.name, name: c.name, items: c.items || [] }));
const sameId = (a, b) => String(a) === String(b);
const C = {
  async list() {
    if (ME.user) {
      try { return (await api('/api/collections')).collections; }
      catch (e) { if (e.status === 401) { ME.user = null; toast('Your session ended. Please sign in again.'); return guestCols(); } throw e; }
    }
    return guestCols();
  },
  async create(name) {
    if (ME.user) return (await api('/api/collections', { method: 'POST', body: { name } })).collection;
    const all = store.get();
    if (all.length >= 20) throw new Error('You can have up to 20 collections.');
    if (all.some(c => c.name.toLowerCase() === name.toLowerCase())) throw new Error('You already have a collection with that name.');
    all.push({ name, items: [] }); if (!store.set(all)) throw new Error('Could not save in this browser.');
    return { id: name, name, items: [] };
  },
  async remove(id) {
    if (ME.user) { await api('/api/collections/' + encodeURIComponent(id), { method: 'DELETE' }); return; }
    store.set(store.get().filter(c => c.name !== id));
  },
  async add(id, p) {
    if (ME.user) { await api('/api/collections/' + encodeURIComponent(id) + '/items', { method: 'POST', body: { pic_id: String(p.id), tags: (p.tags || p.title || '').slice(0, 300) } }); return; }
    const all = store.get(), c = all.find(x => x.name === id);
    if (!c) throw new Error('That collection was not found.');
    if (c.items.some(x => sameId(x.id, p.id))) return;
    if (c.items.length >= 30) throw new Error('A collection holds up to 30 pictures.');
    c.items.push({ id: p.id, tags: p.tags || p.title || '' }); store.set(all);
  },
  async drop(id, pid) {
    if (ME.user) { await api('/api/collections/' + encodeURIComponent(id) + '/items/' + encodeURIComponent(pid), { method: 'DELETE' }); return; }
    const all = store.get(), c = all.find(x => x.name === id); if (c) { c.items = c.items.filter(x => !sameId(x.id, pid)); store.set(all); }
  }
};
const where = () => ME.user ? 'Saved to your account (' + esc(ME.user.email) + ').' : ME.accounts ? 'You are a guest, so collections stay in this browser. <a href="#/account" data-close>Sign in</a> to keep them on any device.' : 'Collections are kept in this browser only.';
async function saveSheet(p) {
  const o = sheet('<p class="muted">Loading...</p>');
  const draw = async () => {
    let cols;
    try { cols = await C.list(); } catch (e) { o.remove(); toast(e.message); return; }
    $('.sheet', o).innerHTML = '<h3>Save to collection</h3>'
      + (cols.length ? cols.map(c => '<label class="pick"><input type="checkbox" data-id="' + esc(c.id) + '"' + (c.items.some(x => sameId(x.id, p.id)) ? ' checked' : '') + '> ' + esc(c.name) + ' <span class="muted">(' + c.items.length + ')</span></label>').join('') : '<p class="muted">You have no collections yet.</p>')
      + '<p style="margin:14px 0 6px"><b>New collection</b></p><input type="text" id="nn" maxlength="30" placeholder="e.g. Science project"><div class="stack" style="margin-top:10px"><button class="btn primary" id="mk">' + ic('plus') + ' Create and save here</button><button class="btn" id="dn">Done</button></div>'
      + '<p class="muted" style="font-size:.8rem">' + where() + '</p>';
    $('.sheet', o).querySelectorAll('[data-id]').forEach(cb => cb.addEventListener('change', async () => {
      cb.disabled = true;
      try { if (cb.checked) await C.add(cb.dataset.id, p); else await C.drop(cb.dataset.id, p.id); } catch (e) { toast(e.message); }
      draw();
    }));
    $('#mk', o).addEventListener('click', async () => {
      const n = cleanName($('#nn', o).value); if (!n) { toast('Type a name first.'); return; }
      try { const c = await C.create(n); await C.add(c.id, p); toast('Saved to ' + n); } catch (e) { toast(e.message); }
      draw();
    });
    $('#dn', o).addEventListener('click', () => o.remove());
    o.querySelectorAll('[data-close]').forEach(a => a.addEventListener('click', () => o.remove()));
  };
  draw();
}
async function collections(parts, q, id) {
  app.innerHTML = '<p class="loading">Loading...</p>';
  const cols = await C.list();
  if (id !== renderId) return;
  app.innerHTML = '<h1>My Collections</h1><button class="btn primary block" id="nc" style="max-width:420px">' + ic('plus') + ' New collection</button>'
    + (cols.length ? '<div class="folders">' + cols.map(c => '<a class="folder" href="#/collection/' + encodeURIComponent(c.id) + '">' + FOLDER + '<b>' + esc(c.name) + '</b><small>' + c.items.length + ' picture' + (c.items.length === 1 ? '' : 's') + '</small></a>').join('') + '</div>'
      : '<div class="state"><div class="big">&#128193;</div><p>No collections yet. Open a picture and tap "Save to collection".</p></div>')
    + '<p class="muted" style="font-size:.85rem">' + (ME.user ? where() : (ME.accounts ? 'You are a guest: collections stay in this browser on this device, and clearing browser data deletes them. <a href="#/account">Sign in</a> to keep them safe.' : 'Collections stay in this browser on this device. Clearing your browser data deletes them.')) + '</p>';
  $('#nc').addEventListener('click', () => {
    const o = sheet('<h3>New collection</h3><input type="text" id="nn" maxlength="30" placeholder="e.g. Poster ideas"><div class="stack" style="margin-top:10px"><button class="btn primary" id="mk">Create</button></div>');
    $('#nn', o).focus();
    $('#mk', o).addEventListener('click', async () => {
      const n = cleanName($('#nn', o).value); if (!n) return toast('Type a name first.');
      try { await C.create(n); o.remove(); collections([], null, renderId); } catch (e) { toast(e.message); }
    });
  });
}
async function viewCollection(parts, q, id) {
  const cid = parts[1] || '';
  const all = await C.list(), c = all.find(x => sameId(x.id, cid));
  if (id !== renderId) return;
  if (!c) { app.innerHTML = '<div class="state"><p>That collection was not found.</p><a class="btn" href="#/collections">Back to collections</a></div>'; return; }
  app.innerHTML = '<p><a href="#/collections">&larr; Collections</a></p><div class="row"><h1>' + esc(c.name) + '</h1><button class="btn" id="del">' + ic('trash') + ' Delete</button></div>'
    + (c.items.length ? '<div class="grid">' + c.items.map(it => '<div class="card"><a href="#/image/' + esc(it.id) + '"><img src="/img/' + esc(it.id) + '/small" alt="' + esc(it.tags) + '" loading="lazy"></a><button class="rm" data-rm="' + esc(it.id) + '" aria-label="Remove from collection">' + ic('x') + '</button></div>').join('') + '</div>'
      : '<div class="state"><p>This collection is empty. Open a picture and tap "Save to collection".</p></div>');
  document.querySelectorAll('[data-rm]').forEach(b => b.addEventListener('click', async () => {
    try { await C.drop(c.id, b.dataset.rm); } catch (e) { toast(e.message); }
    viewCollection(parts, q, renderId);
  }));
  $('#del').addEventListener('click', () => {
    const o = sheet('<h3>Delete "' + esc(c.name) + '"?</h3><p class="muted">The pictures themselves are not deleted, only this list.</p><div class="stack"><button class="btn primary" id="y">Delete</button><button class="btn" id="n">Cancel</button></div>');
    $('#n', o).addEventListener('click', () => o.remove());
    $('#y', o).addEventListener('click', async () => { try { await C.remove(c.id); o.remove(); location.hash = '#/collections'; } catch (e) { toast(e.message); } });
  });
}

// ── account ──
async function account(parts, q, id) {
  if (!ME.accounts) { app.innerHTML = '<div class="state"><div class="big">&#128100;</div><h2>Accounts are not turned on yet</h2><p>You can use ' + esc(SITE) + ' as a guest. Everything works, and collections stay in this browser.</p><a class="btn" href="#/">Back home</a></div>'; return; }
  if (ME.user) {
    const local = store.get().filter(c => c.items && c.items.length);
    app.innerHTML = '<h1>My account</h1><div class="acct"><p>Signed in as <b>' + esc(ME.user.email) + '</b></p>'
      + (local.length ? '<div class="ok"><b>Add your guest collections?</b><p style="margin:.4em 0">This device has ' + local.length + ' guest collection' + (local.length === 1 ? '' : 's') + '. Add ' + (local.length === 1 ? 'it' : 'them') + ' to your account so you can open ' + (local.length === 1 ? 'it' : 'them') + ' anywhere.</p><button class="btn primary" id="imp">Add to my account</button></div>' : '')
      + '<a class="btn primary" href="#/collections">My collections</a><a class="btn" href="#/search">Search pictures</a><button class="btn" id="out">Sign out</button></div>';
    const imp = $('#imp'); if (imp) imp.addEventListener('click', async () => {
      imp.disabled = true;
      try {
        const d = await api('/api/collections/import', { method: 'POST', body: { collections: store.get().map(c => ({ name: c.name, items: (c.items || []).map(i => ({ pic_id: String(i.id), tags: i.tags || '' })) })) } });
        store.set([]); toast(d.added + ' collection' + (d.added === 1 ? '' : 's') + ' added' + (d.skipped ? ' (' + d.skipped + ' skipped: same name or limit)' : '')); account(parts, q, renderId);
      } catch (e) { imp.disabled = false; toast(e.message); }
    });
    $('#out').addEventListener('click', async () => { try { await api('/api/auth/logout', { method: 'POST', body: {} }); } catch (e) { /* ignore */ } ME = { accounts: true, user: null }; toast('Signed out'); location.hash = '#/'; });
    return;
  }
  const signup = q.get('mode') === 'signup';
  app.innerHTML = '<h1>' + (signup ? 'Create an account' : 'Sign in') + '</h1>'
    + (signup ? '<div class="acct" id="howto"><div class="ok"><b>How it works</b><ol style="margin:.4em 0 0;padding-left:20px"><li>Create your account here.</li><li>Open your email and tap <b>Confirm email address</b>.</li><li>Come back to ' + esc(SITE) + ' and tap <b>Sign in</b>.</li></ol><p class="muted" style="margin:.5em 0 0;font-size:.85rem">After you tap the confirm link, it may open a page that does not work. That is okay: your account is confirmed. Just come back and sign in.</p></div></div>' : '')
    + '<div class="seg" style="max-width:440px"><a class="segb' + (signup ? '' : ' on') + '" href="#/account">Sign in</a><a class="segb' + (signup ? ' on' : '') + '" href="#/account?mode=signup">Create account</a></div>'
    + '<form class="acct" id="af" novalidate><label>Email<input type="email" name="email" autocomplete="email" required maxlength="254"></label>'
    + '<label>Password' + (signup ? ' (8 or more characters)' : '') + '<input type="password" name="password" autocomplete="' + (signup ? 'new-password' : 'current-password') + '" required minlength="8" maxlength="72"></label>'
    + '<div id="am"></div><button class="btn primary" type="submit">' + (signup ? 'Create account' : 'Sign in') + '</button>'
    + '<p class="muted" style="font-size:.85rem;margin:0">We only keep your email and your saved collections. No tracking.</p>'
    + '<a class="btn" href="#/">Continue as guest</a></form>';
  $('#af').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target, btn = f.querySelector('button[type=submit]'), msg = $('#am');
    msg.innerHTML = ''; btn.disabled = true;
    try {
      const d = await api('/api/auth/' + (signup ? 'signup' : 'login'), { method: 'POST', body: { email: f.email.value, password: f.password.value } });
      if (d.confirm) { const hw = $('#howto'); if (hw) hw.remove(); f.innerHTML = '<div class="ok"><b>Account created. One more step!</b><ol style="margin:.4em 0 0;padding-left:20px"><li>Open the email we just sent you (check spam too).</li><li>Tap <b>Confirm email address</b>.</li><li>Come back here and sign in.</li></ol><p class="muted" style="margin:.5em 0 0;font-size:.85rem">After you tap the link, it may open a page that does not work. Ignore it: your account is confirmed.</p></div><a class="btn primary" href="#/account">Go to Sign in</a>'; return; }
      ME = { accounts: true, user: d.user }; toast('Signed in');
      location.hash = store.get().some(c => c.items && c.items.length) ? '#/account' : '#/';
    } catch (er) { msg.innerHTML = '<div class="error">' + esc(er.message) + '</div>'; btn.disabled = false; }
  });
}

// ── editor (everything happens in the browser; nothing is uploaded) ──
async function viewEdit(parts, q, id) {
  const pid = parts[1];
  if (!PID.test(pid || '')) throw new Error('That picture link is not valid.');
  app.innerHTML = '<p class="loading">Loading the picture...</p>';
  const p = await api('/api/image/' + pid);
  if (noEdits(p)) throw new Error('This picture has a "no changes" license (ND), so it cannot be edited here. You can still download and credit it.');
  const img = new Image();
  await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('The picture could not be loaded for editing. Try again in a moment.')); img.src = '/img/' + pid + '/large'; });
  if (id !== renderId) return;
  const S = { ratio: 0, zoom: 1, px: .5, py: .5, filter: 'none', width: 0, fmt: 'png', text: '', tsize: 8, tcolor: '#ffffff', tx: 50, ty: 85, tool: 'crop' };
  app.innerHTML = '<p><a href="#/image/' + pid + '">&larr; Back to picture</a></p><div class="editor"><div><canvas id="cv" aria-label="Preview of your edited picture"></canvas></div><div>'
    + '<div class="tools" role="tablist">' + [['crop', 'Crop', 'crop'], ['text', 'Text', 'text'], ['filter', 'Filters', 'sliders'], ['size', 'Resize', 'resize'], ['save', 'Download', 'download']].map(t => '<button data-t="' + t[0] + '" role="tab">' + ic(t[2]) + t[1] + '</button>').join('') + '</div>'
    + '<div class="panel" id="pn"></div></div></div>';
  const cv = $('#cv'), ctx = cv.getContext('2d', { willReadFrequently: true });
  const FILTERS = ['none|Original', 'gray|Grayscale', 'sepia|Sepia', 'warm|Warm', 'cool|Cool', 'bright|Bright', 'contrast|Contrast', 'fade|Fade'];
  function render() {
    const iw = img.naturalWidth, ih = img.naturalHeight, ratio = S.ratio || iw / ih;
    let cw, ch; if (iw / ih > ratio) { ch = ih; cw = ih * ratio; } else { cw = iw; ch = iw / ratio; }
    cw /= S.zoom; ch /= S.zoom;
    const sx = (iw - cw) * S.px, sy = (ih - ch) * S.py;
    const ow = Math.max(50, Math.min(3000, Math.round(S.width || cw))), oh = Math.max(50, Math.round(ow / ratio));
    cv.width = ow; cv.height = oh; ctx.drawImage(img, sx, sy, cw, ch, 0, 0, ow, oh);
    if (S.filter !== 'none') {
      const d = ctx.getImageData(0, 0, ow, oh), a = d.data, cl = v => v < 0 ? 0 : v > 255 ? 255 : v;
      for (let i = 0; i < a.length; i += 4) {
        let r = a[i], g = a[i + 1], b = a[i + 2];
        if (S.filter === 'gray') { r = g = b = .299 * r + .587 * g + .114 * b; }
        else if (S.filter === 'sepia') { const R = .393 * r + .769 * g + .189 * b, G = .349 * r + .686 * g + .168 * b, B = .272 * r + .534 * g + .131 * b; r = R; g = G; b = B; }
        else if (S.filter === 'warm') { r *= 1.1; b *= .9; }
        else if (S.filter === 'cool') { r *= .9; b *= 1.1; }
        else if (S.filter === 'bright') { r += 30; g += 30; b += 30; }
        else if (S.filter === 'contrast') { r = (r - 128) * 1.3 + 128; g = (g - 128) * 1.3 + 128; b = (b - 128) * 1.3 + 128; }
        else if (S.filter === 'fade') { r = r * .8 + 40; g = g * .8 + 40; b = b * .8 + 40; }
        a[i] = cl(r); a[i + 1] = cl(g); a[i + 2] = cl(b);
      }
      ctx.putImageData(d, 0, 0);
    }
    if (S.text.trim()) {
      const fs = Math.round(ow * S.tsize / 100);
      ctx.font = '700 ' + fs + 'px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round'; ctx.lineWidth = Math.max(2, fs / 8); ctx.strokeStyle = 'rgba(0,0,0,.6)'; ctx.fillStyle = S.tcolor;
      const x = ow * S.tx / 100, y = oh * S.ty / 100; ctx.strokeText(S.text, x, y, ow * .95); ctx.fillText(S.text, x, y, ow * .95);
    }
  }
  const rng = (k, l, mn, mx, st, v) => '<label>' + l + '<input type="range" data-k="' + k + '" min="' + mn + '" max="' + mx + '" step="' + st + '" value="' + v + '"></label>';
  function panel() {
    document.querySelectorAll('[data-t]').forEach(b => { b.classList.toggle('on', b.dataset.t === S.tool); b.setAttribute('aria-selected', b.dataset.t === S.tool); });
    const pn = $('#pn'), iw = img.naturalWidth, ih = img.naturalHeight;
    if (S.tool === 'crop') pn.innerHTML = '<div class="chips">' + [['0', 'Original'], ['1', '1:1'], ['1.3333', '4:3'], ['1.7778', '16:9'], ['0.75', '3:4'], ['0.5625', '9:16']].map(r => '<button class="chip' + (String(S.ratio) === r[0] ? ' on' : '') + '" data-r="' + r[0] + '">' + r[1] + '</button>').join('') + '</div>'
      + rng('zoom', 'Zoom', 1, 3, .05, S.zoom) + rng('px', 'Move left / right', 0, 1, .01, S.px) + rng('py', 'Move up / down', 0, 1, .01, S.py);
    else if (S.tool === 'text') pn.innerHTML = '<label>Text<input type="text" id="tt" maxlength="60" value="' + esc(S.text) + '" placeholder="Type something..."></label>'
      + rng('tsize', 'Size', 3, 20, 1, S.tsize) + rng('tx', 'Left / right', 0, 100, 1, S.tx) + rng('ty', 'Up / down', 0, 100, 1, S.ty) + '<label>Colour<input type="color" id="tc" value="' + S.tcolor + '"></label>';
    else if (S.tool === 'filter') pn.innerHTML = '<div class="chips">' + FILTERS.map(f => { const [v, l] = f.split('|'); return '<button class="chip' + (S.filter === v ? ' on' : '') + '" data-f="' + v + '">' + l + '</button>'; }).join('') + '</div>';
    else if (S.tool === 'size') pn.innerHTML = '<label>Width in pixels<input type="number" id="ww" min="50" max="3000" value="' + cv.width + '"></label><small class="muted">The original is ' + iw + ' x ' + ih + ' px. Making it bigger than that makes it look blurry.</small>'
      + '<label>File type<select id="ff"><option value="png"' + (S.fmt === 'png' ? ' selected' : '') + '>PNG (best quality)</option><option value="jpeg"' + (S.fmt === 'jpeg' ? ' selected' : '') + '>JPG (smaller file)</option></select></label>';
    else pn.innerHTML = '<button class="btn primary block" id="go">' + ic('download') + ' Download edited picture</button><button class="btn block" id="cc2">' + ic('copy') + ' Copy credit</button><p class="muted" style="font-size:.85rem">Please credit the creator when you use the picture: ' + esc(creditLine(p)) + '</p>';
    pn.querySelectorAll('[data-k]').forEach(r => r.addEventListener('input', () => { S[r.dataset.k] = parseFloat(r.value); render(); }));
    pn.querySelectorAll('[data-r]').forEach(b => b.addEventListener('click', () => { S.ratio = parseFloat(b.dataset.r); S.width = 0; render(); panel(); }));
    pn.querySelectorAll('[data-f]').forEach(b => b.addEventListener('click', () => { S.filter = b.dataset.f; render(); panel(); }));
    const t = $('#tt'); if (t) t.addEventListener('input', () => { S.text = t.value; render(); });
    const tc = $('#tc'); if (tc) tc.addEventListener('input', () => { S.tcolor = tc.value; render(); });
    const ww = $('#ww'); if (ww) ww.addEventListener('change', () => { S.width = Math.max(50, Math.min(3000, parseInt(ww.value, 10) || 640)); render(); });
    const ff = $('#ff'); if (ff) ff.addEventListener('change', () => { S.fmt = ff.value; });
    const go = $('#go'); if (go) go.addEventListener('click', () => {
      cv.toBlob(b => {
        if (!b) return toast('Could not make the file. Try a smaller width.');
        const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = 'picfinder-' + String(pid).slice(-8) + '-edit.' + (S.fmt === 'jpeg' ? 'jpg' : 'png');
        document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      }, 'image/' + S.fmt, .92);
    });
    const c2 = $('#cc2'); if (c2) c2.addEventListener('click', () => copyText(creditLine(p), 'Credit copied'));
  }
  document.querySelectorAll('[data-t]').forEach(b => b.addEventListener('click', () => { S.tool = b.dataset.t; panel(); }));
  render(); panel();
}

// ── about ──
async function about() {
  app.innerHTML = '<div class="about"><h1>About ' + esc(SITE) + '</h1>'
    + '<p>' + esc(SITE) + ' helps students find free pictures for reports, posters and presentations, and shows how to credit them.</p>'
    + '<h2>Where the pictures come from</h2><p>The <b>Pixabay</b> tab uses <a href="https://pixabay.com" target="_blank" rel="noopener">Pixabay</a> through its free API. The <b>Creative Commons</b> tab uses <a href="https://openverse.org" target="_blank" rel="noopener">Openverse</a>, a free search of openly licensed pictures run by WordPress. Each picture page shows the creator and a link back to the original.</p>'
    + '<h2>Using the pictures</h2><ul><li>Pixabay pictures are free to use under the <a href="https://pixabay.com/service/terms/" target="_blank" rel="noopener">Pixabay Content License</a>.</li><li>Credit is not required, but it is good practice. Use "Copy credit" or the APA-style reference.</li><li>Creative Commons pictures each have their own license. Most need credit, some forbid changes (ND) or commercial use (NC). The picture page tells you.</li><li>Do not sell a picture unchanged, and do not suggest that the photographer supports you.</li><li>Be careful with pictures that show recognisable people or brand logos. The license does not cover everything about them.</li></ul>'
    + '<h2>Your privacy</h2><p>You can use the site as a guest: no email, and your collections stay in your own browser. If you create an account, we keep only your email and your saved collections, and only you can see them. There is no tracking. Editing happens on your device and the edited picture is never uploaded. This page is a general note, not legal advice.</p>'
    + '<h2>Safe search</h2><p>Pixabay\'s SafeSearch is always on, and Openverse\'s mature-content filter is on. No filter is perfect, so tell a teacher if something wrong shows up.</p>'
    + '<p class="muted">This is a school project. It is not run by or endorsed by Pixabay or Openverse. This page is a general guide and not legal advice.</p></div>';
}

const boot = () => api('/api/me').then(m => { ME = m; }).catch(() => {}).then(route);
boot();
})();
