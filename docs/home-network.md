# Use your pool when the internet is down

**This is optional.** Without a controller address, the plugin works through
Hayward's cloud alone, as it always has.

With the address, the plugin still uses Hayward first. When Hayward can't be
reached, it talks to your controller over your home network until Hayward is back.
[Themes](#themes) need the address too.

> **Not confirmed on a real controller yet.** We tested this on a simulated
> controller. Three open-source projects that use the same messages were our
> guide. [Tell us how it goes](testing.md#the-home-network-with-the-pool-closed).

## What you need

- A controller with firmware **5.2 or newer** (`R0502000`). The plugin checks.
- Homebridge and the controller on the same home network. Some routers keep Wi-Fi
  and wired devices apart; they have to reach each other.
- One start with Hayward working, so the plugin knows your pool.

## Set it up

1. Find the controller's address in your router's list of devices. It looks like
   `192.168.1.50`.
2. In your router, give the controller a **fixed address**, often called a DHCP
   reservation. Otherwise it can change.
3. In the plugin's settings, open **If the internet goes down, and themes**, enter the
   address and press **Check**. This only reads.
4. Save, and restart Homebridge.

**Keep it private.** The controller asks for no password on your home network,
so any device there can control it. Keep it off guest networks, and never forward
its port (UDP 10444) on your router.

## What happens in an outage

- Hayward runs everything while it works. The plugin also reads the controller at
  every check, so that it is ready.
- The plugin switches after two failed checks, usually within two minutes, or
  after one if Hayward is down and asks for a longer break. A
  rejected password or a refused command never makes it switch.
- It goes back by itself once Hayward answers twice and shows the same as the
  controller. If Hayward asked for a break, the plugin waits that long first, up to
  an hour. If Hayward keeps failing again, it has to answer up to eight times. The log has one line for each switch.
- It also works if Homebridge restarts during the outage. Your tiles stay the
  same.
- Limits for heaters and pumps, service mode, off timers and Spa Ready work the
  same way. Fire features still can't be turned on.
- **The chlorinator and spillover can only be turned off,** not on, until Hayward is
  back.
- **Pump Stopped, Heater Left On and Pool Offline** keep working from the
  controller's own status.
- **Pool Needs Attention can't see alarms,** because they only come from Hayward.
  It shows No Response, unless service mode is on.

**It only controls the pool it knows.** The plugin compares the equipment at
the address with yours first. If they differ, it sends nothing and says so
in the log. If you changed or renamed equipment, restart Homebridge while Hayward
works.

**If it's unclear whether a command arrived,** the plugin doesn't repeat it the
other way. When the controller confirms a command, that means the message
arrived. The next check shows what the equipment did.

**"Off" is the exception.** If Hayward refuses it, fails or is slow, the plugin
also sends it over your home network. In the two minutes after any "off", even one
that Hayward accepted, the plugin looks at the controller. If the equipment is still
on, it sends "off" again, up to four times. A pump that is stopping or cooling a
heater down is left alone.

**So for about two minutes after an "off" in Apple Home,** the plugin can undo
anything else that turns the same equipment on: the controller, a schedule,
Hayward's app, or a heater that needs the pump. Turning it on in Apple Home always
ends this. If a schedule was undone, turn the equipment on again yourself.

**When the controller itself is offline at Hayward,** Hayward can go on sending an old
status. The plugin doesn't switch then. It says once in the log that the two
differ.

**A heater** is only turned on at home after the controller shows a temperature
within your maximum.

**A wrong address does no harm.** Hayward keeps working as before, and the log
has one line about it.

## Themes

> **Not yet tried on a real controller.** What we know about themes comes from
> other open-source projects. **Start with a theme that has one light in it and
> nothing else,** and stand next to the equipment. [Here is
> how](testing.md#themes-once-the-pool-is-open).

**A theme can start pumps and heaters,** also from an automation when nobody is
there. Themes are off until you tick them, and they need the controller's address.

After **Check**, tick the themes you want under **Themes**, then save and restart.
Each becomes a switch. A theme always uses your home network, even while Hayward
works.

- **On** starts everything you put in the theme.
- **Off** should turn off everything in the theme, also what was already on before.
  It doesn't bring back how things were.
- The switch shows what the controller reports. After a command that failed, it
  shows No Response until the controller says what is true. It does the same if the
  controller never reports the theme's state.
- After a theme starts, the controller can ignore other commands for about 20
  seconds. An "off" in that time can be late: the plugin looks again and repeats
  it.
- Your timers under **Turn Off After a Set Time** count for each piece of equipment
  that a theme turns on. A theme can't have a timer of its own.

**"Off" wins.** If you turn off a heater while a theme with that heater is
starting, the heater goes off. If you turn off a theme and then turn on one thing
in it, that stays on and the plugin goes on turning off the rest. With a theme the
plugin can't read, it doesn't know what is in it, so that one thing can go off too.

An "on" can take effect late. So for about two minutes after you turn something
off, the plugin looks whether it came on after all, and turns it off again. **If
someone turns it on at the controller or in Hayward's app in that time, the plugin
can turn that off too.** This only applies once you have ticked a theme, and only to
what Apple Home turned on shortly before.

If something in a theme is still on after you turned the theme off, the plugin
turns that off by itself if Apple Home had turned it on since Homebridge last
started. If it may have been on before, the plugin leaves it on and says so in the log.

**Don't turn on a theme and turn off something in it in the same scene.** The
order isn't certain, and the theme may be refused.

Some themes can be turned off but not on:

- one that includes a fire feature
- one the plugin can't fully read, because it can't rule out a fire feature.
  Themes that change valves, spillover or the chlorinator are among these for
  now
- one that uses equipment the plugin doesn't know
- one with a relay or pump whose use the controller doesn't say. If it isn't a
  fire feature, add its Equipment ID to **Not a Fire Feature**. "Accessory" counts
  as not saying
- one that sets a pump to a speed outside its limits, or too slow for a heater that
  is on or that the theme turns on. Also one that turns on a pump with adjustable
  speed without a clear speed, or a pump whose limits the controller doesn't say
- one that heats above your maximum or the heater's own, at any step, or uses a
  heater whose temperature isn't known
- one that names a burner shared by the pool and the spa, because the plugin can't
  tell which would get warm

No theme can be turned on during service mode, while the controller doesn't say
that it is running normally, or when it doesn't answer. The plugin reads the
theme again right before it starts it.

**If you change a theme's name at the controller,** or another theme takes its
place, its tile shows No Response and can only turn it off. Open the settings,
press **Check** and tick the theme again, or remove it there.

If you turn on a theme in Hayward's app or at the controller, none of these
checks apply.

**To remove a theme's tile,** untick it and restart. If you remove the address
instead, the tile stays and shows No Response.

## If Check doesn't work

| What it says | What to do |
| --- | --- |
| It did not answer | Check the address in your router. Make sure that both devices can reach each other |
| It has other equipment than your pool | The address belongs to another controller, or you changed equipment. Restart Homebridge while Hayward works, then try again |
| It has older firmware | Leave the address empty. Hayward keeps working |
| It has to load your pool from Hayward once | Save, restart Homebridge, then try again |
