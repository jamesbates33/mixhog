# Contributing

Thanks for looking. MixHog is a one-person project made in spare time, so please be patient with replies.

## Bugs and ideas

- **Bugs:** open a GitHub issue. Say whether it's the web app or the plugin, your browser or DAW and OS, what you did, what you expected, and what happened. A screenshot helps a lot.
- **Ideas and questions:** the [Discord](https://discord.gg/X7Xr9yFtqZ) is the quickest place.
- **Security problems:** please don't open a public issue. Email mail@mixhog.app instead.

## Pull requests

Small, focused PRs are the easiest to review. For anything bigger, open an issue first so we can agree on the approach before you put time in.

A few things that keep the project working:

- **The site and the plugin share their analysis code.** `bands.js`, `report.js`, `live.js`, `analysis-worker.js` and `app.css` in `prod-files/assets/` are bundled into the plugin at build time. Put shared logic there, never copy it into `plugin/ui/plugin.js`, so both always show the same numbers.
- **No build step for the web app.** Plain PHP, plain JavaScript and CSS. Please don't add a bundler or framework.
- **Bump the `?v=` numbers** in `prod-files/index.php` when you change site JS or CSS.
- **Database changes** go in a new `migrations/NNN_name.sql` and are mirrored in `schema.sql`.
- **Local storage mode** (`local-store.js`) answers the same API calls from the browser. A new server action needs a local twin there.
- **Genre target ids** in `bands.js` must not change, since saved settings use them. Improving a curve is very welcome: say what you measured it from.
- Keep the plugin's `PLUGIN_MANUFACTURER_CODE`, `PLUGIN_CODE` and the installer's `AppId` as they are. Changing them breaks existing DAW sessions.

## Licence

MixHog is licensed under the AGPLv3. By sending a pull request you agree that your contribution is licensed under the same terms. The MixHog name and logo are separate: see [TRADEMARK.md](TRADEMARK.md).
