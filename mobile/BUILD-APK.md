# Build an Android APK

1. Install Node.js and Android Studio.
2. Open a terminal in this `mobile` folder.
3. Run `npm install`.
4. Run `npm run cap:init` (adds the `android` folder).
5. Run `npm run cap:sync`.
6. Run `npm run cap:open` to open Android Studio.
7. In Android Studio, choose Build > Build Bundle(s) / APK(s) > Build APK(s).
8. Find the APK in `android/app/build/outputs/apk/debug/`.

Notes:
- The web assets live in `www/`. Update them before running `cap:sync`.
- The app id is `com.sitetrackerpro.fieldcapture`. Change it in `capacitor.config.ts` if needed.