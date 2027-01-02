'use strict';
/* global Words, Water */
// It asks the plugin, never Hayward, and has no way to change anything.
const $ = (id) => document.getElementById(id);
const EVERY_MS = 5000;
const GIVE_UP_MS = 8000;
const OLD_MS = 15_000;
let timer;
let asking = null;
let answeredAt = 0;
let shownAt = Date.now();
let last = null;
let isReachable = true;
let chosen = null;

const make = (tag, ...inside) => {
  const el = document.createElement(tag);
  el.append(...inside);
  return el;
};
/** Replaces what is there only if it changed, so nothing flickers or is read aloud again. */
function fill(el, key, build) {
  const now = JSON.stringify(key);
  if (el.dataset.key === now) return;
  el.dataset.key = now;
  el.replaceChildren(...build());
}

function show(state, reachable = true) {
  last = state;
  isReachable = reachable;
  $('pair').hidden = true;
  $('words').hidden = $('list').hidden = false;
  document.body.classList.add('seen');
  const { waters, units } = state;
  // The one being heated is most likely what they came for.
  const isHeated = (w) => state.items.some((i) => i.kind === 'heater' && i.water === w.id && (i.heating || i.on));
  const water = waters.find((w) => w.id === chosen) ?? waters.find((w) => w.isSpa && isHeated(w)) ?? waters[0];
  chosen = water?.id ?? null;
  const isCurrent = state.status === 'live';

  $('name').textContent = state.pool || 'Your pool';
  const tabs = waters.map((w) => [w.id, w.name + (w === water || w.tempF === undefined ? '' : ` ${Words.degrees(w.tempF, units)}`), w === water]);
  const focused = document.activeElement?.dataset.water;
  fill($('which'), tabs, () => tabs.map(([id, text, isChosen]) => {
    const tab = make('button', text);
    tab.dataset.water = id;
    tab.setAttribute('aria-pressed', isChosen);
    return tab;
  }));
  if (focused) $('which').querySelector(`[data-water="${focused}"]`)?.focus();
  $('air').textContent = state.airF === undefined ? '' : `Air ${Words.degrees(state.airF, units)}`;

  const number = water?.tempF === undefined ? '' : Words.degrees(water.tempF, units).slice(0, -1);
  fill($('number'), number, () => number ? [number, make('i', '°')] : ['--']);
  $('number').classList.toggle('long', number.length > 2);
  $('number').classList.toggle('then', !isCurrent || !!water?.tempFrom || !number);
  const sentence = Words.water(water, state);
  if ($('say').textContent !== sentence) $('say').textContent = sentence;

  const note = Words.note(state, reachable);
  fill($('note'), note, () => note ? [make('h2', note[0]), make('p', note[1])] : []);
  const items = Words.itemsOf(state, water);
  const rows = items.map((item) => ({ name: item.name, ...Words.item(item, state) }));
  const chemistry = Words.chemistry(water, state);
  if (chemistry) rows.push(chemistry);
  fill($('items'), rows, () => rows.map(({ name, word, small, isOn }) => {
    const row = make('li', make('span', name, ...(small ? [make('small', small)] : [])), make('b', word));
    row.classList.toggle('on', isOn && isCurrent);
    return row;
  }));

  const isOn = (test) => isCurrent && items.some((i) => i.on && test(i));
  const light = items.find((i) => i.kind === 'light' && i.on);
  Water.show({
    old: state.status === 'old',
    heat: isCurrent && items.some((i) => i.heating),
    light: isOn((i) => i.kind === 'light'),
    color: light?.color,
    isMoving: !!light?.show && !light.color,
    jets: isOn((i) => /jet|bubble|blower/i.test(i.name) && (i.kind === 'pump' || i.kind === 'relay')),
    fire: isCurrent && state.items.some((i) => i.kind === 'fire' && i.on),
  });
}

function askPasscode() {
  last = chosen = null;
  document.body.classList.remove('seen');
  $('words').hidden = $('list').hidden = true;
  $('pair').hidden = false;
  Water.show({});
}

/** Homebridge can go silent without closing the connection. */
async function ask(url, options = {}, stop = new AbortController()) {
  const giveUp = setTimeout(() => stop.abort(), GIVE_UP_MS);
  try {
    const reply = await fetch(url, { ...options, signal: stop.signal });
    return { status: reply.status, ok: reply.ok, body: await reply.json().catch((err) => {
      if (stop.signal.aborted) throw err;
      return {};
    }) };
  } finally {
    clearTimeout(giveUp);
  }
}

function showOld() {
  const known = last ?? { status: 'starting', waters: [], items: [], units: 'F' };
  show({ ...known, status: known.status === 'starting' ? 'starting' : 'old' }, false);
}

async function refresh() {
  clearTimeout(timer);
  // Only the newest question counts, so a late answer can't replace a newer one.
  asking?.abort();
  const mine = (asking = new AbortController());
  try {
    const reply = await ask('state', {}, mine);
    if (asking !== mine) return;
    if (reply.status === 401) return askPasscode();
    if (!reply.ok || !reply.body.status) throw new Error(String(reply.status));
    answeredAt = Date.now();
    show(reply.body);
  } catch {
    if (asking !== mine) return;
    showOld();
  }
  timer = setTimeout(refresh, EVERY_MS);
}
/** Whatever else goes wrong, what is shown as live is at most this old. */
setInterval(() => {
  const now = Date.now();
  // A phone that just woke up gets a moment to ask first.
  if (last?.status === 'live' && now - answeredAt > OLD_MS && now - shownAt > 2000) showOld();
}, 1000);

$('which').addEventListener('click', (event) => {
  const tab = event.target.closest('button');
  if (!tab || !last) return;
  chosen = Number(tab.dataset.water);
  show(last, isReachable);
});
$('pair').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('pair-message').textContent = '';
  try {
    const reply = await ask('pair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: $('passcode').value }),
    });
    if (reply.ok) {
      $('passcode').value = '';
      return refresh();
    }
    const { seconds } = reply.body;
    $('pair-message').textContent = seconds
      ? `Too many tries. Wait ${seconds < 90 ? `${seconds} seconds` : `${Math.ceil(seconds / 60)} minutes`}.`
      : "That passcode isn't right.";
  } catch {
    $('pair-message').textContent = "Can't reach Homebridge.";
  }
});
$('leave').addEventListener('click', async () => {
  // If that fails, the page shows that Homebridge can't be reached.
  await ask('leave', { method: 'POST' }).catch(() => undefined);
  refresh();
});
// A phone stops timers while it sleeps, so look at once when it wakes up.
document.addEventListener('visibilitychange', () => {
  shownAt = Date.now();
  if (!document.hidden && $('pair').hidden) refresh();
});
refresh();
