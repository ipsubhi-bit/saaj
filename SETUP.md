# Setting up Saaj

The apps connect to your server at https://saaj.ekrita-relay.workers.dev. You can also use Saaj in any browser there.

## 1. The server
It is already online in your Cloudflare account. After changing the code, publish it again with `npm run build && npx wrangler deploy`. If you added a file under `migrations`, first run `npx wrangler d1 migrations apply saaj --remote`.

## 2. Turn on full YouTube search
Create a key with "YouTube Data API v3" switched on at console.cloud.google.com, then run
`npx wrangler secret put YOUTUBE_API_KEY` and paste it when asked.
SoundCloud works from pasted links. Its API terms do not allow mixing with YouTube without SoundCloud's permission, so add its keys only once you have that.

## 3. Windows
Run `Saaj-Setup-0.1.1.exe`, or `Saaj-Portable-0.1.1.exe` to use it without installing.
The files are not signed, so Windows may warn before opening them.
Build again: `cd desktop && npm install && npm run dist`

## 4. Android and Android Auto
Copy `Saaj-Android-0.1.1.apk` to the phone and open it.
For Android Auto with an app from outside the Play Store: open Android Auto's settings, tap Version ten times or so to unlock developer settings, then turn on Unknown sources there.
Build again: `cd android && ./gradlew assembleRelease`

## 5. iPhone, iPhone Duo and CarPlay
Needs a Mac with Xcode 27.1 or later.
1. Open `ios/Saaj.xcodeproj`. Under Signing & Capabilities choose your team and, if asked, a bundle identifier of your own
2. Press Run
3. Add songs in Saaj under Library, My files, or copy them into the Saaj folder in the Files app
CarPlay works in the simulator straight away. For a real car, request the CarPlay audio entitlement from Apple. Once granted, set `CODE_SIGN_ENTITLEMENTS` to `CarPlay.entitlements` for all SDKs.

## What plays where
| | On screen | Background and lock screen | Car |
|---|---|---|---|
| Your own files | Yes | Yes | Yes |
| YouTube | Yes | No, YouTube does not allow it | No |
| SoundCloud | Yes | No | No |

While an iPhone is locked, Saaj plays on by itself and updates your other devices when you next open it. Other devices cannot control it until then.
