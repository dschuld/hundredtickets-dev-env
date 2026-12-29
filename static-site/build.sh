#!/bin/bash
#
# Turns a backup of the blog into a static site.
#
# ./build.sh <dump.sql|dump.sql.gz> <uploads folder> <output folder>
#
# See README.md for the requirements and the settings.
set -euo pipefail

DUMP=$(realpath "$1"); UPLOADS=$(realpath "$2"); OUT=$(realpath -m "$3")
HERE=$(cd "$(dirname "$0")" && pwd)
REPOS=${REPOS:-$HERE/../..}
WORK=${WORK:-$HERE/work}
PORT=${PORT:-8085}
DB_NAME=${DB_NAME:-hundredtickets_export}; DB_USER=${DB_USER:-wp}; DB_PASSWORD=${DB_PASSWORD:-wp}; DB_HOST=${DB_HOST:-localhost}
THEME=twentythirteen-hundredtickets
SITE=$WORK/wordpress
URL=http://localhost:$PORT

mkdir -p "$WORK"
[ -f "$WORK/wp-cli.phar" ] || curl -sfL -o "$WORK/wp-cli.phar" https://github.com/wp-cli/wp-cli/releases/download/v2.12.0/wp-cli-2.12.0.phar
wp() { php -d error_reporting=8181 -d display_errors=stderr "$WORK/wp-cli.phar" --allow-root --path="$SITE" "$@"; }

echo "== WordPress"
[ -f "$SITE/wp-includes/version.php" ] || wp core download --version=6.8.3 --skip-content
mkdir -p "$SITE/wp-content/themes" "$SITE/wp-content/mu-plugins"

echo "== Database"
export MYSQL_PWD=$DB_PASSWORD
SQL=(mysql -h "$DB_HOST" -u "$DB_USER")
"${SQL[@]}" -e "DROP DATABASE IF EXISTS $DB_NAME; CREATE DATABASE $DB_NAME CHARACTER SET utf8mb4"
case "$DUMP" in *.gz) gunzip -c "$DUMP";; *) cat "$DUMP";; esac \
    | grep -vaE '^(CREATE DATABASE|USE) ' | "${SQL[@]}" --default-character-set=utf8mb4 "$DB_NAME"
# The table prefix can be different from "wp_"
OPTIONS=$("${SQL[@]}" -N -e "SELECT table_name FROM information_schema.columns WHERE table_schema='$DB_NAME' AND column_name='option_name' ORDER BY LENGTH(table_name) LIMIT 1")
[ -n "$OPTIONS" ] || { echo "The dump contains no WordPress tables" >&2; exit 1; }
rm -f "$SITE/wp-config.php"
wp config create --dbname="$DB_NAME" --dbuser="$DB_USER" --dbpass="$DB_PASSWORD" --dbhost="$DB_HOST" \
    --dbprefix="${OPTIONS%options}" --skip-check --extra-php <<PHP
define('WP_HOME', '$URL');
define('WP_SITEURL', '$URL');
define('DISABLE_WP_CRON', true);
define('WP_HTTP_BLOCK_EXTERNAL', true);
define('WP_DEBUG_DISPLAY', false);
define('HUNDREDTICKETS_GOOGLE_MAPS_KEY', (string) getenv('GOOGLE_MAPS_KEY'));
PHP

echo "== Theme and map"
(cd "$REPOS/hundredtickets/src" && { [ -d node_modules ] || npm install --silent; } && npm run --silent build)
rm -rf "$SITE/wp-content/themes/$THEME"
mkdir -p "$SITE/wp-content/themes/$THEME"
cp -r "$REPOS/$THEME"/{*.php,style.css,js} "$SITE/wp-content/themes/$THEME/"
cp -r "$REPOS"/hundredtickets/dist/{all.js,tripOptions.json,mapStyle.json,data,icons} "$SITE/wp-content/themes/$THEME/js/"
cp "$REPOS/hundredtickets/dist/maps-style.css" "$SITE/wp-content/themes/$THEME/"
cp "$HERE/mu-plugin.php" "$SITE/wp-content/mu-plugins/static-export.php"
[ -d "$SITE/wp-content/themes/twentythirteen" ] || wp theme install twentythirteen
rm -rf "$SITE/wp-content/uploads"; ln -s "$UPLOADS" "$SITE/wp-content/uploads"

echo "== Update the old database"
wp core update-db
[ "$(wp option get stylesheet)" = "$THEME" ] || wp theme activate "$THEME"
wp rewrite flush
wp eval-file "$HERE/dump-content.php" > "$WORK/content.json"

echo "== Export"
PHP_CLI_SERVER_WORKERS=8 php -d error_reporting=8181 "$WORK/wp-cli.phar" --allow-root --path="$SITE" server --port="$PORT" > "$WORK/server.log" 2>&1 &
SERVER=$!
trap 'pkill -P $SERVER 2>/dev/null; kill $SERVER 2>/dev/null || true' EXIT
for _ in $(seq 30); do curl -sf -o /dev/null "$URL/" && break; sleep 1; done
[ -d "$HERE/node_modules" ] || (cd "$HERE" && npm install --silent)
THEME_DIR="$SITE/wp-content/themes/$THEME" node "$HERE/export.js" "$URL" "$WORK/content.json" "$OUT"
echo "Done: $OUT (details in $OUT-report.json)"
