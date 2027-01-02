# Automations

These are ideas, **not yet tried on a real pool**. Watch each one work before
you rely on it.

To use your voice, see [Control your pool with Siri](siri.md).

**Keep pumps, heaters and the chlorinator out of broad scenes** such as "Good
Night". They depend on each other, and your controller's own schedules know the
right order. For the chlorinator, "on" means enabled, not that it is making
chlorine right now.

## Lights at sunset

1. In the Home app, tap **+**, then **Add Automation**.
2. Choose **A Time of Day Occurs**, then **Sunset**.
3. Pick the pool light and [a color, or one of its shows](light-colors.md). In
   1.1.0 you can only turn it on.
4. Set **Turn Off** to after a few hours.

## Waterfall for an hour

In the plugin's settings, choose **All settings**, then **What to Show**. Add the
waterfall's Equipment ID and 60 minutes under **Turn Off After a Set Time**,
press **Done** and **Save**, and restart Homebridge.

If Homebridge or the internet is down when the hour is up, it's turned off
within about five minutes of both being back, even if that is days later and
something else had turned it on.

The timer can't tell who turned something on. If it goes off and on again at the
pool within about 10 minutes, the old time still counts, so it may turn off early.

## Get a notification when the spa is hot

1. In the plugin's settings, choose **All settings**, then **What to Show**, and
   turn on **Spa Ready Alert**.
2. Press **Done**, then **Save**, and restart Homebridge.
3. In the Home app, find the new sensor. It's named after your spa, such as
   **Spa Ready**.
4. Open its settings and turn on notifications.

The notification says the sensor "opened". **Always check the water before
anyone gets in.**

- **When it opens:** the spa heater is switched on, and the water has been at
  its set temperature for two checks in a row, about a minute. It doesn't matter
  whether you set that temperature in Apple Home or in Hayward's app.
- **When it closes:** you turn the heater off, set it higher, or the water cools
  by 5°F. After that it can open again.
- **It needs moving water.** While the pump is off, the controller can't measure
  the temperature, so nothing changes.
- **If your controller is offline,** Hayward repeats its last values, so the
  alert can be late or missing.
- **No sensor?** Your controller lists no spa with a heater. The log says so.

## Tell me when something is wrong

These sensors are off until you choose them, the same way as **Spa Ready Alert**.
Turn on notifications for each one in the Home app. They only tell you. They
never turn anything on or off.

| Alert | It opens when | It closes when |
| --- | --- | --- |
| **Pool Needs Attention** | Hayward lists an alarm, or service mode is left on | Neither is reported any more |
| **Pump Stopped** | The pool's filter pump hasn't been seen running for the hours you chose | The pump runs |
| **Heater Left On** | A heater has been switched on for the hours you chose | It is switched off |
| **Pool Offline** | The plugin has had no pool status for 15 minutes | A status arrives |

- **Pump Stopped:** choose more hours than the pump's longest normal break. 24
  suits a pump that runs every day. If you close your pool for the winter, it
  opens once and stays open. After two hours without a pool status it starts
  counting again, because the pump may have run. A pump that the controller
  has paused counts as neither running nor stopped.
- **Heater Left On:** each pool and spa with a heater gets its own sensor.
  Many people leave a pool heater on all season, so turn on notifications only
  for the one you care about, such as the spa. "On" means switched on, not
  burning. Time in which the plugin got no status for over two hours isn't
  counted. To also turn it off by itself, set a time under **Turn Off After a Set
  Time**.
- **Pool Offline:** it waits longer than 15 minutes if you let the plugin check
  less often than every 5 minutes. If your home's internet is down, Apple may not be able to
  notify you until it is back.

**Closed means that nothing was noticed, not that the water is safe.** If only
your controller is offline, Hayward repeats its last values, so none of these
can tell. Not yet tried on a real pool.

The last three need version 1.3.0 or newer.

## Spa evening

Not yet tried on a real spa.

Make a scene with the spa heater at your temperature and your favorite show.
Start it while you're home. The heater needs the pump running with water going
to the spa, which your controller's own spa mode or theme sets up. Start that
first.

## Pump with a slider

Apple Home has no pump with a slider, so it's shown as a fan. **"Turn off the
fans" also stops the pump.** Put it in a room without fans, and use its name
with Siri.
