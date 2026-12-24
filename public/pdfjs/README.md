# pdf.js

Библиотека Mozilla для чтения PDF, пакет pdfjs-dist 4.10.38, сборка legacy, лицензия
Apache 2.0 (файл LICENSE рядом). Файлы взяты из npm без изменений.

- pdf.min.mjs, sha256 44ec6f011027ee77791386b66c14876a5fc29e20bf0433c07c6726fff7212b72
- pdf.worker.min.mjs, sha256 bd88805178a26c729db8c0107a5b630cb900ec070f4d8c7529a3e45530afd41d

Лежит здесь, а не в package.json, потому что нужна только на экране выписки и
только в браузере. Так сборка в Docker не тянет 37 МБ пакета, а политика
безопасности сайта (script-src и worker-src 'self') пропускает файлы своего сервера.
Подключает lib/statement/pdf.ts, выполнение кода из PDF выключено.
