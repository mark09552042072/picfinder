(() => {
'use strict';
const $ = s => document.querySelector(s);
const big = n => n >= 1e9 ? (n / 1e9).toFixed(1).replace(/\.0$/, '') + ' billion' : n >= 1e6 ? Math.floor(n / 1e5) / 10 + ' million' : n.toLocaleString();
const mil = n => n >= 1e6 ? (Math.floor(n / 1e5) / 10) + ' million' : n.toLocaleString();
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
    $('#go-guest').textContent = 'Open PicFinder'; $('#go-guest').classList.add('primary');
    const w = $('#who'); w.hidden = false; w.textContent = 'Signed in as ' + m.user.email;
  }
}).catch(() => {});
})();
