# Status feed

The status feed gives other programs on the Homebridge computer what the pool
page shows, as JSON. It is meant for a dashboard or a script. It is off by
default, and it needs no passcode, because only programs on the same computer
can reach it.

## Turn it on

In the plugin's settings, open **Status Feed** and turn it on, or add this to
the `OmniLogic` platform in `config.json`:

```json
"statusFeed": true,
"statusFeedPort": 8587
```

Restart Homebridge. The log shows the address:

```
OmniLogic: status feed: http://127.0.0.1:8587/state (read-only, this computer only).
```

Try it on the Homebridge computer:

```sh
curl http://127.0.0.1:8587/state
```

## What it does and doesn't do

- **It only shows.** It answers `GET /state` and nothing else. It has no way to
  turn anything on or off.
- **This computer only.** It listens on `127.0.0.1`, and refuses requests under
  any other name or passed on by a proxy. A phone or another computer can't
  read it. For those, use the [pool page](pool-page.md), which has a passcode.
- **It asks nobody.** It gives what the plugin already has. Reading it, however
  often, sends nothing to Hayward or to your controller.
- **Nothing private.** It has your pool's name and the names of your equipment.
  It has no account, password, token or address.
- If the port is in use, the log says so and the rest of the plugin works as
  usual.

Don't put the feed behind a proxy or a tunnel. To show the pool on another
device, run a program on the Homebridge computer that reads the feed and serves
its own page.

## The reply

```json
{
  "version": 1,
  "status": "live",
  "now": 1798761600000,
  "seenAt": 1798761590000,
  "atHome": false,
  "service": false,
  "units": "F",
  "pool": "Home",
  "airF": 62,
  "waters": [
    { "id": 1, "name": "Pool", "isSpa": false, "tempF": 82 }
  ],
  "items": [
    { "id": 3, "kind": "pump", "name": "Filter Pump", "water": 1, "on": true, "speed": 60 },
    { "id": 4, "kind": "heater", "name": "Heater", "water": 1, "on": true, "heating": false, "targetF": 84 },
    { "id": 6, "kind": "chlorinator", "name": "Chlorinator", "water": 1, "on": true, "saltPpm": 3200 }
  ]
}
```

Times are milliseconds since 1970 (UTC). Temperatures are in °F whatever
`units` says. `units` is what your plugin settings show them in.

| Field | Meaning |
| --- | --- |
| `status` | `starting`: nothing read yet. `live`: current. `old`: as it was, not as it is |
| `seenAt` | When the plugin last got the controller's state |
| `atHome` | Read from the controller on your home network, because Hayward can't be reached |
| `service` | The controller is in service mode |
| `offline` | `true` while Hayward marks the controller as offline. Left out otherwise. Only with the [Controller Offline Check](troubleshooting.md#controller-offline-check) turned on |
| `allowChanges` | `false` when the plugin is set to view only |
| `lastChange` | How the last command from Apple Home or a timer ended: `id` of the equipment, `at`, and `result`. `pending`: on its way. `accepted`: taken, and the controller has not shown it yet. `confirmed`: the controller shows it. `failed`: refused, or there was no clear yes. `not-kept`: taken, but the controller went on showing something else. Left out when there was none since the plugin started |
| `closed` | `true` while the pool is marked as closed, so the plugin only turns things off. Left out otherwise |
| `waters` | Each pool and spa. `tempF` is there only when it was measured. `tempFrom` says when, if the water isn't being measured now. `readyAt` is when it should reach what the heater is set to |
| `items` | Each piece of equipment you haven't hidden. `on` is left out when it isn't known, which is never the same as off |
| `speed`, `doing` | On a pump: percent, and `priming`, `paused`, `stopping` or `kept on` when it isn't simply on or off |
| `targetF`, `heating` | On a heater: what it is set to, and whether it burns right now |
| `show`, `color` | On a light |
| `offAt` | When the plugin turns it off, if a timer is set |
| `saltPpm`, `saltNowPpm` | On a chlorinator. See [what your controller reports](pool-page.md) |
| `ph`, `orpMv` | On a water, only with a unit that measures them |

A reading the plugin doesn't have is left out. It is never sent as 0 or `null`.

`version` changes only if a field is removed or changes meaning. New fields can
appear without a new version.
