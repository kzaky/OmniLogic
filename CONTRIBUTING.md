# Contributing

Bug reports, equipment reports and pull requests are welcome.

- **No controller needed for most work.** The tests run the plugin on real
  Homebridge classes against a simulated controller.
- **A passing test is not proof that real equipment obeys.** Say in your pull
  request what was tried on a real controller, with its firmware version, and
  what was only simulated.
- **Never post raw logs or test data from a real account.** Remove emails,
  tokens, user IDs, site names, addresses and `MspSystemID` first.
- **Changed what users see?** Update `CHANGELOG.md` and the guides in `docs/`.

## Development

```bash
git clone https://github.com/homebridge-plugins/homebridge-omnilogic-pool.git
cd homebridge-omnilogic-pool
npm install
npm run build      # one-shot compile
npm run lint
npm test
npm run test:boot  # start the packed plugin in real Homebridge 1 and 2
npm run dev        # tsc --watch + node --watch homebridge -I -D
```

Where things are:

```
src/
  index.ts             # Homebridge entry point
  platform.ts          # Finds equipment, keeps tiles, checks for changes
  omnilogic-api.ts     # Messages to and from Hayward
  pool-api.ts          # What the tiles need, whichever way it is sent
  local/               # The same over the home network, loaded only with an address
  theme-tiles.ts       # Tiles for themes, loaded only when one is chosen
  check-controller.ts  # The Check button on the settings page
  session.ts           # Signing in, and how often
  token-store.ts       # Saves the session (readable only by its owner)
  errors.ts            # Problems in plain words
  log-privacy.ts       # Decides what may appear in the log
  status.ts            # Whether a status says on or off, and whether two agree
  safety.ts            # Heater and pump limits, fire features
  names.ts             # Gives new tiles distinct names
  light-shows.ts       # Which shows each light model has
  accessories/         # One file for each kind of tile
tests/
  fake-cloud.ts        # The simulated controller
  fake-controller.ts   # The same controller over the home network (UDP)
  harness.ts           # Runs the plugin on real Homebridge classes
  boot/                # Starts the packed plugin in real Homebridge
scripts/               # What the publish workflow decides, such as whether to stop
```

## Releasing

The publish workflow (`.github/workflows/publish.yml`) triggers on
`v*.*.*` tags:

1. On a branch, bump the version (`npm version 1.2.3 --no-git-tag-version`
   updates `package.json` and `package-lock.json` together) and add a
   `## [1.2.3] - YYYY-MM-DD` section to `CHANGELOG.md`.
2. Open a PR, wait for CI, merge to `main`.
3. `git fetch origin && git tag v1.2.3 origin/main && git push origin v1.2.3`.
4. The workflow stops before publishing if the tag isn't on `main`, doesn't
   match `package.json`, or has no `CHANGELOG.md` section. Then it tests,
   publishes to npm with provenance, and creates the GitHub Release. Versions
   with a `-` (such as `1.3.0-beta.1`) go to the `beta` dist-tag.

**If a release fails,** run the workflow again: re-run the failed jobs, or start
it by hand with that tag and `dry-run` off. If npm already has the version from
the same commit, it carries on from there. A new version can take npm 10 minutes
or more to show.

After a stable release, `beta` should not be older than `latest`. The workflow
tries to move it. If npm doesn't allow that, a warning gives the command to run.

Required setup:

- On npm, a trusted publisher for the package: GitHub Actions, repository
  `homebridge-plugins/homebridge-omnilogic-pool`, workflow `publish.yml`, environment `npm-publish`, with
  `npm publish` allowed. No npm token is needed.
- A GitHub Environment named `npm-publish`. Add yourself as a required
  reviewer if you want manual approval on every release.

## API reference 

Login and token refresh are JSON calls to
`https://services-gamma.haywardcloud.net/auth-service/v2`. Everything else is
an XML `<Request>` posted to
`https://www.haywardomnilogic.com/HAAPI/HomeAutomation/API.ashx`, with the
token and site ID as HTTP headers. This plugin implements requests directly
with `axios` + `fast-xml-parser`. Methods used:

- `GetSiteList`
- `GetMspConfigFile`
- `GetTelemetryData`
- `SetHeaterEnable`
- `SetUIHeaterCmd`
- `SetUIEquipmentCmd`
- `SetStandAloneLightShow` / `SetStandAloneLightShowV2`

The MSP and telemetry responses wrap the meaningful payload as a
string-encoded XML fragment inside a `<Parameter dataType="XML">`
element. The client handles both the inline-element and string-XML
forms.

### On the home network

UDP port 10444, no login. There is no official description. `src/local` was
written from three open-source readings of it:
[python-omnilogic-local](https://github.com/cryptk/python-omnilogic-local)
(Apache-2.0),
[@rygine/omnilogic-local-sdk](https://www.npmjs.com/package/@rygine/omnilogic-local-sdk)
(MIT) and
[homebridge-omnilogic](https://www.npmjs.com/package/homebridge-omnilogic) (MIT).
No code was copied. Where they differ, or say nothing:

- **Repeats.** One sends a message again with the same number, another with a new
  one. None shows that the controller ignores repeats. The plugin repeats the
  same number, and only sends commands that set a state, never ones that toggle.
- **Acknowledgements.** Two accept any reply with the same number. The plugin
  takes type 1002 or 0 with that number. It proves that the message arrived,
  nothing more.
- **Parameter names** follow the Python project. The SDK uses other names for
  some, and says that only their order seems to matter.
- **The chlorinator** has a command of its own (`SetCHLOREnable`, type 121) in both
  the Python project and the SDK. The Python project calls its second parameter
  `Enabled` with the alias `Data`; the SDK calls it `data`. The plugin follows the
  Python project, and only sends "off".
- **Themes** are called groups: `RunGroupCmd`, type 317, with `GroupID` and `Data`.
  Only the SDK reads what is inside one. The names of the parameters in there are
  an assumption, so anything else makes a theme off only. Nobody has written down
  whether "off" turns off everything in it.
- **Spillover** is `SetUISpilloverCmd`, type 311, in both, with `Speed` in the
  Python project and `data` in the SDK. The SDK warns that a valve can be plumbed in
  reverse. The plugin only sends speed 0.
- **Pump states** 3, 4, 5, 6, 8 and 11 come from the Python project. The plugin takes
  them for a pump that is stopping, cooling a heater down or kept on by the
  controller, and doesn't repeat "off" then.
- **These are guesses:** how long to wait before a message is sent again
  (`RESEND_MS`), all other time limits, that message numbers start again after the
  highest one, that an unchanged checksum means unchanged equipment, and that
  Hayward and the controller report on, off and set temperatures alike.
