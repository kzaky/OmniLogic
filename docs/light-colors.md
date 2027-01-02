# Pool light colors in Apple Home

**You need version 1.2.0 or newer.** This has been tested on a simulated
controller, not yet on a real light.

## Pick a color

Open the light in the Home app and choose a color, or tell Siri, "Set the pool
light to blue". There is nothing to turn on first.

Pool lights have a fixed set of colors, so you get the closest one yours has,
and the color wheel moves to it. Picking a color also turns the light on.

| Light | Steady colors |
| --- | --- |
| ColorLogic 2.5 and 4.0 | Deep Blue Sea, Afternoon Sky, Emerald, Sangria, Cloud White |
| ColorLogic UCL | Those, and Royal Blue, Aqua Green, Warm Red, Flamingo, Vivid Violet |
| ColorLogic UCL, V2 | Those, and Yellow, Orange, Gold, Mint, Teal, Burnt Orange, Pure White, Crisp White, Warm White, Bright Yellow |

A ColorLogic 4.0 has no red, for example, so red gives you Sangria. The plugin
also has the colors of Pentair and Zodiac lights that your controller runs.

The Homebridge log lists your light's model and what it can play each time the
plugin starts.

## A switch for a show

The color wheel never starts a moving show such as Mardi Gras. Add a switch for
each one you want. You can do the same for a steady color.

1. In Homebridge, open the plugin's settings and press **Find my pool**.
2. Press **Change what appears**. Under **Light shows**, open your light's list
   and tick your favorites.
3. Press **Save**, then restart Homebridge.

Each one is now a switch on the light, for the Home app, Siri, scenes and
automations. Turning on one show turns the other switches off. Turning off the
show that is playing turns the light off.

While a moving show plays, the color wheel keeps the last steady color.

If a scene has both a color and a show's switch turned on, the show wins.

## Brightness

You get a brightness slider only if your controller says the light supports it.
It has five steps: 20, 40, 60, 80 and 100%. Anything between goes up to the next
step.

## No color wheel?

The plugin doesn't know your light's model, so it can only turn it on and off.
Please [send us](https://github.com/homebridge-plugins/homebridge-omnilogic-pool/issues/new/choose) the line
about it from the log, so its colors can be added.

Tried this on a real light?
[Tell us what happened](testing.md), even if it just worked.
