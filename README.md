# mulifeyn

Сайт бренда фарфоровых украшений ручной работы **mulifeyn**. Макет для заказчицы.

- `site/` — сайт: `index.html`, `products.js` (товары и контакты), `img/`, `video/`, `admin/` (админка, см. ADMIN.md)
- `brand/` — логотип: оригинал и векторный SVG (чёрный/белый)
- `brief/` — бриф и ответы заказчицы
- `references/` — референсы

## Хостинг: mulifeyn.shop (Yandex Cloud)
Как у okutanoceramics.ru: сайт лежит в Yandex Object Storage (бакет `mulifeyn.shop`, www — бакет-редирект),
HTTPS — сертификат Let's Encrypt из Certificate Manager, DNS — Yandex Cloud DNS.

Деплой автоматический: каждый push в `main` с изменениями в `site/` запускает
`.github/workflows/deploy-yandex.yml` → `build-dist.sh` собирает `dist/` → `aws s3 sync` в бакет.
Ключи — в секретах репозитория `YC_KEY_ID` и `YC_SECRET_KEY` (статический ключ сервисного аккаунта с ролью `storage.editor`).

Настройка один раз:
1. Object Storage → бакет `mulifeyn.shop`, публичный доступ на чтение объектов. Веб-сайт → Хостинг: главная `index.html`, ошибка `index.html`.
2. Бакет `www.mulifeyn.shop` → Веб-сайт → Редирект на `mulifeyn.shop`, протокол HTTPS.
3. Cloud DNS → публичная зона `mulifeyn.shop.`: ANAME `mulifeyn.shop.` → `mulifeyn.shop.website.yandexcloud.net`, CNAME `www` → `www.mulifeyn.shop.website.yandexcloud.net`.
4. У регистратора домена — NS-серверы `ns1.yandexcloud.net` и `ns2.yandexcloud.net`.
5. Certificate Manager → сертификат Let's Encrypt для `mulifeyn.shop` и `www.mulifeyn.shop` (проверка через DNS).
   Затем в обоих бакетах → HTTPS → выбрать этот сертификат.
6. GitHub → Settings → Secrets and variables → Actions → `YC_KEY_ID`, `YC_SECRET_KEY`. Потом Actions → Deploy to Yandex Object Storage → Run workflow.

GitHub Pages (`depresar.github.io/mulifeynn`) остаётся как запасная копия; на страницах стоит canonical на mulifeyn.shop.
