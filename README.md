# hundredtickets-dev-env

Tools that turn a backup of hundredtickets.net into a static, read-only site.

- `static-site/`: the export, described below
- `Dockerfile`: the development environment of 2018. It is outdated and only kept for reference.

## Static export

`build.sh` starts a local WordPress with the old database, the [theme](https://github.com/dschuld/twentythirteen-hundredtickets) and the [map](https://github.com/dschuld/hundredtickets), and saves every page as a file. The result works on any web host at the root of a domain.

```
cd static-site
GOOGLE_MAPS_KEY=... MAPBOX_KEY=... ./build.sh dump.sql uploads output
node verify.js output screenshots
```

You need:
- the three repositories next to each other
- PHP 8 with mysqli, Node.js 20 or newer, and curl
- a MySQL or MariaDB server and a user who may create the database `hundredtickets_export`. Set `DB_USER`, `DB_PASSWORD` and `DB_HOST` if they are not `wp`, `wp` and `localhost`.
- the database dump and the folder `wp-content/uploads` of the old site
- for `verify.js`: Playwright with Chromium

`build.sh` lists broken links, missing images and old plugins in `output-report.json`. Set `EXPORT_PLUGINS` to use a plugin during the export, after copying it to `work/wordpress/wp-content/plugins`.

`node fetch-photos.js ../../hundredtickets/config/tripOptions.json ../../hundredtickets/data/photos.json` saves the current photos of the Flickr feeds. Run it once before the export.

### What replaces the server

| Old site | Static site |
| --- | --- |
| Post previews on the map from the WordPress REST API | `excerpts.json` |
| Places and routes from DynamoDB | `places.json`, `routes.json` |
| Photos from the Flickr feed | `photos.json` |
| Icons from Google Drive and `/assets` | files in the site |
| WordPress search | `search-index.json` and a script |
| Comment and newsletter forms | removed, existing comments stay |

### Keep out of this repository

The database dump contains private data (email addresses, password hashes). `.gitignore` excludes `*.sql`, `uploads` and `output*`. The Google Maps key is visible in the finished site, so restrict it to the site's domain in the Google Cloud console.
