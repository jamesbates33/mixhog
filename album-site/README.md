# Album site (jambi.co.uk)

A small listener page for one album, separate from the MixHog app. It copies MixHog's **featured project**
(Settings → This project → *Show on jambi.co.uk*) when you click **Sync** in its admin panel, and lets you choose
what listeners see. It needs PHP 8 and nothing else: no database.

| File | What it does |
|---|---|
| `index.php` | The player: cover, note, track list, waveform seek bar, real-time EQ, gapless playback, downloads |
| `admin.php` + `album-assets/admin.js` | Admin panel: set the password, connect to MixHog, Sync, listener settings |
| `album-api.php` | The admin panel's actions (login, settings, `sync_start` → `sync_file` per file → `sync_finish`) |
| `play.php` | Streams audio (with Range support), downloads and the cover. Hidden tracks are never served |
| `album-lib.php` | Shared helpers: data folder, JSON files, login, talking to MixHog |

## Data

Everything lives in a data folder **outside the web root**: `../jambi-album` next to `public_html`, made on
first use. If that can't be created it falls back to `album-data/` with a deny-all `.htaccess`. An optional
`album-config.php` (not in git) can return `['data_dir' => '/some/path']`.

`admin.json` (password hash), `link.json` (MixHog site + album key), `album.json` (the synced album),
`settings.json` (what listeners see), `files/` (audio named `t<id>-v<version>.<ext>`, and the cover).

## Setting it up

1. Upload the files to the web root. They don't touch anything else there.
2. Open `/admin.php`. The first visit makes `SETUP-CODE.txt` in the data folder: read it in cPanel's File
   Manager, enter it, and choose a password.
3. On MixHog, open the album, then Settings → This project: **Show on jambi.co.uk**, then **Make album key**.
   Paste the key into the admin panel and click **Connect**.
4. Click **Sync now**. Only new or changed files are copied, one request per file, so shared-hosting time
   limits don't matter. Files nothing uses any more are deleted at the end.

The album project must keep its audio **in the cloud** on MixHog: tracks stored only in a browser can't be
copied, and the admin panel says which ones.

## The album key

`MIXHOGALBUM1.<base64url of the MixHog address>.<48 hex>`. Read-only, reaches only the featured project, and
only its SHA-256 is stored on MixHog (`api/album_sync.php`). Making a new key stops the old one working.

## Testing locally

```
php -S 127.0.0.1:8793      # in this folder, with album-config.php pointing data_dir at a scratch folder
```
and a local MixHog on another port as the source.
