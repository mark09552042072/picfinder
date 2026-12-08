(() => {
'use strict';
const $ = s => document.querySelector(s);
const big = n => n >= 1e9 ? (n / 1e9).toFixed(1).replace(/\.0$/, '') + ' billion' : n >= 1e6 ? Math.floor(n / 1e5) / 10 + ' million' : n.toLocaleString();
const mil = n => n >= 1e6 ? (Math.floor(n / 1e5) / 10) + ' million' : n.toLocaleString();
// arriving from the confirmation email: say what to do next, and clear any codes from the address bar
(() => {
  const raw = (location.hash + '&' + location.search).toLowerCase();
  const n = $('#notice');
  if (/error=|error_code=|error_description=/.test(raw)) { n.textContent = 'That confirmation link has expired or was already used. Try signing in. If it says to confirm your email, create the account again.'; n.hidden = false; }
  else if (/type=signup|type=email|access_token=|code=/.test(raw)) { n.innerHTML = '<b>Email confirmed.</b> Your account is ready. Tap <b>Sign in</b> below to continue.'; n.hidden = false; }
  if (!n.hidden) { try { history.replaceState(null, '', location.pathname); } catch (e) { /* ignore */ } }
})();
fetch('/api/stats').then(r => r.ok ? r.json() : Promise.reject()).then(d => {
  $('#big').textContent = (d.openverse ? 'Over ' : 'Over ') + big(d.total);
  $('#split').textContent = 'Pixabay ' + mil(d.pixabay) + '+' + (d.openverse ? ' · Openverse ' + mil(d.openverse) + '+' : '');
  const n = $('#note'); n.hidden = false;
  n.textContent = 'Counts are approximate. Pixabay\'s number is the total it publishes and also includes videos and music. ' + (d.openverse ? 'Openverse\'s number is its image count, updated by the site every few hours.' : 'Openverse\'s count could not be loaded right now.');
}).catch(() => { $('#big').textContent = 'Millions of'; $('#split').textContent = ''; });
fetch('/api/me').then(r => r.json()).then(m => {
  if (m.accounts && !m.user) { $('#go-login').hidden = false; $('#go-signup').hidden = false; }
  if (!m.accounts) $('#acc-panel').hidden = true;
  if (m.user) {
    $('#go-guest').textContent = 'Open PicFinder'; $('#go-guest').classList.remove('line'); $('#go-guest').classList.add('primary');
    const w = $('#who'); w.hidden = false; w.textContent = 'Signed in as ' + m.user.email;
  }
}).catch(() => {});
// picture slideshow: slow crossfade, pause button, stops on touch/hover, off for "reduce motion"
const imgs = [...document.querySelectorAll('.slides img')], dots = $('#dots'), btn = $('#rotbtn'), box = $('#rot');
let cur = 0, timer = null, paused = false, hover = false;
imgs.forEach((_, i) => { const d = document.createElement('i'); if (!i) d.className = 'on'; dots.appendChild(d); });
function show(n) {
  cur = (n + imgs.length) % imgs.length;
  imgs.forEach((im, i) => { im.classList.toggle('on', i === cur); im.setAttribute('aria-hidden', i === cur ? 'false' : 'true'); });
  [...dots.children].forEach((d, i) => d.classList.toggle('on', i === cur));
}
function tick() { if (!paused && !hover && !document.hidden) show(cur + 1); }
function start() { clearInterval(timer); timer = setInterval(tick, 3000); }
const reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
if (reduce) { paused = true; btn.textContent = 'Play'; btn.setAttribute('aria-label', 'Play the picture slideshow'); }
btn.addEventListener('click', () => {
  paused = !paused; btn.textContent = paused ? 'Play' : 'Pause';
  btn.setAttribute('aria-label', paused ? 'Play the picture slideshow' : 'Pause the picture slideshow');
});
box.addEventListener('mouseenter', () => { hover = true; }); box.addEventListener('mouseleave', () => { hover = false; });
box.addEventListener('touchstart', () => { hover = true; clearTimeout(box._t); box._t = setTimeout(() => { hover = false; }, 8000); }, { passive: true });
start();
})();
