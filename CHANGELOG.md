# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Status feed: `lastChange` says how the last command ended: pending, accepted,
  confirmed, failed or not kept. See [Status feed](docs/status-feed.md).

## [1.6.0] - 2027-01-02

### Added

- **View-only mode.** Turn off Allow Changes and the plugin shows your pool and
  sends no commands at all.
- **Pool Closed for the Season.** While it is on, the plugin only turns things
  off, so a stray tap or automation can't start a pump on a winterized pool.
- Both are checked where commands leave the plugin, over Hayward's cloud and
  your home network. A refused tile goes back to what the pool really does, and
  the log says why. The status feed carries `allowChanges` and `closed`. Nothing
  changes unless you use them. Tested with a simulated controller. See
  [Troubleshooting](docs/troubleshooting.md#view-only-and-a-closed-pool).

## [1.5.1] - 2027-01-02

### Added

- **The pool page and the status feed say when the controller is offline.** With
  the Controller Offline Check on, the page shows "Your pool controller is
  offline" in place of waiting without a reason, and the feed carries
  `offline: true`. Seen on one real controller that is off for the winter.

## [1.5.0] - 2027-01-02

Nothing changes after you update unless you turn a new setting on. The pool page gains the salt level by itself.

### Added

- **Status feed, off by default.** For a dashboard or script on the same
  computer as Homebridge: what the pool page shows, as JSON, at
  `http://127.0.0.1:8587/state`. It only shows, needs no passcode, can't be
  opened from another device, and asks Hayward for nothing. See
  [Status feed](docs/status-feed.md). Tested with a simulated controller.
- **The pool page shows the salt level,** beside the chlorinator, as the
  controller averages it. On one real controller it read 3,200 ppm. (#90)
- **The pool page shows pH and ORP** on pools with a unit that measures them.
  Tested with a simulated controller only. No owner with such a unit has
  confirmed the readings yet. (#90)
- Nothing is added to Apple Home, which has no tile for these.
- **Controller Offline Check, early and off by default.** Hayward keeps
  repeating the last values of a controller it can't reach, so Apple Home showed
  old values as current. With the new setting on, the plugin shows No Response
  while Hayward marks the controller as offline and its values stop changing,
  says once in the log what to check, and recovers by itself. Timers and alerts
  stop trusting those values, *Pool Offline* opens, and with your controller's
  address the plugin uses your home network meanwhile. The mark was seen on one
  real controller, while it was offline. Nothing changes with the setting off. (#67)

## [1.4.2] - 2027-01-01

The plugin works the same as in 1.4.1, so there is nothing to change after you update.

### Changed

- The package now carries the full text of the Apache-2.0 licence. Before, the `LICENSE` file held a short notice and a link to it.
- New `NOTICE` file with the copyright, where the plugin came from, the three open-source projects the local protocol code was written from, and the licence of the bundled Inter typeface. Anyone who redistributes the plugin has to keep it.
- Source files carry a licence line.

## [1.4.1] - 2027-01-01

The plugin works the same as in 1.4.0, so there is nothing to change after you update.

### Changed

- The plugin is now called `@homebridge-plugins/homebridge-omnilogic-pool`, and is co-maintained with Homebridge.
  I still maintain it. This is the first release from its new repository,
  [homebridge-plugins/homebridge-omnilogic-pool](https://github.com/homebridge-plugins/homebridge-omnilogic-pool).
- If you are on `homebridge-omnilogic-pool` 1.4.0, the Homebridge UI offers the switch to the new name.
  On an older version, update to 1.4.0 first.

## [1.4.0] - 2027-01-01

### New

- **The log and the support report say what your chlorinator seems to report**,
  such as low salt or a cell that needs cleaning. The log says each problem once.
  No owner has confirmed the codes yet, so it opens no alert: check Hayward's app,
  and [tell us if they match](https://github.com/kzaky/OmniLogic/blob/main/docs/testing.md).

### Documentation

- The pool page and the settings page were tried on a real Hayward account with
  the pool closed. [What was checked](https://github.com/kzaky/OmniLogic/blob/main/docs/pool-page.md#what-has-been-tried-on-a-real-pool)
- The known problem with an offline controller (#67) is confirmed on a real
  controller, with what Hayward sends meanwhile.
  [What we saw](https://github.com/kzaky/OmniLogic/blob/main/docs/testing.md#what-we-have-seen-on-a-real-controller)
- Troubleshooting says what to check when values can't be right.
- The support links in the Homebridge UI, on npm and on GitHub now include Ko-fi
  for one-time tips, next to GitHub Sponsors.

### Security

- Updated the tools used to build and test the plugin, clearing all 5 `npm audit`
  reports (4 moderate, 1 low). All were in development tools. What gets installed
  with the plugin had none before or after.

## [1.3.0] - 2026-12-31

See your pool on one page, and hear about it when something looks wrong.
Everything new is off until you choose it, and none of it can turn anything on
or off. Your tiles, rooms, scenes and settings stay as they are.

### New

- **A pool page on your home network, to look at only.** Turn it on and set a
  passcode, then open it on any phone or computer at home. While the heater
  burns it says about when the water will be ready.
  [More](https://github.com/kzaky/OmniLogic/blob/main/docs/pool-page.md)
- **Three alerts that Apple Home can send you.** *Pump Stopped* when the filter
  pump hasn't run for the hours you choose, *Heater Left On* when a heater stays
  switched on for that long, and *Pool Offline* when the plugin has had no pool
  status for 15 minutes.
  [More](https://github.com/kzaky/OmniLogic/blob/main/docs/automations.md#tell-me-when-something-is-wrong)

Both were tested on a simulated controller, not yet on a real pool.
[Tell us how it goes](https://github.com/kzaky/OmniLogic/blob/main/docs/testing.md)

### Changed

- A simpler start to the README.

**Known problem:** when the pool controller itself is offline, Hayward repeats
its last values. The plugin and the pool page show them as current, and the
alerts can't tell. If something looks wrong, check that Hayward's app shows your
controller as online. (#67)

## [1.3.0-beta.1] - 2026-12-31

**A test version.** The new parts were tested on a simulated controller, not on
real pool equipment. All of them are off until you choose them, and none of them
can turn anything on or off.

**Known problem:** when the pool controller itself is offline, Hayward repeats
its last values and the plugin shows them as current. The new alerts can't tell
either. If something looks wrong, check that Hayward's app shows your controller
as online. (#67)

### Added

- **A pool page on your home network, to look at only.** Turn it on and set a
  passcode, then open it on any phone or computer at home.
  While the heater burns it says about when the water will be ready, judged by
  how fast it warms.
  Not yet tried on a real pool.
  [More](https://github.com/kzaky/OmniLogic/blob/main/docs/pool-page.md)
- **Three alerts, each off until you choose it.** *Pump Stopped* opens when the
  filter pump hasn't run for the hours you choose, *Heater Left On* when a
  heater stays switched on for that long, and *Pool Offline* when the plugin has
  had no pool status for 15 minutes. They only tell you, and never turn anything
  on or off. Not yet tried on a real pool.
  [More](https://github.com/kzaky/OmniLogic/blob/main/docs/automations.md#tell-me-when-something-is-wrong)

## [1.2.0] - 2026-12-31

Color, timers, alerts and a proper settings page, and honest tiles when Hayward
is down. Your tiles, rooms, scenes and settings stay as they are.

**What hasn't been tried on a real pool:** the new controls, alerts, limits and
the home network connection were tested on a simulated controller. Most are off
until you choose them. Light colors and brightness appear by themselves, so
watch the light the first time.
[How to help](https://github.com/kzaky/OmniLogic/blob/main/docs/testing.md)

### What changes when you update

- **Fire features can no longer be turned on** from Apple Home, Siri or an
  automation, because nobody may be watching. A tile you already have stays and can
  turn the feature off. Automations that turn one on stop working. (#31)
- **Pumps start at their usual speed.** Before, turning one on set it to 100%.
- **Tiles show No Response when the data is old,** after about two minutes,
  instead of the last value. (#40)
- **A change counts only when Hayward confirms it.** An unclear answer is now an
  error, so a heater can't look off while it still runs.
- **Heaters and pumps stay within your controller's limits,** and you can set a lower
  maximum temperature. If a heater is set above it, turning it on lowers
  it first. (#32)
- **Nothing is turned on during service mode.** "Off" always goes through. This
  is a courtesy, not a safety lock. (#43)
- **"Heating" shows only while the heater runs,** if your controller reports
  that. (#52)

### New

- **Light colors, brightness and shows.** Use the color wheel or ask Siri. Your
  light has a fixed set of colors, so you get the closest one. Pick your
  favorite shows in the settings, and each becomes a switch.
  [More](https://github.com/kzaky/OmniLogic/blob/main/docs/light-colors.md) (#19)
- **A settings page that finds your pool.** See your equipment before you save,
  tick what appears in Apple Home, and copy a support report without private
  details. (#46, #47, #48, #50)

Off until you choose them:

- **Turn things off by themselves** after a time you set. The timer survives a
  restart. (#61)
- **Spa Ready** and **Pool Needs Attention,** two sensors that let Apple Home
  notify you. (#55, #60)
- **A speed slider** for variable-speed pumps. Apple Home shows them as fans, so
  "turn off the fans" also stops the pump. (#54)
- **Air temperature,** if your controller has a sensor. (#56)
- **Control when the internet is down,** and your controller's **themes** as
  switches, if you add its address. A theme can start pumps and heaters.
  [How it works](https://github.com/kzaky/OmniLogic/blob/main/docs/home-network.md) (#64, #65)
- **A spillover switch,** as an experiment. (#59)

### Fixed

- **A tile is never removed because Hayward left it out of a reply,** so rooms
  and automations survive a bad day at Hayward. (#38)
- **"Off" goes first,** and a tap that can't get through fails visibly. (#39, #42)
- **A rejected password is tried rarely,** so Hayward is less likely to lock
  your account. (#41)
- Debug logs hide addresses, names and IDs. If you posted a log from an older
  version, check it. (#30)
- Updated the XML parser, clearing the last security advisory in what gets
  installed. (#22)

**Known problem:** when the pool controller itself is offline, Hayward repeats
its last values and the plugin shows them as current. If something looks wrong,
check that Hayward's app shows your controller as online. (#67)

The betas below list every change.

## [1.2.0-beta.8] - 2026-12-30

**A test version.** Most of it was tested on a simulated controller, not on real
pool equipment. It also has everything in 1.1.1.

**Known problem:** when the pool controller itself is offline, Hayward repeats
its last values and the plugin shows them as current. If something looks wrong,
check that Hayward's app shows your controller as online. (#67)

### Fixed

- A theme that would run the pump too slowly for a heater is now also refused
  while that heater is only just being turned on.
- While Hayward asks for a break, the log says each reason once and no longer
  repeats them in turns.

## [1.2.0-beta.7] - 2026-12-30

**A test version.** Most of it was tested on a simulated controller, not on real
pool equipment.

**Known problem:** when the pool controller itself is offline, Hayward repeats
its last values and the plugin shows them as current. If something looks wrong,
check that Hayward's app shows your controller as online. (#67)

**Before you use a theme:** nobody has tried this on a real controller yet. Start
with a theme that has one light in it and nothing else, and check that "off"
really turns it off.

### Added

- **Themes as switches.** They are off until you tick them, and need your
  controller's address. A theme can start pumps and heaters. One with a fire
  feature, or with something the plugin can't recognize, can only be turned off.
  Not yet tried on a real controller.
  [How it works](https://github.com/kzaky/OmniLogic/blob/main/docs/home-network.md#themes) (#65)
- The settings page shows the plugin's logo. (#51)

## [1.2.0-beta.6] - 2026-12-30

**A test version.** Most of it was tested on a simulated controller, not on real
pool equipment.

**Known problem:** when the pool controller itself is offline, Hayward repeats
its last values and the plugin shows them as current. If something looks wrong,
check that Hayward's app shows your controller as online. (#67)

### Added

- **Copy a support report from the settings page.** Open the plugin's settings,
  then *If something doesn't work*. It leaves out your login, address, names and
  IDs, and nothing is sent. (#50)

### Fixed

- With a controller address, a restart while Hayward is down for long now finds
  the controller within about half a minute of it answering, instead of up to
  five minutes. (#64)
- A reply from Hayward that is cut off can no longer put a name or an address in
  the Homebridge log. (#30)

## [1.2.0-beta.5] - 2026-12-30

**A test version.** Most of it was tested on a simulated controller, not on real
pool equipment.

**Known problem:** when the pool controller itself is offline, Hayward repeats
its last values and the plugin shows them as current. If something looks wrong,
check that Hayward's app shows your controller as online. (#67)

### Added

- **Keep control when the internet is down.** Add your controller's address, and
  the plugin uses your home network while Hayward can't be reached. This is
  optional: without the address, nothing changes. Not confirmed on a real
  controller yet.
  [How it works](https://github.com/kzaky/OmniLogic/blob/main/docs/home-network.md) (#64)

### Fixed

- The spillover timer also holds when a slow "on" reaches the controller after the
  "off" that was sent behind it. (#59)

## [1.2.0-beta.4] - 2026-12-30

**A test version.** Most of it was tested on a simulated controller, not on real
pool equipment.

**Known problem:** when the pool controller itself is offline, Hayward repeats
its last values and the plugin shows them as current. If something looks wrong,
check that Hayward's app shows your controller as online. (#67)

### Added

- **A spillover switch, as an experiment.** If your controller supports letting
  the spa spill into the pool, tick it under **Change what appears**. It is off
  unless you choose it. Nobody has tried it on a real pool yet, and it can work
  the wrong way round if your valve is plumbed in reverse. (#59)
- **Guides** for Siri and for light colors.

### Changed

- The log says so if your controller doesn't report service mode, or how fast the
  pump must run for the heater. (#43, #54)
- Problems with your settings are logged even when the plugin's logs are hidden,
  as the README already said. (#34)

### Fixed

- **Pool Needs Attention** shows No Response, not closed, until Hayward has sent
  its alarms after a restart. An alert that was open stays open. (#55)
- **Air Temperature** shows No Response when the sensor stops giving a reading,
  instead of its last value forever. (#56)
- When Hayward refuses a command, the log hides every word of its message that
  could be a name or an address. (#30)
- When Hayward asks the plugin to wait, a tap in Apple Home no longer cuts that
  short. (#41)
- A chlorinator that stops sending its state shows No Response, not off or its
  last state. (#53)
- Dragging a pump's slider sends fewer commands. (#54)
- Three error messages now use plain words, and a refusal from Hayward is no
  longer explained as an account without a controller. (#34)
- A new tile whose name was already unique always keeps it. (#49)
- The support report names heater and chlorinator models and equipment the plugin
  doesn't know, and comes only once while sign-in fails. (#50)

## [1.2.0-beta.3] - 2026-12-30

**A test version.** Most of it was tested on a simulated controller, not on real
pool equipment. If you have beta 2, please update: its service mode check
doesn't work.

**Known problem:** when the pool controller itself is offline, Hayward repeats
its last values and the plugin shows them as current. If something looks wrong,
check that Hayward's app shows your controller as online. (#67)

### Added

- **Pick a light's color on the color wheel, or ask Siri for it.** These lights
  have a fixed set of colors, so you get the closest one your light has. It
  never starts a moving show by accident. (#19)
- **A new settings page.** Enter your email and password, press **Find my pool**,
  and see your equipment before you save. (#47)
- **Tick what appears in Apple Home** instead of copying Equipment IDs. The page
  warns you before it removes a tile you use, and lists the shows your lights
  have. New setups made here start with the chlorinator off. (#48)
- **Turn things off by themselves.** Set a time for any light, pump, heater or
  relay. The timer survives a restart, and a failed "off" is tried again. (#61)
- **Spa Ready,** a sensor that opens when the spa reaches your temperature, so
  Apple Home can notify you. Off until you turn it on. (#60)
- **Pool Needs Attention,** a sensor that opens when Hayward lists an alarm or
  service mode is left on. Off until you turn it on. (#55)
- **A support report** you can print in the log and paste into a bug report. It
  leaves out your login, names and IDs. (#50)
- The log lists lights and relays in the yard with their IDs. The plugin can't
  control them yet. (#57)

### Changed

- **"Heating" appears only while the heater runs,** if your controller reports
  that. Before, it appeared whenever the heater was switched on. (#52)
- The chlorinator's log says so when the controller doesn't confirm a change. (#53)
- Every change is now tested by starting the finished plugin in real Homebridge 1
  and 2. [See how it does on Homebridge's checks](https://github.com/kzaky/OmniLogic/blob/main/docs/checks.md). (#45)

### Fixed

- **Service mode and the air temperature are read correctly.** Beta 2 looked
  for them in the wrong place in Hayward's reply, so equipment could be turned on
  during a service and the air temperature stayed empty. Found on a real
  controller.
- A scene that turns a light on no longer turns it off again when it also
  includes the switch of a show that is playing. (#19)
- **A wrong setting no longer stops Homebridge.** This happened when an
  equipment ID setting held a single number instead of a list. (#45)
- When Homebridge stops, the plugin stops too. It could still send a few
  requests if an answer from Hayward was on its way. (#45)

## [1.2.0-beta.2] - 2026-12-30

**A test version.** Tested on a simulated controller, not on real pool
equipment.

### Added

- **Set a pump's speed with a slider.** Choose variable-speed pumps under
  *Pumps With a Speed Slider*. Speeds stay within your controller's limits, and
  above what your heater needs while the heater is on. Apple Home shows these pumps as
  fans, so "turn off the fans" also stops them. (#54)
- **See the air temperature,** if your controller has a sensor. It's off until
  you turn it on in the settings. (#56)
- New guides for automations, troubleshooting, testing, and choosing between
  the OmniLogic plugins. (#35)

### Changed

- **Settings start with just your email and password.** The rest is folded away
  under *What to Show*, *Lights* and *Advanced*. Your current settings are
  kept. (#46)
- **Tiles show No Response when the data is old,** instead of an old or made-up
  value. This starts after two minutes, or three checks if that is longer. (#40)
- **While your controller is in service mode, nothing is turned on.** "Off" is
  still sent. (#43)
- New tiles get distinct names, such as "Spa Light" and "Pool Light". Tiles you
  already have keep their names. (#49)
- Checks closer together than 15 seconds are no longer possible.

### Fixed

- **A tile is never removed because Hayward left it out of a reply,** so rooms,
  scenes and automations survive a bad day at Hayward. To remove one, hide its
  Equipment ID. (#38)
- **A tap while Hayward is down now fails visibly.** It used to look as if it
  had worked. "Off" works as soon as the plugin can sign in. (#39)
- **A rejected password is tried rarely,** even across restarts, so Hayward is
  less likely to lock your account. The plugin also recovers by itself. (#41)
- Commands give up before Apple Home does and are never sent late or twice. If
  a change doesn't last, the log says so. (#42)
- A pump turned on after priming no longer keeps its priming speed.
- **"Off" goes first.** It no longer waits behind a slow command.
- Works on Node.js 26. Tested on Homebridge 1.8, 1.11 and 2.6. (#37)

## [1.2.0-beta.1] - 2026-12-30

**A test version.** Everything here was tested on a simulated controller, not
on real pool equipment. If you try it, please report what works and what
doesn't, along with your light's model from the Homebridge log.

### Changed

- **Fire pits and other fire features can no longer be turned on** from Apple
  Home or Siri, because nobody may be watching. New ones are left out unless
  you turn on *Show Fire Features*. A tile you already have stays in its room
  and can still turn the feature off. Automations that turn one on will stop
  working. Schedules and themes on your controller are not affected. (#31)
- **Problems are explained in plain words**, such as a rejected login, with
  what to do next. (#34)

### Added

- **Heaters and pumps stay within the limits set on your controller.** You can
  also set a lower maximum for the pool and the spa. If the heater is set
  above your maximum, turning it on lowers it first. (#32)
- The log sums up the tiles it added and names equipment it can't control yet.
- **Pick your light's color or show.** Choose favorites under *Light Colors
  and Shows* in the plugin settings, and each becomes a switch you can use in
  the Home app, with Siri, in scenes and in automations. (#19)
- **Dim your lights** from the Home app, on lights that support it. (#19)
- The log lists your light's model and its shows each time the plugin starts.

### Fixed

- **Pumps turn on at their own speed.** Turning a pump on used to force it to
  100%, even when it was already running slower.
- **A command counts as done only when Hayward confirms it.** An error page
  used to count as success, so a heater could show "off" while still running.
- Updated the XML parser (fast-xml-parser 5), clearing the remaining security
  advisory in what gets installed. (#22)
- Water features driven by a valve should no longer always show as off.

### Security

- Debug logs now hide every value the plugin doesn't recognize. Before, your
  address, phone number or site name could appear in them. If you posted a log
  publicly, check it. (#30)

## [1.1.1] - 2026-12-30

A small, safe update for everyone on 1.1.0. Nothing changes in the Home app.

### Fixed

- **Homebridge 2 stops in time while Hayward can't be reached.** A stop or
  restart could wait for the plugin's next try, up to five minutes away.
- **A settings file edited by hand can no longer stop Homebridge from
  starting.** *Hide Equipment IDs* with something other than a list did.
- **The regular poll never runs more often than every 15 seconds.** A
  *Telemetry Poll Interval* of zero, or text, in a file edited by hand made
  the plugin ask Hayward without a pause. Anything below 15 seconds now counts
  as 15, and the log says so.

### Changed

- **Node 26 is supported.** The tests now also run on it.
- **The package says that it works with HomeKit**, with the `supports-hap`
  keyword that Homebridge's new certification asks for.

## [1.1.0] - 2026-12-30

**Recommended for everyone.** Before this version, changes at the pool didn't
reach the Home app properly. After updating, some tiles, especially heaters,
may look different: they now show what your OmniLogic controller reports.

### New setting

- **Water Temperature Sensors**: choose *Pool and spa*, *Pool only* or *None*
  in the plugin settings. Apple Home combines every temperature in a room
  into one range. To see just the pool, choose *Pool only* and move the *Pool
  Water Temperature* tile to its own room in the Home app. (#20)

### Fixed

- **The Home app now follows your pool.** Heaters were stuck on "off" and
  79°F (26°C), and other tiles could be out of date.
- **Lights turn off when you ask.** "Off" could start the Voodoo Lounge show
  instead. Turning a light on no longer forces a show; the controller decides
  which one to resume. (#19)
- **Lights that are off no longer show as on.** (#19)
- **No more made-up 68°F (20°C) water temperature.** The controller can't
  measure the water while it isn't flowing, so the last real reading stays. A
  water sensor that has never had a reading shows "No Response". (#20)
- Tiles no longer flip back right after you tap them. If the controller
  refuses a command, the tile returns to its real state.
- A bad response from the Hayward cloud no longer removes all your
  accessories, with their rooms and automations.
- The log now says when the Hayward cloud stops responding and when it is
  back.

### Security

- Your Hayward user ID is now hidden in the logs. Passwords and session
  tokens already were. If you posted logs publicly before, they may contain
  the ID.
- Updated dependencies.

### For developers

- Relays are switched with 1/0 instead of a pump speed percentage.
- End-to-end tests run the plugin on real Homebridge classes against a
  simulated controller.

## [1.0.4] - 2026-07-30

### Added

- Donation links (GitHub Sponsors) via the `funding` field, enabling the
  ❤️ Donate button on the plugin tile in the Homebridge UI, plus a repo
  `.github/FUNDING.yml` Sponsor button.
- Sponsor badge in the README, next to the Verified by Homebridge badge.

## [1.0.3] - 2026-07-19

### Security

- Resolved advisories in the dependency tree via lockfile updates:
  `shell-quote` (critical, via `concurrently`), `form-data` (high, via
  `axios`), `esbuild` (via `tsx`), and `js-yaml` — all dev/transitive,
  no runtime code change. Remaining `fast-xml-parser` advisory is
  XMLBuilder-only; this plugin uses `XMLParser` exclusively, so it does
  not apply.

### Changed

- Raised the `axios` floor to `^1.18.1` (latest 1.x; pulls in the patched
  `form-data`).

### Added

- Verified by Homebridge badge in the README.

## [1.0.2] - 2026-05-20

### Fixed

- The 1.0.1 publish workflow failed before npm publish — root cause not
  fully identified from sandbox without log access, but `package-lock.json`
  was out of sync with `package.json` (still at 1.0.0). Re-syncing the
  lockfile and bumping again.

## [1.0.1] - 2026-05-12

### Fixed

- **Config schema validation** for Homebridge verification. The `required`
  flag was set as a boolean on individual fields (`name`, `username`,
  `password`), which is invalid JSON Schema and was rejected by the
  Homebridge plugin-verification bot. Moved to a top-level
  `"required": ["name", "username", "password"]` array.

### Changed

- **Publish workflow now creates a GitHub Release** on every tag push.
  Required for Homebridge verification ("GitHub Repo: should contain
  releases"). Release notes are auto-extracted from the matching
  CHANGELOG section; prereleases are marked as such.

## [1.0.0] - 2026-05-12

First stable release.

_Correction, 2026-12-30: this said all features were validated on real
hardware. Later versions fixed heater and light faults that were present here,
so don't rely on that statement._

### Added

- Relay accessories exposed as Switches (new `exposeRelays` config option, default `true`).

### Changed

- Promoted from beta to stable. Install with `npm install homebridge-omnilogic-pool`.

### Fixed

- Removed dead `EquipmentRef.raw` and `BackyardTopology.rawMsp` fields.
- `OmniLogicApi.login()` made private; redundant `ensureLogin()` call removed from request path.
- Dead branch in `firstString` removed.
- `namedChildren` helper now has full unit test coverage.

## [0.1.0-beta.7] - 2026-05-12

### Fixed

- `SetHeaterEnable` was sending the boolean as a parameter named
  `HeaterEnable`, which the API rejects with `Status=3`. djtimca's
  Python client uses the name `Enabled`. Switched to match.

## [0.1.0-beta.6] - 2026-05-12

### Fixed

- **Filter pump now exposed as a Switch, not a Fan.** Hardware test
  showed `SetUIFilterSpeedCmd` returns `Status=5 "This operation is
  not supported"` against single-speed pumps (the common case). All
  filter pumps now use `SetUIEquipmentCmd` for on/off. Old Fan service
  on existing accessories is automatically removed on first start so
  HomeKit shows just the Switch.
- **Chlorinator no longer reports "always on".** Switch telemetry was
  using `operatingMode > 0` to derive HomeKit on/off state, but
  `operatingMode` is the chlorination *mode* (1 = Timed, 2 = %-output,
  etc.) — always non-zero on a configured chlorinator. Now uses
  `enable` attribute (1/0 or "yes"/"no") instead. Fixes the "switch
  keeps turning back on" symptom.
- **Heater enable parses `"yes"`/`"no"` string values.** Real
  telemetry uses `<VirtualHeater enable="no"/>`; previously only
  numeric or `"true"`/`"false"` were recognised, so a `"yes"`-state
  heater would always read as off in HomeKit.

### Removed

- `FilterPumpAccessory` (Fan-with-speed model). If variable-speed
  support comes back, it will be driven by MSP-config-based detection
  rather than assumed.

## [0.1.0-beta.5] - 2026-05-12

### Fixed

- `UserID` was being sent as an empty string in `GetSiteList`, causing
  the API to respond `Status=6 / "Input string was not in a correct
  format"`. Root cause was two compounding bugs:
  1. `applyAuthResponse` rejected `userID` unless it was a string. If
     the auth API returns it as a number (likely), we dropped it.
     Now coerced via a `coerceString` helper that accepts string,
     number, or boolean.
  2. `ensureLogin` always restored from cache, overwriting the
     in-memory userId set by a fresh login. Reordered so cache is
     only consulted when the in-memory token is expired or absent.
- Removed redundant `api.login()` call in `discover()`. `getSiteList`'s
  `ensureLogin` now handles auth path selection (fresh-token / cache /
  refresh / login) without the platform pre-empting it.

### Changed

- Token cache schema bumped to `v: 3` to invalidate `v: 2` caches that
  may have stored `userId: null` from beta-2/3/4 runs. One re-login
  needed on upgrade.
- `applyAuthResponse` logs the response keys when `debug: true`, and
  always includes `userId=...` in the success line. Quick way to see
  whether we extracted it correctly without enabling the full XML
  trace.

## [0.1.0-beta.4] - 2026-05-12

### Changed

- Diagnostic: when `getSiteList` parsing fails (no `<Item>` element, or
  the item is missing `MspSystemID`), the first 1000 chars of the raw
  response are logged at `warn` level. Beta-3 didn't yield enough
  signal to fix the parser; this gets the response shape into normal
  logs without relying on `debug: true` opt-in.

## [0.1.0-beta.3] - 2026-05-12

### Fixed

- `getSiteList` was looking for `<Site>` elements in the response. The
  post-2025 API returns sites as `<Item>` containers whose child
  elements are identified by a `name` attribute regardless of element
  tag. Now walks the response with a generic `namedChildren` helper
  matching djtimca/omnilogic-api's traversal.

### Changed

- Debug-mode request/response logging now uses `log.info` instead of
  `log.debug`. Homebridge suppresses `debug`-level output unless run
  with `-D`, which meant the `debug: true` config option produced no
  visible output. Now opting in actually surfaces the XML traffic.

## [0.1.0-beta.2] - 2026-05-12

### Changed

- **Breaking (pre-1.0):** rewritten against Hayward's post-2025 cloud API.
  The old `.asmx` SOAP endpoint at
  `www.haywardomnilogic.com/HAAPI/HomeAutomation/HomeAutomationService.asmx`
  was retired and now returns 404. The plugin now talks to:
  - `services-gamma.haywardcloud.net/auth-service/v2/login` for REST/JSON
    login (payload `{ email, password }`).
  - `services-gamma.haywardcloud.net/auth-service/v2/refresh` for bearer
    token refresh with the refresh token from login.
  - `www.haywardomnilogic.com/HAAPI/HomeAutomation/API.ashx` for data, with
    `Token` and `SiteID` HTTP headers and a plain `<Request>` XML body (no
    SOAP envelope).
- The required `X-HAYWARD-APP-ID` header is sent on auth requests.
- Auth-retry triggers on HTTP 401/403 (the old XML in-body status check is
  no longer the failure signal).
- Token cache bumped to `v: 2` to add `refreshToken`; v1 caches are ignored
  on load, forcing one re-login after upgrade.
- `buildSoapRequest` renamed to `buildRequestXml`; `isAuthFailureXml`
  removed.

## [0.1.0-beta.1] - 2026-05-11

First public beta. Published under the `beta` dist-tag while real-world
firmware coverage is gathered; install with
`npm install homebridge-omnilogic-pool@beta`.

### Added

- Test suite (`node:test` via `tsx`) covering the XML/SOAP helpers
  (redaction, parser variants, topology builder, telemetry indexing,
  auth-failure detection) and `TokenStore` (file mode, round-trip,
  expiry, wrong-user rejection, corrupted file, atomic write). `npm
  test` runs locally and on CI for every Node version in the matrix.
- `publish.yml` accepts a `workflow_dispatch` with a `dry-run` boolean
  input so the publish workflow can be exercised end-to-end without
  pushing to npm.
- Disk-backed token cache (`omnilogic-token.json` in Homebridge's plugin
  persist path) so the plugin doesn't re-authenticate on every Homebridge
  restart. Stored with `0600` file permissions and bound to the configured
  username.
- `hideEquipmentIds` config option to suppress specific accessories without
  disabling whole categories.
- `disableLogs` config option for users who want a fully quiet plugin.
- Discovery is now retried with exponential backoff (5s → 5min) when the
  cloud is unreachable at startup, instead of failing the plugin permanently.
- Discovered equipment is logged at startup with system IDs so users can
  pick IDs to hide via `hideEquipmentIds`.
- Bug-report issue template (`.github/ISSUE_TEMPLATE/bug_report.yml`).

### Changed

- Extracted pure XML/SOAP helpers from `omnilogic-api.ts` into a new
  `xml-utils.ts` module. `OmniLogicApi` is now ~40% smaller and
  focused on transport + token state; the parsing logic is testable
  in isolation. No behaviour change for consumers.
- Collapsed five duplicated `try { setX(); refresh } catch { log; throw }`
  blocks across the accessory files into a single `BaseAccessory.runApiSet`
  helper.
- Pulled the 8-parameter "no schedule" trailing block out of three SET
  methods into a shared `NO_SCHEDULE` constant.
- ESLint rule `quotes` allows template literals (`avoidEscape` only
  covered double quotes).
- `engines.node` bumped to `^20.10.0 || ^22 || ^24`. Node 18 is no longer
  supported.
- Dev tooling: dropped `nodemon` in favour of `tsc --watch` + Node's own
  `--watch` flag, orchestrated by `concurrently`.
- Publish workflow uses `NPM_CONFIG_PROVENANCE` env var instead of the
  `--provenance` flag (functionally identical).
- README restructured to lead with troubleshooting and quick-start.

## [0.1.0] - Initial release

- TypeScript dynamic platform plugin for Hayward OmniLogic.
- SOAP/XML client for `HomeAutomationService.asmx` with redacted debug
  logs, nested-XML payload parsing, Status validation on SETs, transparent
  re-login on token expiry.
- Accessory handlers: Heater (Thermostat), variable-speed Filter (Fan),
  pumps/chlorinator (Switch), ColorLogic lights (Lightbulb), water
  temperature (Temperature Sensor).
- Per-accessory SET mutex and post-SET telemetry refresh for a responsive
  HomeKit experience.
- GitHub Actions CI on Node 18/20/22 (later moved to 20/22/24) and
  tag-driven npm publish workflow with provenance.
