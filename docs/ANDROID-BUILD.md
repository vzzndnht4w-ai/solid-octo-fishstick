# «Мы»: предпросмотр Android

Это Android-приложение на Capacitor 8.7.1 с тем же встроенным экраном
отдельных аккаунтов, что и [iOS-предпросмотр](IOS-BUILD.md).
Оно **не содержит прежний локальный журнал** и не открывает его по ссылке.
Без конфигурации сервера сборка намеренно показывает сообщение о
неподключённой версии и не обращается к базе.

## Воспроизводимая отладочная сборка

Нужны Node.js 22+, JDK 21, Android SDK Platform 36 (rev. 2), SDK Build
Tools 35.0.0 и `ANDROID_HOME`, указывающий на SDK. Пакеты SDK можно
установить в Android Studio 2025.2.1 или новее. Используются точные
Capacitor 8.7.1, Android Gradle Plugin 8.13.0 и Gradle 8.14.3. Wrapper
проверяет SHA-256 дистрибутива. Публичный App ID пока временный:
`com.wemoney.preview`. Android-модуль поддерживает API 24+; используйте
актуальный Android System WebView (текущий JavaScript требует современный
движок). Целевой SDK — Android 16 (API 36).

```sh
cd mobile
npm ci --ignore-scripts
npm test
npm run sync:android
cd android
./gradlew --no-daemon :app:assembleDebug
"$ANDROID_HOME/build-tools/35.0.0/apksigner" verify --verbose \
  app/build/outputs/apk/debug/app-debug.apk
```

Debug APK создаётся в
`mobile/android/app/build/outputs/apk/debug/app-debug.apk` и подписан
автоматическим **отладочным** ключом, не ключом публикации. Установить
на свой тестовый телефон с согласия владельца устройства:
`adb install app/build/outputs/apk/debug/app-debug.apk`, затем открыть
«Мы». Для просмотра в Android Studio можно запустить
`npm run open:android` из `mobile`.

GitHub Actions `Android debug preview` запускается вручную или при
изменениях Android/мобильных файлов в PR. Он проверяет используемый SDK,
собирает и проверяет подпись APK без подключения к реальной базе.
При успешном проходе APK будет в **Artifacts → we-money-android-debug-preview**
выбранного запуска в течение 7 дней. Это артефакт для тестирования,
не публикация в Play Console.

## Настроенный внутренний пилот

Оба нативных контейнера используют один генератор веб-бандла. Перед
`npm run sync:android` задаются те же три переменные, что и в
[инструкции iOS](IOS-BUILD.md): `WE_IOS_SUPABASE_URL`,
`WE_IOS_SUPABASE_PUBLISHABLE_KEY` и `WE_IOS_AUTH_CONFIRM_URL`.
Название переменных историческое, они относятся к общему мобильному бандлу.
Нужен **отдельный** стенд с тестовыми записями, не личная база.
В Git не добавляются конфигурации, ключи подписи и сгенерированные ресурсы.
В Android-предпросмотре запрещён открытый HTTP, не включены системные
копии данных и нет подключения к Firebase или сторонней аналитике.

## Перед Google Play

- Проверить HTTPS-доступ к стенду, вход и восстановление доступа, две
  независимые пары, изоляцию и восстановление данных. Проверить реальные
  телефоны, TalkBack, системные отступы, возврат, слабую сеть и работу
  актуального WebView.
- Определить постоянный ID приложения и версию, закрепить права на
  название/иконку, подготовить политику приватности, Data safety, экспорт
  и удаление аккаунта и связанных данных.
- Подготовить подписанный Android App Bundle (AAB), собственный аккаунт
  разработчика и внутренний/закрытый тест в Play Console. Debug APK
  не заменяет AAB и не является товарной сборкой.

Источники: [Capacitor Android v8](https://capacitorjs.com/docs/v8/android),
[AGP 8.13](https://developer.android.com/build/releases/agp-8-13-0-release-notes),
[требования Google Play к target API](https://developer.android.com/google/play/requirements/target-sdk),
[Android App Bundle](https://developer.android.com/guide/app-bundle),
[правила резервных копий Android](https://developer.android.com/identity/data/autobackup),
[контрольные суммы Gradle](https://gradle.org/release-checksums/).
