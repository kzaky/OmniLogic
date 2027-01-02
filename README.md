<p align="center"><img src="https://raw.githubusercontent.com/homebridge-plugins/homebridge-omnilogic-pool/v1.3.0/assets/logo.svg" width="120" alt="A swimming pool shaped like a switch, with the sun as its knob"></p>

# Hayward OmniLogic Pool for Homebridge

**Your pool in Apple Home, with just your OmniLogic email and password.**

Turn on the spa light from your phone, ask Siri to warm the pool, or start the
waterfall when guests arrive. If the OmniLogic app works for you, you have what
you need. You don't have to look up your controller's address. It works
through Hayward's cloud, so it needs the internet.

[![Certified by Homebridge](https://img.shields.io/endpoint?style=flat-square&url=https%3A%2F%2Fraw.githubusercontent.com%2Fhomebridge%2Fplugins%2Flatest%2Fassets%2Fbadges%2F%40homebridge-plugins%2Fhomebridge-omnilogic-pool.json)](https://github.com/homebridge/plugins/wiki/Certified-by-Homebridge)
[![npm](https://img.shields.io/npm/v/@homebridge-plugins/homebridge-omnilogic-pool?style=flat-square&logo=npm)](https://www.npmjs.com/package/@homebridge-plugins/homebridge-omnilogic-pool)
[![ci](https://img.shields.io/github/actions/workflow/status/homebridge-plugins/homebridge-omnilogic-pool/ci.yml?branch=main&style=flat-square&label=ci)](https://github.com/homebridge-plugins/homebridge-omnilogic-pool/actions/workflows/ci.yml)
[![licence](https://img.shields.io/npm/l/@homebridge-plugins/homebridge-omnilogic-pool?style=flat-square)](https://github.com/homebridge-plugins/homebridge-omnilogic-pool/blob/main/LICENSE)
[![sponsor](https://img.shields.io/github/sponsors/kzaky?style=flat-square&logo=githubsponsors&label=sponsor)](https://github.com/sponsors/kzaky)

[Siri](https://github.com/homebridge-plugins/homebridge-omnilogic-pool/blob/main/docs/siri.md) ·
[Light colors](https://github.com/homebridge-plugins/homebridge-omnilogic-pool/blob/main/docs/light-colors.md) ·
[Automations and alerts](https://github.com/homebridge-plugins/homebridge-omnilogic-pool/blob/main/docs/automations.md) ·
[Pool page](https://github.com/homebridge-plugins/homebridge-omnilogic-pool/blob/main/docs/pool-page.md) ·
[Troubleshooting](https://github.com/homebridge-plugins/homebridge-omnilogic-pool/blob/main/docs/troubleshooting.md) ·
[Which plugin suits you?](https://github.com/homebridge-plugins/homebridge-omnilogic-pool/blob/main/docs/which-plugin.md) ·
[What's new](https://github.com/homebridge-plugins/homebridge-omnilogic-pool/blob/main/CHANGELOG.md)

## Set it up

You need [Homebridge](https://homebridge.io) 1.8 or newer, or 2, on Node.js
20, 22, 24 or 26, and an OmniLogic login that shows your pool in Hayward's app.

1. In Homebridge, open **Plugins** and search for **Hayward OmniLogic Pool**.
2. Install it.
3. Enter your OmniLogic email and password. Press **Find my pool** to check them
   and see your equipment, then save. If Homebridge offers a **child bridge**,
   accept it: a problem with one plugin then can't slow down the others.
4. Restart Homebridge when it asks.
5. If you chose a child bridge, add it in Apple Home: in Homebridge, open the
   plugin's menu, show the child bridge's QR code, and scan it with the Home
   app.

Your equipment is found and added for you.

<p align="center"><img src="https://raw.githubusercontent.com/homebridge-plugins/homebridge-omnilogic-pool/main/assets/find-my-pool.jpg" width="520" alt="The settings page after pressing Find my pool: Found your pool, and four items that will appear in Apple Home: pool heater, filter pump, chlorinator and pool water temperature"></p>

<p align="center"><em>The settings page on a real pool, closed for winter.</em></p>

[Nothing appeared?](https://github.com/homebridge-plugins/homebridge-omnilogic-pool/blob/main/docs/troubleshooting.md)

## What you get

| Your equipment | In Apple Home | What you can do |
| --- | --- | --- |
| Heater | Thermostat | Turn on and off, set the temperature |
| Pump | Switch | Turn on at its usual speed, and off |
| Variable-speed pump, if you choose | Fan with a slider | Also set the speed |
| Pool light (ColorLogic, and Pentair or Zodiac if your controller runs it) | Light | On and off, color, brightness on lights that support it, and a switch for each show you pick |
| Waterfall or other relay | Switch | On and off |
| Chlorinator | Switch | On and off (not confirmed on a real chlorinator) |
| Theme, if you choose | Switch | Starts it. Turning it off should turn off everything in it. It can start pumps and heaters. [Needs your controller's address, and not yet tried on a real controller](https://github.com/homebridge-plugins/homebridge-omnilogic-pool/blob/main/docs/home-network.md#themes) |
| Water temperature | Temperature sensor | See it for the pool and the spa |
| Air temperature, if you choose | Temperature sensor | See it, if your controller has a sensor |
| Spa Ready, if you choose | Contact sensor | [Get a notification when the spa is hot](https://github.com/homebridge-plugins/homebridge-omnilogic-pool/blob/main/docs/automations.md#get-a-notification-when-the-spa-is-hot) |
| Pool Needs Attention, if you choose | Contact sensor | Get a notification when Hayward lists an alarm, or service mode is left on |
| Pump Stopped, Heater Left On and Pool Offline, if you choose | Contact sensors | [Get a notification](https://github.com/homebridge-plugins/homebridge-omnilogic-pool/blob/main/docs/automations.md#tell-me-when-something-is-wrong) when the filter pump hasn't run, a heater stays switched on, or the plugin can't get your pool's status |

**Turn things off by themselves:** set a time for any light, pump, heater or
waterfall under **Turn Off After a Set Time**. It counts from when you turn it on
in Apple Home.

**About light colors:** these lights have a fixed set of colors, so the plugin
picks the closest one your light has, and the color wheel moves to it. "Hey Siri,
set the pool light to blue" gives you Deep Blue Sea on a ColorLogic light. The wheel never starts a
moving show such as Mardi Gras; pick those under **Light Colors and Shows** to
get a switch for each.
[More about light colors](https://github.com/homebridge-plugins/homebridge-omnilogic-pool/blob/main/docs/light-colors.md)

## See your pool on one page

<p align="center"><img src="https://raw.githubusercontent.com/homebridge-plugins/homebridge-omnilogic-pool/v1.3.0/assets/pool-page.jpg" width="560" alt="The pool page in light and dark: the spa at 97 degrees, heating to 102, ready about 7:45 PM, above a list of the heater, light, fire bowls, jets and pump"></p>

Turn on **Pool Page** and open it on any phone or computer at home. It
shows the water temperature, what is on, and about when the spa will be ready.
It only shows for now: it can't change anything. The picture uses made-up
values.
[More about the pool page](https://github.com/homebridge-plugins/homebridge-omnilogic-pool/blob/main/docs/pool-page.md)

## Know before you rely on it

- **It uses Hayward's cloud, so it needs the internet.** If you add your
  controller's address, it can
  [use your home network in an outage](https://github.com/homebridge-plugins/homebridge-omnilogic-pool/blob/main/docs/home-network.md).
  This is optional, and not confirmed on a real controller yet.
- **When Hayward stops answering, tiles show No Response** after about two
  minutes, the next time Apple Home asks. Some screens can keep showing an
  older value, or a default such as "off".
- **"Heat" means the heater is switched on,** not that it is burning right now.
- **While the pump is off, the last real water temperature is shown.** The
  controller can only measure water that flows past its sensor.

## Heat, pumps and fire

- **Heaters** stay within the limits set on your controller, and never go above
  104°F. You can set a lower maximum for the pool and the spa.
- **Pumps** stay within the speed limits set on your controller. A
  slider can't go below the slowest speed your heater needs while the heater is
  on. Turning a heater on doesn't speed up a pump that is already slow.
- **Fire features can't be turned on** from Apple Home or Siri, because nobody
  may be watching. They are left out unless you turn on *Fire Features, Off
  Only*. A theme that includes one can't be turned on here either. Schedules, and
  themes you start elsewhere, can still light them.
- **During service mode** the plugin turns nothing on. This is a courtesy, not a
  safety lock: cut the power before working on equipment.
- **Apple Home is not an emergency stop.** Use the controls at the equipment.

## Settings

Only the email and password are needed. To choose what appears, open the plugin's
settings, press **Find my pool**, then **Change what appears**. Everything below is
under **All settings**, or in `config.json` under the platform `OmniLogicPool`.

| Option | Default | What it does |
| --- | --- | --- |
| `username` | none | Your OmniLogic email |
| `password` | none | Your OmniLogic password |
| `exposeHeaters` | `true` | Show heaters |
| `maxPoolTemperature` | controller's limit | Highest temperature Apple Home can set for the pool |
| `maxSpaTemperature` | controller's limit | The same for the spa |
| `temperatureUnits` | `F` | `F` or `C`, for the two settings above and the heater tile |
| `exposePumps` | `true` | Show pumps |
| `pumpSliderEquipmentIds` | `[]` | Variable-speed pumps to show with a speed slider |
| `exposeRelays` | `true` | Show waterfalls and other relays |
| `exposeChlorinator` | `true` | Show the chlorinator. New setups made on the settings page start with it off |
| `waterTemperatureSensors` | `all` | `all`, `pool` or `none` |
| `spilloverIds` | `[]` | Pools or spas that get a spillover switch. Experimental; set it with **Change what appears**. For a timer, use the pool's or spa's ID, not the pump's |
| `showAirTemperature` | `false` | Show the air temperature |
| `showSpaReady` | `false` | Add the Spa Ready sensor |
| `showPoolAlert` | `false` | Add the Pool Needs Attention sensor |
| `pumpAlertHours` | none | Add a Pump Stopped sensor that opens when the filter pump hasn't run for this many hours, 1 to 168 |
| `heaterAlertHours` | none | Add a Heater Left On sensor that opens after this many hours, 1 to 168 |
| `showOfflineAlert` | `false` | Add the Pool Offline sensor |
| `offlineCheck` | `false` | Early. Show No Response while Hayward marks your controller as offline. See [Troubleshooting](docs/troubleshooting.md#controller-offline-check) |
| `allowChanges` | `true` | Turn off to make the plugin view-only: it shows the pool and sends no commands. See [Troubleshooting](docs/troubleshooting.md#view-only-and-a-closed-pool) |
| `poolClosed` | `false` | For a winterized pool: the plugin only turns things off. See [Troubleshooting](docs/troubleshooting.md#view-only-and-a-closed-pool) |
| `offTimers` | `[]` | Turn equipment off after a while, such as `[{"equipmentId": 5, "minutes": 60}]` |
| `showFireFeatures` | `false` | Show fire pits and similar, off only |
| `notFireEquipmentIds` | `[]` | Equipment that only sounds like a fire feature |
| `hideEquipmentIds` | `[]` | Equipment to hide. The ID of a pool or spa hides its water temperature |
| `exposeLights` | `true` | Show lights |
| `lightShows` | `[]` | Colors and shows to add, such as `["Deep Blue Sea", "Mardi Gras"]` |
| `controllerAddress` | none | Optional. Your controller's address at home, for when Hayward can't be reached, and for themes |
| `themes` | `[]` | Themes to show as switches, such as `[{"id": 40, "name": "Party"}]`. They need the controller address. Not yet tried on a real controller |
| `showPoolPage` | `false` | A page on your home network that shows your pool. It can't change anything yet |
| `poolPagePasscode` | none | Needed for the pool page. At least 8 characters, and not your OmniLogic password |
| `poolPagePort` | `8588` | Where the pool page opens. Never forward it on your router or put it behind a tunnel, because the plugin can't always tell |
| `statusFeed` | `false` | Give other programs on the Homebridge computer the pool's state as JSON. Read-only. See [Status feed](docs/status-feed.md) |
| `statusFeedPort` | `8587` | The port for the status feed |
| `pollIntervalSeconds` | `30` | Seconds between checks, from 15 to 600 |
| `debug` | `false` | Log an outline of each message to and from Hayward |
| `printSupportReport` | `false` | Print a report for a bug report in the log, once |
| `disableLogs` | `false` | Hide log lines, except sign-in and settings problems. Only in `config.json` |

Equipment IDs and the shows your light has are in the Homebridge log each time
the plugin starts.

## Privacy

- Homebridge stores your password in plain text in `config.json`, as it does for
  every plugin. Keep that file private.
- The plugin talks to Hayward over HTTPS. If you add your controller's address, it
  also talks to the controller on your home network, which isn't encrypted. It
  collects nothing.
- **Find my pool** signs in separately and only reads. It never changes your pool
  or the plugin's saved session.
- Its log hides your login, address, controller address and site, and any value from Hayward it
  doesn't recognize. It does list your equipment by name and Equipment ID. Read
  a log before you post it.

## Support this plugin

I maintain this on evenings and weekends. If it's useful to you,
[sponsoring it](https://github.com/sponsors/kzaky) pays for equipment I don't
own, so I can reproduce bugs on pools like yours instead of guessing. One-time
amounts are welcome. Prefer a one-time tip without GitHub?
[Ko-fi works too](https://ko-fi.com/kzaky).

## Help and contributing

- [Report a problem or suggest something](https://github.com/homebridge-plugins/homebridge-omnilogic-pool/issues/new/choose)
- [Test it on your pool](https://github.com/homebridge-plugins/homebridge-omnilogic-pool/blob/main/docs/testing.md)
- [Contribute code](https://github.com/homebridge-plugins/homebridge-omnilogic-pool/blob/main/CONTRIBUTING.md)

Unofficial. Not made, endorsed or supported by Hayward Industries, Inc.
"Hayward" and "OmniLogic" are trademarks of their respective owners. Use it at
your own risk. [Apache-2.0](https://github.com/homebridge-plugins/homebridge-omnilogic-pool/blob/main/LICENSE)
([notice](https://github.com/homebridge-plugins/homebridge-omnilogic-pool/blob/main/NOTICE)),
including the logo
