'use strict';
/**
 * What the pool page says. "The controller didn't say" is never shown as off,
 * and an old value never as a current one.
 */
const Words = (() => {
  const degrees = (f, units) => `${Math.round(units === 'C' ? ((f - 32) * 5) / 9 : f)}°`;
  const time = (at) => {
    const date = new Date(at);
    const isToday = date.toDateString() === new Date().toDateString();
    const ahead = at - Date.now();
    // Yesterday's 5:00 must not look like today's. Tonight's 1:31 is clear.
    const day = isToday || (ahead > 0 && ahead < 12 * 3_600_000) ? {} : { weekday: 'short', month: 'short', day: 'numeric' };
    return date.toLocaleString([], { ...day, hour: 'numeric', minute: '2-digit' });
  };
  const thousands = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+$)/g, ',');
  const ORDER = ['heater', 'light', 'fire', 'relay', 'pump', 'chlorinator'];
  const DOING = { priming: 'Priming', paused: 'Paused', stopping: 'Stopping', 'kept on': 'Kept on' };

  const itemsOf = (state, water) => state.items
    .filter((item) => item.water === water?.id)
    .sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));

  /** The state in a word, and what else is known in small print. */
  function item(item, state) {
    const more = [];
    let word = item.on === undefined ? 'Not known' : item.on ? 'On' : 'Off';
    let isOn = item.on === true;
    if (item.doing) {
      word = DOING[item.doing];
      isOn = item.doing !== 'paused';
      if (item.doing === 'paused' || item.doing === 'kept on') more.push('by the controller');
    } else if (item.heating) {
      word = 'Heating';
      isOn = true;
      if (item.on === false) more.push('switched off, but still heating');
    }
    if (item.on && item.speed) more.push(`${item.speed}%`);
    if (item.on && item.show) more.push(item.show);
    if (item.on && item.targetF) more.push(`set to ${degrees(item.targetF, state.units)}`);
    // The average holds while the cell is off. What it measures now doesn't.
    if (item.saltPpm) more.push(`salt ${thousands(item.saltPpm)} ppm`);
    else if (item.saltNowPpm) more.push(`salt now ${thousands(item.saltNowPpm)} ppm`);
    if (item.on && item.offAt && state.status === 'live') {
      more.push(item.offAt > state.now ? `off at ${time(item.offAt)}` : 'turning off');
    }
    const small = more.join(', ');
    return {
      word: state.status === 'old' ? `Was ${word.toLowerCase()}` : word,
      small: small && small[0].toUpperCase() + small.slice(1),
      isOn,
    };
  }

  /** With slow checks, a reading can be live and still be some minutes old. */
  function water(water, state) {
    const text = sentence(water, state);
    const isLate = state.status === 'live' && water && !water.tempFrom && state.now - state.seenAt > 150_000;
    return isLate ? `${text}\nAs of ${time(state.seenAt)}`.trim() : text;
  }

  /** One sentence under the number. */
  function sentence(water, state) {
    if (state.status === 'starting') return state.offline ? 'The controller is offline' : 'Waiting for your pool';
    if (!water) return '';
    if (water.tempF === undefined) return 'The water isn’t being measured';
    if (state.status === 'old') return `From ${time(water.tempFrom ?? state.seenAt)}`;
    if (water.tempFrom) return `At ${time(water.tempFrom)}, when water last flowed`;
    const heaters = itemsOf(state, water).filter((i) => i.kind === 'heater');
    const heater = heaters.find((h) => h.heating) ?? heaters.find((h) => h.on) ??
      heaters.find((h) => h.on === undefined) ?? heaters[0];
    if (!heater) return '';
    const target = heater.targetF && degrees(heater.targetF, state.units);
    if (heater.heating && heater.on === false) return 'Switched off, but still heating';
    if (heater.heating) {
      if (!target) return 'Heating';
      // On a line of its own, so the time never breaks in two.
      const ready = water.readyAt > state.now ? `\nReady about ${time(water.readyAt)}` : '';
      return `Heating to ${target}${ready}`;
    }
    if (heater.on === undefined) return 'The heater’s state isn’t known';
    if (!heater.on) return 'Heat is off';
    if (!target) return 'Heat is on';
    if (water.tempF >= heater.targetF) return water.isSpa ? 'Ready' : `Warm enough, set to ${target}`;
    return heater.heating === false ? `Set to ${target}, not heating now` : `Heat is on, set to ${target}`;
  }

  /** A row for what a sensing unit measures in this water, or null without one. */
  function chemistry(water, state) {
    const parts = [
      water?.ph === undefined ? '' : `pH ${water.ph.toFixed(1)}`,
      water?.orpMv === undefined ? '' : `ORP ${water.orpMv} mV`,
    ].filter(Boolean);
    if (!parts.length) return null;
    const [word, small = ''] = parts;
    return { name: 'Water chemistry', word: state.status === 'old' ? `Was ${word}` : word, small, isOn: false };
  }

  /** What the owner has to know first, or null. */
  function note(state, isReachable) {
    const from = state.seenAt ? `These are the last values, from ${time(state.seenAt)}. Things may have changed since.` : '';
    if (!isReachable) {
      return ['Can’t reach Homebridge', `${from} Check that you are on your home network and that Homebridge is running.`.trim()];
    }
    if (state.offline) {
      return ['Your pool controller is offline', `Hayward can’t reach it. Check its power and network. ${from}`.trim()];
    }
    if (state.status === 'old') return ['No recent answer from your pool', `${from} The page keeps trying.`];
    if (state.status === 'starting') return null;
    if (state.service) return ['Someone may be working on it', 'The controller is in service mode.'];
    if (state.atHome) return ['Hayward can’t be reached', 'These values come from your controller at home.'];
    return null;
  }

  return { degrees, time, itemsOf, item, water, note, chemistry };
})();
