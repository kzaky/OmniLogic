# The pool page

**You need version 1.3.0 or newer.**

A page on your home network that shows your pool at a glance, on any phone,
tablet or computer at home.

<p align="center"><img src="https://raw.githubusercontent.com/homebridge-plugins/homebridge-omnilogic-pool/main/assets/pool-page.jpg" width="620" alt="The pool page in light and dark: the spa at 97 degrees, heating to 102, ready about 7:45 PM, above a list of the heater, light, fire bowls, jets and pump"></p>

The picture shows made-up values from a simulated controller, not a real pool.

## What it shows

- **The water temperature, large,** for the pool or the spa. Tap a name at the
  top to change which one. It opens on the spa while the spa is being heated.
- **One sentence about the heat,** such as "Heating to 102°", "Ready" or
  "Heat is off".
- **About when it will be ready,** while the heater burns. The plugin watches
  how fast the water warms and says a time to the nearest five minutes. It
  says nothing until the water has warmed by two degrees, and it starts again
  when the heater stops. Wind, a cover and cold nights change the pace, so
  treat it as a guide.
- **Everything on that water:** heater, lights with their color, pumps with
  their speed, waterfalls and other relays, and when the plugin will turn
  something off.
- **The air temperature,** if your controller has a sensor.
- **The salt level,** in small print beside the chlorinator, as your
  controller averages it. It stays while the chlorinator is off. The average
  moves slowly: an AquaRite works in three-hour windows, so after adding salt
  it takes a while to catch up.
- **pH and ORP,** in a row of their own, only if your controller has a unit
  that measures them (Hayward calls it Sense and Dispense). No owner with one
  has confirmed these two readings yet.
  [Tell us if they match Hayward's app](https://github.com/homebridge-plugins/homebridge-omnilogic-pool/blob/main/docs/testing.md).

Salt, pH and ORP are on this page only. Apple Home has no tile for them.

**On an OmniHub with an AquaRite chlorinator, the average is all there is.**
Hayward's support confirmed it for that setup: the controller passes on the
average salt level, and lets you set the output and superchlorinate. The
level the cell measures now, its temperature, voltage and polarity stay on the
AquaRite's own display. The plugin can't show what the controller doesn't
send.

The water behind the number moves, and picks up the color of your light.

## It tells you when it isn't sure

- When the controller didn't report something, the page says "Not known". It
  never shows that as off.
- When Hayward stops answering, the page says so, shows the time of the last
  values and writes "Was on" instead of "On".
- While the pump is off, it shows the last measured temperature with its time,
  because the controller only measures water that flows.
- When the controller is in service mode, it says someone may be working on it.

## Turn it on

1. In Homebridge, open the plugin's settings.
2. Turn on **Pool Page** and choose a passcode of at least 8 characters.
   Don't reuse your OmniLogic password.
3. Restart Homebridge.
4. On a phone or computer at home, open `http://` followed by your Homebridge
   address and `:8588`, for example `http://homebridge.local:8588`.
5. Enter the passcode. On an iPhone, use **Share**, then **Add to Home
   Screen**, to keep it next to your other apps.

## What it can't do

- **It can't change anything.** It has no buttons for your equipment yet. Use
  Apple Home for that.
- **It only works at home.** Never forward its port on your router or put it
  behind a tunnel. The plugin can't always tell, and the page is not built for
  the internet.
- **It can't tell when Hayward's values are old.** If your controller is
  offline, Hayward repeats its last values and the page shows them as current.
  We saw this on a real controller: the page showed 62° air on a freezing day.
  (#67)
  [Controller Offline Check](troubleshooting.md#controller-offline-check),
  early and off by default, shows them as old instead.

## What has been tried on a real pool

On 31 December 2026, on a real Hayward OmniLogic account with the pool closed
for winter, in Chrome on a Mac:

- The passcode screen opened the page, and the page stayed signed in after
  Homebridge restarted.
- Every row matched the plugin's log: heater, filter pump and chlorinator off,
  and "The water isn't being measured" while no water was flowing.
- The page offered nothing to change.

<p align="center"><img src="https://raw.githubusercontent.com/homebridge-plugins/homebridge-omnilogic-pool/main/assets/pool-page-real.jpg" width="620" alt="The pool page on a real pool, closed for winter: the water isn't being measured, air 62 degrees, and the pool heater, filter pump and chlorinator all off"></p>

This is that page. The controller was offline, so the 62° air is the old value
Hayward kept repeating, not the weather that day.

Not yet tried on a real pool: the page with equipment running, the time the
water will be ready, a spa, and browsers other than Chrome. Those were tested
on a simulated controller.

The page asks the plugin, never Hayward, so opening it often adds no load to
your Hayward account.
