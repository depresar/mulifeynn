#!/usr/bin/env bash
# Собирает готовый сайт для Yandex Object Storage в папку dist/ (корень бакета mulifeyn.shop)
set -euo pipefail
cd "$(dirname "$0")"
rm -rf dist && mkdir -p dist
cp -r site/img site/video dist/
cp site/favicon.svg site/favicon-32.png site/apple-touch-icon.png site/favicon.ico site/robots.txt site/sitemap.xml dist/
{
  echo '<!doctype html><html lang="ru"><head><meta charset="utf-8">'
  echo '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">'
  cat site/index.html
} > dist/index.html
