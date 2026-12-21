# Ads হিসাব ম্যানেজার Pro — Android APK ও Play Store গাইড

এই প্রজেক্টটি সরাসরি **`https://adsmanagerbd.onrender.com/`** লোড করে হুবহু (100% same to same) Android APK হিসেবে চালানোর জন্য প্রস্তুত করা হয়েছে। Render-এ সাইট আপডেট হলে APK-ও অটোমেটিক আপডেট হবে।

## ১. Render স্লিপ বন্ধ রাখা (Auto Keep-Alive)
- **`.github/workflows/keep-alive.yml`** যুক্ত করা হয়েছে — এটি প্রতি ১০ মিনিটে `https://adsmanagerbd.onrender.com/api/health` পিং করে সার্ভার জাগিয়ে রাখতে সাহায্য করবে (কোনো এক্সটার্নাল অ্যাকাউন্ট লাগবে না)।
- আরও নির্ভরযোগ্য ৫ মিনিট ইন্টারভালের জন্য ফ্রি **[UptimeRobot](https://uptimerobot.com/)**-এ একটি HTTP(s) মনিটর (`https://adsmanagerbd.onrender.com/api/health`, Interval: 5 min) যোগ করতে পারেন।

## ২. ফোনে ব্যবহারের জন্য APK ডাউনলোড (কোনো Keystore ছাড়াই)
1. কোড **GitHub**-এ Push করুন।
2. **Actions → Build Android APK** রান শেষ হলে **Artifacts** থেকে **`Ads-Hisab-Manager-Pro-APK`** ডাউনলোড করে আনজিপ করুন।
3. ভেতরের **`Ads-Hisab-Manager-Pro.apk`** ফোনে ইনস্টল করুন।

## ৩. Signed Release APK ও Google Play Store `.aab` বানানো
1. নিজের কম্পিউটারে (Java থাকলে) একবার একটি স্থায়ী **Release Keystore** তৈরি করুন (ফাইলটি ও পাসওয়ার্ড নিরাপদ জায়গায় ব্যাকআপ রাখুন — ভবিষ্যতে প্রতিটি Play Store আপডেটে এটিই লাগবে):
   ```bash
   keytool -genkey -v -keystore release-keystore.jks -alias adsmanager -keyalg RSA -keysize 2048 -validity 10000
   ```
2. ফাইলটি Base64-এ কনভার্ট করুন:
   - **Windows PowerShell:** `[Convert]::ToBase64String([IO.File]::ReadAllBytes("release-keystore.jks")) | Set-Clipboard`
   - **Mac / Linux:** `base64 -w 0 release-keystore.jks` *(Mac-এ `-w 0` ছাড়া)*
3. GitHub রিপোজিটরিতে **Settings → Secrets and variables → Actions → New repository secret** থেকে নিচের ৪টি Secret যোগ করুন:
   - `KEYSTORE_BASE64` — Base64 টেক্সটটি
   - `KEYSTORE_PASSWORD` — Keystore পাসওয়ার্ড
   - `KEY_ALIAS` — `adsmanager`
   - `KEY_PASSWORD` — Key পাসওয়ার্ড
4. এরপর **Actions → Build Android APK → Run workflow** চাপলেই অটোমেটিক তৈরি হবে:
   - **`Ads-Hisab-Manager-Pro-Release-APK`** (সবার ফোনে সরাসরি ইনস্টলের জন্য Signed APK)
   - **`Ads-Hisab-Manager-Pro-PlayStore-AAB`** (Google Play Console-এ আপলোডের জন্য `.aab`)
