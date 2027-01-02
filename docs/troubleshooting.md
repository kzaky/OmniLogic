# Troubleshooting

Start with the Homebridge log. In Homebridge, open the plugin's menu and choose
**Plugin Logs**. The plugin says what went wrong and what to do.

| What you see | What to do |
| --- | --- |
| `enter your OmniLogic email and password` | Fill in both in the plugin's settings, then restart Homebridge |
| `Hayward rejected the login` | Sign in to the OmniLogic app to check your email and password, then correct them in the plugin's settings and restart. The plugin waits between tries so Hayward doesn't lock your account; a changed password is tried at once |
| `has no pool controller` | Use the login that shows your pool in the OmniLogic app |
| `could not look up Hayward's address` | Check the internet connection of the computer running Homebridge |
| `did not answer in time`, or `HTTP 5xx` | Hayward's service is slow or down. Check whether its app works. The plugin keeps trying by itself |
| `The controller refused the command` | The equipment is busy or unavailable. Try it in the OmniLogic app |
| `in service or configuration mode` | Someone may be working on the equipment. When they're done, end that mode at the controller |
| `now controls your pool over your home network` | Nothing. Hayward can't be reached, and the plugin goes back by itself |
| `Hayward has shown something else than the controller` | Check whether Hayward's app shows your controller as online. Until that's fixed, tiles can be out of date |
| `only turn a chlorinator off` or `only turn spillover off` | The plugin can't turn these on over your home network. Wait until Hayward can be reached, or use the controller |
| `was still on after several "off" commands` | Turn it off at the controller. The log line has its Equipment ID, or the theme's name |
| `can turn the theme "..." off but not on` | The log line says why. [More about this](home-network.md#themes) |
| `was "..." when you chose it` | Another theme has its place at the controller, or you renamed it. Press **Check** in the settings and tick it again |
| `was turned off, but ... is still on` | It may have been on before the theme, so the plugin leaves it on. Turn it off if it should be off |
| `themes need the controller address` | Add the address again, or untick the themes |
| `the controller address in your settings can't be used` | Your pool still works through Hayward. [Check the address](home-network.md#if-check-doesnt-work), or remove it |
| `above the maximum of` | A heater is on and set warmer than your maximum. Someone may have set it at the controller. Turn it down there or in Apple Home |
| `a check every ... seconds isn't possible` | Choose 15 to 600 seconds |
| Values that can't be right, such as 62° air on a freezing day, and no line in the log | Your controller is probably offline, and Hayward is repeating its last values. Check whether Hayward's app shows the controller as online, then check its network connection and its date and time at the controller itself. Turn on **Controller Offline Check** in the plugin settings to show No Response instead. It is early, and off by default (#67) |

## The log looks fine, but nothing is in Apple Home

If the plugin runs in a child bridge, that bridge needs to be added once: open
the plugin's menu in Homebridge, show the child bridge's QR code and scan it
with the Home app.

## Tiles show No Response

The plugin hasn't heard from your controller for about two minutes. It recovers
by itself when Hayward does. If Hayward's app works and the tiles don't recover
in ten minutes, please
[report it](https://github.com/homebridge-plugins/homebridge-omnilogic-pool/issues/new/choose).

A **theme** shows No Response when the plugin can't reach the controller on your
home network, or has another theme in its place, even if everything else works. See
[the guide](home-network.md#themes).

A **new heater tile** also shows No Response until the pump has run once and the
controller has measured the water.

## The heater is on, but doesn't show Heating

"Heat" means it is switched on. "Heating" should appear only while it is
really running (not yet confirmed on a real heater), so warm water or a stopped pump shows it as idle. If you think it is
running and Apple Home says otherwise, trust the heater, and please tell us.

## A tile flips back after I tap it

The controller accepted the change and then reported something else. A schedule,
freeze protection or a heater cooling down can keep equipment running. Check
the OmniLogic app.

## Equipment is missing

- The log lists everything the controller reports, with its Equipment ID, and
  names equipment the plugin can't control yet.
- Fire features are left out on purpose. See
  [Heat, pumps and fire](../README.md#heat-pumps-and-fire).

## I removed equipment, but its tile is still there

The plugin keeps a tile when equipment goes missing, because removing it would
also delete its room and automations. If it's gone for good, add its Equipment
ID to **Hide Equipment IDs** and restart. If it belonged to another pool or
account, use **Remove Individual Accessories** in the Homebridge settings
instead.

## One clear pool temperature

Apple Home combines every temperature in a room into a range such as 68–102°.
Set **Water Temperature Sensors** to *Pool only*, then move *Pool Water
Temperature* to a room of its own. Heaters count too, so leave them elsewhere.

## Going back to an older version

Choose it under **Manage Version**. Go back to 1.1.1, not 1.0.4: in 1.0.4,
heater tiles get stuck, and turning a light off can start a light show.

## Controller Offline Check

This setting is early and off by default: it rests on one controller.

When a controller loses its connection, Hayward keeps answering with the
controller's last values and a new time. Apple Home and the pool page then show
old values as current. On one real controller, Hayward marked this with
`status="4"` on the controller's entry.

With **Controller Offline Check** on:

- Tiles show No Response after about two minutes, and the log says once what to
  check.
- Timers and alerts stop trusting the old values, and *Pool Offline* opens.
- With your controller's address in the settings, the plugin uses your home
  network until Hayward sees the controller again.
- Everything comes back by itself.

What isn't known yet is what the same controller reports while it is online. So
the plugin also watches the values: if they keep changing while the mark is
there, the controller isn't offline, and the plugin says so once and uses them.

Turn it off if your tiles show No Response while Hayward's app shows your pool
as online, and [tell us](https://github.com/homebridge-plugins/homebridge-omnilogic-pool/blob/main/docs/testing.md).

## View only, and a closed pool

Two settings limit what the plugin may send. Both are off unless you turn them on,
and both take effect after a restart.

| Setting | What the plugin sends | Use it when |
| --- | --- | --- |
| **Allow Changes** turned off | Nothing. It only reads | You want to watch the pool in Apple Home and leave control to the Hayward app or the panel |
| **Pool Closed for the Season** turned on | Only "off" | The pool is winterized, and no tap, scene or automation should start a pump or heater |

What you see in Apple Home: a tile you tap goes back to what the pool really
does, and the log says why in one line, such as
`Filter Pump: not changed. The pool is marked as closed in the plugin settings, so the plugin only turns things off.`

With a closed pool the plugin refuses to turn anything on, to start a theme,
to pick a light show and to change the heater's temperature. It still turns
anything off, and timers that turn things off still run.

In view-only, timers that turn things off don't run, because the plugin sends
nothing at all.

The check sits where commands leave the plugin, for Hayward's cloud and for
your home network alike, so no tile or automation gets around it. It was tested
with a simulated controller. It has not been tried on a real pool yet.

