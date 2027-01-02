# Test it on your pool

Our automatic tests use a simulated controller. They can't show that a real
pump or light did what its tile says, so results from owners decide what we
call confirmed. **One result is useful. Stop whenever you like.**

## Before you start

- Stand where you can see the equipment, with Hayward's app open so you can undo
  anything.
- Make sure nobody is in the water.
- Turn off automations for what you're testing.
- **Never test fire features,** or a heater when no water is flowing.
- Leave the chlorinator alone for now. We don't know yet what "off" and "on" do
  to its setting.

## In this order

1. **Look only.** Is everything there? Do the temperature and on/off states
   match Hayward's app?
2. **Change something in Hayward's app.** Does the Home app follow in a minute?
3. **Lights.** On, off, one show, then brightness if you have the slider.
4. **Waterfall.** On, wait a minute, off. Did the tile stay right?
5. **Pump.** Note its speed. Off, then on. Is it the same speed? With a slider,
   try one other speed.
6. **Heater, with the pump running.** Change the temperature by one degree, then
   change it back.

Then send an
[equipment report](https://github.com/homebridge-plugins/homebridge-omnilogic-pool/issues/new?template=equipment_report.yml).

## What we most need to see

Turn on **Debug Logging** and look for these. The log hides private details, but
read it before you post it.

| What we don't know | How to find out |
| --- | --- |
| Whether the limits for heaters and pumps arrive (`Min-Settable-Water-Temp`, `Max-Pump-Speed`) | Restart Homebridge |
| Your light's model and whether it supports brightness (`Type`, `V2-Active`) | Restart Homebridge |
| Whether service mode is reported (`Backyard`, `state`) | Have a log from before, during and after your next service visit |
| Whether spillover works, and how the controller reports it (`valvePosition`, `whyFilterIsOn`) | Turn spillover on and off in Hayward's app while Debug Logging is on |
| What a fire pit is called (`Function`) | Restart Homebridge |
| Whether the chlorinator reports on and off (`enable`) | Turn it on and off in Hayward's app |
| Whether we read the chlorinator's codes correctly (`chlrAlert`, `chlrError`) | A log, and what Hayward's app shows at that time: low salt, for example, or no problem at all |
| Whether the pool page shows pH and ORP correctly, on a pool with a sensing unit | A log, and what Hayward's app shows for pH and ORP at that time |
| How an offline controller looks (`Backyard`, `status`) | Have a log from before and after it goes offline. We have one from while it was offline, [below](#what-we-have-seen-on-a-real-controller) |
| Whether the heater says when it is burning (`heaterState`) | A log while it heats, and one after it reaches its temperature |
| Whether the controller says that it runs the pump to protect the pipes from frost (`whyFilterIsOn`) | A log from a freezing day while the pump runs by itself |
| Whether a spa that shares its pump with the pool reports the right temperature (`waterTemp`) | A log of a full warm-up |
| How lights and relays that belong to the yard report on and off (`relayState`) | Turn a yard light on and off in Hayward's app |

## The home network, with the pool closed

You can check most of the
[home-network connection](home-network.md) while the pool is closed for the
season, if the controller has power.

**First turn off your off timers and all automations that control the pool.**
Then steps 1 to 4 only read. Don't tap anything.

1. Enter the controller's address in the settings and press **Check**. Does it say
   that this is your pool's controller? Are all your themes listed?
2. For each theme, does the page say the right thing about whether it can be
   turned on? If it says it can't read one, please tell us what is in it. Don't
   tick any yet.
3. Save and restart. The log should say that the controller also answers, with
   its firmware.
4. Block the internet for the computer running Homebridge, but keep your home
   network on. Do the tiles still match the controller's own screen after a few
   minutes? Restart Homebridge once. Are they still right? Then unblock it. The
   log should say that the plugin uses Hayward again.

**Don't send any command to a closed pool,** not even "on" for a moment. A pump or
heater without water can be damaged. Commands and themes have to wait until
the pool is open, and someone is standing next to it.

## Themes, once the pool is open

Nobody has tried this on a real controller yet. A theme can start pumps and
heaters, so stand next to the equipment, with water flowing and nobody in it.

1. Make a small theme at the controller with **one light** in it, and nothing else.
   Press **Check**, tick it, save and restart.
2. Turn it on in Apple Home. Did the light come on? Does the switch stay on for
   a minute?
3. Turn it off. Did the light go off?
4. Turn it on, and off again right away. Is the light off within two minutes?

Tell us what happened in an
[equipment report](https://github.com/homebridge-plugins/homebridge-omnilogic-pool/issues/new?template=equipment_report.yml),
also if all of it worked. Only then try a theme with a pump or a heater.

## What we have seen on a real controller

**An offline controller, 31 December 2026.** The pool was closed for winter and
the controller had no connection to Hayward. Its own diagnostics showed an
address on the home network but no connection to Hayward's service.

- Hayward answered every request normally (HTTP 200). 59 status replies in
  about an hour were identical.
- `Backyard` stayed at `status=4 state=1`. Logs from other owners, with the
  controller online, show `status=1`.
- `airTemp` stayed at 62. The controller's own screen read 33°F.
- The tiles, the pool page and the alerts all treated these values as current.

So `status=4` may be how Hayward marks an offline controller. That isn't
confirmed: we have no log of this controller while it was online. We still need
one from before and after a controller goes offline, to see that the number
changes. (#67)

Until then the plugin acts on it only if you turn on
[Controller Offline Check](troubleshooting.md#controller-offline-check), which is early and off by default.

**Salt on an OmniHub with an AquaRite.** The same controller sent
`avgSaltLevel="3200"` and `instantSaltLevel="0"` while it was closed for
winter. In the summer of 2025, Hayward's app never showed an instant level on
this setup, also with the cell running at 100%, and Hayward's support confirmed
that it only passes on the average. We have no log of the status with the cell
running. It has no unit that measures pH and ORP, and its status carries
`<CSAD systemId="0" ph="" orp="" .../>`. Another owner without that unit
[posted the same line](https://community.openhab.org/t/hayward-omnilogic-pool-automation-binding/104105?page=2),
so ID 0 with empty readings is how a missing unit looks.

**The settings page and the pool page** worked on the same account that day:
**Find my pool** listed the heater, filter pump, chlorinator and water
temperature, and the [pool page](pool-page.md#what-has-been-tried-on-a-real-pool)
matched the log.
