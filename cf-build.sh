#!/usr/bin/env bash
# Cloudflare Workers Builds. Copies the site into dist/ (no build step needed).
# main = the real site. Any other branch = private preview: noindex and no GA4/GTM hits.
set -euo pipefail
rm -rf dist && mkdir dist
tar --exclude=./dist --exclude=./.git --exclude=./README.md --exclude=./checkout-worker \
    --exclude=./cf-build.sh --exclude=./wrangler.jsonc --exclude=./.gitignore --exclude='*.DS_Store' -cf - . | tar -xf - -C dist
BRANCH="${WORKERS_CI_BRANCH:-main}"
if [ "$BRANCH" != "main" ]; then
  printf '/*\n  X-Robots-Tag: noindex, nofollow\n' >> dist/_headers
  printf 'User-agent: *\nDisallow: /\n' > dist/robots.txt
  grep -rl --include='*.html' --include='*.js' -e 'G-1E3CJC6ZQD' -e 'GTM-WWQ6LX2S' -e '1185814813951469' dist | xargs -r sed -i -e 's/G-1E3CJC6ZQD/G-PREVIEW0000/g' -e 's/GTM-WWQ6LX2S/GTM-PREVIEW/g' -e 's/1185814813951469/0000000000000000/g'
  sed -i 's#<head>#<head>\n  <meta name="robots" content="noindex, nofollow">#' dist/*.html
  echo "built preview for $BRANCH"
else
  echo "built production"
fi
