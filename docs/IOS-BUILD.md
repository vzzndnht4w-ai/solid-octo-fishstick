# «Мы»: предпросмотр iOS и подготовка к App Store

Это исходники нативного контейнера, **не готовый релиз для App Store**. Он
содержит экран отдельных аккаунтов и ресурсы приложения внутри пакета,
не подгружает существующую PWA как сайт и не включает прежний локальный
журнал или его режим выбора профилей. Для iOS установлен минимум 17.0.

## Собрать предпросмотр

На macOS нужен Node.js 22 или новее и Xcode 26.3 (iOS SDK 26.2, SPM).
Capacitor 8.7.1 зафиксирован в `mobile/package-lock.json` и `Package.swift`.
Путь для macOS GitHub Runner указан в `ios-preview.yml`. В Xcode выберите
схему App и симулятор iPhone. Без конфигурации сервера сборка намеренно
показывает сообщение о неподключённой версии: ввода данных и запросов нет.

```sh
cd mobile
npm ci --ignore-scripts
npm test
npm run sync:ios
npm run open:ios
# Или unsigned сборка для симулятора:
xcodebuild -project ios/App/App.xcodeproj -scheme App \
  -configuration Debug -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath "${TMPDIR:-/tmp}/we-ios" CODE_SIGNING_ALLOWED=NO build
```

### Неподписанный архив для iPhone

В том же каталоге `mobile` после установки зависимостей:

```sh
python3 scripts/build-ios.py unsigned --output "${TMPDIR:-/tmp}/we-ios-device-new"
```

Команда собирает Release для `generic/platform=iOS` и проверяет, что
`WeMoney.xcarchive` содержит приложение для iPhoneOS с архитектурой arm64,
а не arm64-симулятор. Этот архив нельзя устанавливать на iPhone или
загружать в TestFlight. В нём нет подписи, профиля или настроенного Supabase.

Workflow **iOS preview and device archive** на macOS сохраняет
`we-money-ios-simulator` и `we-money-ios-device-unsigned` на 7 дней. Он
работает с временным Bundle ID и без Apple credentials. На Linux доступны
`npm test`, `npm run sync:ios` и
`python3 -m unittest discover -s scripts -p 'test_*.py'` с вымышленными
профилями. Xcode, проверка фактического архива, подпись и IPA требуют macOS.

## Настроенный внутренний пилот

Перед `npm run sync:ios` передайте три переменные в настроенном окружении
сборки; здесь используются вымышленные значения:

```sh
export WE_IOS_SUPABASE_URL=https://api.example.test
export WE_IOS_SUPABASE_PUBLISHABLE_KEY=sb_publishable_example
export WE_IOS_AUTH_CONFIRM_URL=https://app.example.test/email-confirmed
```

Используйте **отдельный** Supabase-проект, созданный для теста продукта
или его будущего размещения, а не базу личного журнала. Добавьте конкретный
HTTPS-адрес подтверждения в разрешённый список Auth и предоставьте страницу
подтверждения на нём. Пользователь открывает письмо в браузере телефона
и затем входит в приложение паролем; универсальные ссылки пока не настроены.
Для SMS нужен отдельный провайдер и подтверждение номера. Обычным пользователям
не нужно вводить URL или ключ в приложении и нельзя переключить проект.

В бинарник попадают URL и **публичный** publishable-ключ: они не секреты
и не заменяют проверку доступа на сервере. Не добавляйте service_role,
SMTP/SMS, ключи подписи, реальные данные или содержимое сгенерированных
`www/` и `ios/App/App/public/` в Git. Проверяйте правильную версию схемы
на новом проекте, доставку писем и SMS, изоляцию двух пар и возврат
к тому же аккаунту после перезапуска на двух устройствах.

## Подписанный IPA на Mac владельца

Нужны Xcode с iOS SDK 26 или новее, Node.js 22+, Python 3 и действующее
участие в Apple Developer Program. Выполните эти шаги в аккаунте владельца
или с выданными им правами:

1. Зарегистрируйте **явный App ID**, например идентификатор вашего домена,
   и создайте запись приложения в App Store Connect с тем же Bundle ID.
   `com.wemoney.preview` не подходит. Для создания записи достаточно роли
   Account Holder, Admin или App Manager.
