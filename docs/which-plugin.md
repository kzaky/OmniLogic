# Which OmniLogic plugin suits you?

Four Homebridge plugins support Hayward OmniLogic. This compares what each says
in its published package, checked on 30 December 2026. We haven't tested the
others. Spotted a mistake?
[Tell us](https://github.com/homebridge-plugins/homebridge-omnilogic-pool/issues/new/choose) and we'll fix it.

The big difference is the route. This plugin uses **Hayward's cloud**, like the
OmniLogic app does. If you give it your controller's address, it can also use
your home network when Hayward can't be reached, and for themes. The others only talk to the
controller **on your home network**.
Neither depends on which controller you own.

| | This plugin 1.3.0 | [OmniLogicLocal][l] 1.2.0 | [OmniLogic Controls][c] 1.3.0 | [homebridge-omnilogic][o] 1.0.0 |
| --- | --- | --- | --- | --- |
| **You need** | OmniLogic login. Controller address is optional | Controller address | Controller address | Controller address |
| **Works without the internet** | [If you add the controller address][home]* | Yes | Yes | Yes |
| **Works when Homebridge can't reach the controller** | Yes, except themes | No | No | No |
| **Homebridge** | 1.8 or 2 | 2 | 1.6 or 2 | 1.6 or 2 |
| **Adding equipment** | Automatic | Choose from a list | Automatic | Automatic |
| **Pump** | Switch or speed slider | Switch or speed slider | Speed slider | No |
| **Lights** | Color wheel, brightness, shows | Color, brightness, shows | Color, brightness, shows | No |
| **Heater** | Thermostat | Thermostat | No | No |
| **Turns off after a set time** | Lights, pumps, heaters, relays | Yes | No | No |
| **Tells you when the spa is ready** | Yes | No | No | No |
| **Tells you when the pool needs attention** | Yes | No | No | No |
| **Waterfalls and relays** | Yes | Yes | No | No |
| **Themes** | [If you add the controller address][themes]* | Yes | No | Yes |
| **Air temperature** | Yes | Yes | No | No |

\* Tested on a simulated controller, not confirmed on a real one yet. The same
goes for this plugin's light colors, pump slider, timers and alerts.

**Choose this plugin** if you want to sign in and be done, you're on Homebridge
1.8, or Homebridge can't reach your controller. Add the controller address if you
also want themes, or control when the internet is down.

**Choose OmniLogicLocal** if you don't want to use a Hayward login at all, or want home-network control that its author says was tried on real equipment, and
your setup meets its requirements.

To switch, install the new plugin, check it works, then remove the old one.
Rooms and automations don't move across, so set those up again.

[home]: home-network.md
[themes]: home-network.md#themes
[l]: https://www.npmjs.com/package/@rygine/homebridge-omnilogic-local
[c]: https://www.npmjs.com/package/homebridge-omnilogic-controls
[o]: https://www.npmjs.com/package/homebridge-omnilogic
