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

GitHub Actions `Android preview and release AAB` запускается вручную или при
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

## Собрать AAB для Google Play

Для нового Android-приложения Google Play требует **подписанный AAB** и
[target API 36](https://support.google.com/googleplay/android-developer/answer/11926878?hl=ru)
или выше. Текущий `targetSdk` — 36. AAB не устанавливается напрямую
как APK. Для выпуска Android используйте JDK 21, Node.js 22+ и Python 3.9+
в дополнение к SDK из раздела выше (команды для терминала macOS или Linux). Тестовые объявления и их SDK в
релиз не входят. R8/минификация не включены.

### Неподписанная проверка без реального сервера

Скачайте [официальный bundletool 1.18.3](https://github.com/google/bundletool/releases/tag/1.18.3).
Скрипт сверяет SHA-256 инструмента до запуска. В каталоге `mobile` после
`npm ci --ignore-scripts`:

```sh
python3 scripts/build-android.py unsigned \
  --bundletool "$HOME/Downloads/bundletool-all-1.18.3.jar" \
  --output "$HOME/Downloads/we-android-unsigned"
```

Команда запускает Gradle `:app:bundleRelease` и `bundletool validate`.
Она проверяет манифест, target API, отсутствие debug/test-only, рекламы
и нативных библиотек, затем выдаёт `WeMoney-unsigned.aab`. В нём временный
`com.wemoney.preview`, нет ключа подписи и настроенного Supabase. GitHub
Actions выдаёт такой же тип проверки как
`we-money-android-unsigned-release-aab` на 7 дней. Это не файл для загрузки
в Google Play.

### Подписанный экспорт на компьютере владельца

1. Создайте запись приложения в Play Console или откройте существующую.
   Выберите её постоянный `applicationId`, не `com.wemoney.preview`.
   Для обновления используйте тот же ID и увеличьте `versionCode`.
   Включите [Play App Signing](https://support.google.com/googleplay/android-developer/answer/9842756):
   локальный **upload key** подписывает AAB, а ключ Play подписывает APK,
   которые получат пользователи. Для уже зарегистрированного приложения
   используйте его существующий upload key.
2. Настройте три публичные переменные мобильного backend из раздела выше.
   Пароли вводите только в локальный терминал или менеджер секретов, не
   отправляйте их в чат и не сохраняйте в Git. Файл ключа храните вне репозитория.
3. Подставьте ваши ID, версию и данные локального ключа. Пример для Bash:

```bash
export WE_ANDROID_APPLICATION_ID=se.yourcompany.wemoney
export WE_ANDROID_VERSION_CODE=1
export WE_ANDROID_VERSION_NAME=1.0.0
export WE_ANDROID_UPLOAD_KEYSTORE="$HOME/.keys/wemoney-upload.jks"
export WE_ANDROID_UPLOAD_ALIAS=wemoney-upload
read -rsp 'Пароль хранилища: ' WE_ANDROID_UPLOAD_STORE_PASSWORD; echo
read -rsp 'Пароль ключа: ' WE_ANDROID_UPLOAD_KEY_PASSWORD; echo
export WE_ANDROID_UPLOAD_STORE_PASSWORD WE_ANDROID_UPLOAD_KEY_PASSWORD
python3 scripts/build-android.py signed \
  --bundletool "$HOME/Downloads/bundletool-all-1.18.3.jar" \
  --output "$HOME/Downloads/we-android-play-1"
unset WE_ANDROID_UPLOAD_STORE_PASSWORD WE_ANDROID_UPLOAD_KEY_PASSWORD
```

Скрипт проверяет ID, версию, полный публичный backend и отсутствие sample
ads, подписывает AAB локально и сверяет сертификат с выбранным ключом.
Успешный результат: **`WeMoney-play.aab`**, рядом ничего не загружается:
ни скрипт, ни CI не вызывают Play Console. Сверьте зарегистрированный
upload-сертификат в Play Console перед первой загрузкой или обновлением.

## Перед публикацией

- Начните с внутреннего теста в Play Console. На реальных Android проверьте
  вход и возврат из письма, возобновление сессии, раздельный доступ двух пар,
  слабую сеть, обновление, TalkBack и системную кнопку «Назад».
- Укажите политику приватности, заполните **Data safety** и реализуйте
  [удаление аккаунта и связанных данных](https://support.google.com/googleplay/android-developer/answer/13327111)
  с видимым путём в приложении и внешней страницей. Сборка сама эти
  требования не выполняет.
- Для личных аккаунтов разработчика, созданных после 13 ноября 2023 года,
  Google требует перед заявкой на production
  [закрытый тест: не менее 12 участников 14 дней подряд](https://support.google.com/googleplay/android-developer/answer/14151465).
  Внутренний тест это требование не заменяет.

Источники: [Capacitor Android v8](https://capacitorjs.com/docs/v8/android),
[AGP 8.13](https://developer.android.com/build/releases/agp-8-13-0-release-notes),
[сборка и подпись AAB из командной строки](https://developer.android.com/build/building-cmdline),
[версия и номер сборки](https://developer.android.com/studio/publish/versioning),
[bundletool](https://developer.android.com/tools/bundletool),
[поддержка 16 КБ](https://developer.android.com/guide/practices/page-sizes).