2. Установите в Keychain действующий сертификат **Apple Distribution**
   вместе с приватным ключом. Установите в Xcode профиль **App Store Connect**
   для того же App ID, Team и сертификата. Создать такой профиль вручную
   может Account Holder или Admin. Для установки IPA напрямую вместо
   TestFlight нужен профиль **Ad Hoc** с зарегистрированным iPhone.
3. Подставьте ваши Bundle ID, Team ID, версию, ещё не использованный номер
   сборки и путь к профилю. Три переменные Supabase из раздела выше должны
   указывать на выбранный пилотный проект. Это только упаковка конфигурации:
   сборка не применяет SQL и не меняет сервер.

```sh
cd mobile
npm ci --ignore-scripts
export WE_IOS_BUNDLE_ID=org.example.wemoney
export WE_IOS_TEAM_ID=ABCDE12345
export WE_IOS_VERSION=1.0.0
export WE_IOS_BUILD_NUMBER=1
export WE_IOS_SIGNING_PROFILE="$HOME/Downloads/WeMoney_AppStore.mobileprovision"
python3 scripts/build-ios.py signed --method app-store-connect --output "$HOME/Downloads/we-ios-signed-1"
```

Каталог должен быть новым. При успехе в нём появятся подписанные
`WeMoney.xcarchive` и `WeMoney.ipa`. Скрипт проверяет точный Bundle ID,
профиль, сертификат, подпись и устройство в архиве и экспортированном IPA.
Он всегда использует `destination=export`, не включает автоматическое
обновление профилей и ничего не загружает в Apple. Не переносите пароль,
приватный ключ, профиль или подписанные артефакты в Git либо обычный CI.

Для прямой установки смените профиль на Ad Hoc и укажите
`--method release-testing` и новый каталог. Такой IPA предназначен только
для устройств, уже внесённых в профиль. IPA с профилем App Store Connect
не устанавливается вручную как Ad Hoc-сборка.

## Внутренний TestFlight

1. На Mac владельца откройте **подписанный** архив
   `open -a Xcode "$HOME/Downloads/we-ios-signed-1/WeMoney.xcarchive"`.
   В Xcode Organizer выберите архив → **Distribute App** →
   **TestFlight Internal Only**. Проверьте Bundle ID и номер сборки перед
   подтверждением загрузки. Загрузить может Account Holder, Admin, App
   Manager или Developer с доступом к приложению. Из CI загрузки нет.
2. После обработки откройте **App Store Connect → приложение → TestFlight**.
   Ответьте на вопросы экспортного контроля, если Apple их покажет.
   Создайте внутреннюю группу, добавьте сборку и пригласите пользователей
   вашей команды с доступом к приложению.
3. На iPhone установите **TestFlight**, примите приглашение и установите
   «Мы». Для внутреннего теста не нужен список UDID телефонов, публичный
   релиз или отправка на App Review. Build с пометкой Internal Only нельзя
   использовать для публичного релиза или внешнего тестирования.

Для проверки на реальном iPhone прогоните подтверждение почты, повторный
вход, разделение личного и совместного журнала, плохую сеть и VoiceOver.
До внешних тестеров и App Store ещё нужны проверка правил Apple, политика
приватности, App Privacy, сроки хранения и полноценное удаление аккаунта.

Официальные источники: [архивы Xcode](https://developer.apple.com/documentation/xcode/creating-an-archive-of-your-app),
[App Store Connect profile](https://developer.apple.com/help/account/provisioning-profiles/create-an-app-store-provisioning-profile/),
[Ad Hoc profile](https://developer.apple.com/help/account/provisioning-profiles/create-an-ad-hoc-provisioning-profile/),
[загрузка сборок](https://developer.apple.com/help/app-store-connect/manage-builds/upload-builds/),
[внутренние тестеры](https://developer.apple.com/help/app-store-connect/test-a-beta-version/add-internal-testers/),
[вариант TestFlight Internal Only](https://developer.apple.com/tutorials/develop-in-swift/test-your-beta-app),
[текущие требования к SDK](https://developer.apple.com/support/upcoming-requirements/).
