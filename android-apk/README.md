# Ads হিসাব ম্যানেজার Pro — Android APK গাইড

এই প্রজেক্টটি সরাসরি **`https://adsmanagerbd.onrender.com/`** লোড করে হুবহু (100% same to same) Android APK হিসেবে চালানোর জন্য প্রস্তুত করা হয়েছে। Render-এ সাইট আপডেট হলে APK-ও অটোমেটিক আপডেট হবে।

## APK বানানোর ৩টি সবচেয়ে সহজ উপায়

### ১. GitHub Actions দিয়ে ফ্রি Auto-APK (কোনো সফটওয়্যার লাগবে না)
1. এই পুরো কোড আপনার GitHub রিপোজিটরিতে push করুন।
2. GitHub-এ **Actions** ট্যাবে যান → **Build Android APK** সিলেক্ট করুন → **Run workflow** ক্লিক করুন (প্রথম push-এই অটোমেটিক রান হবে)।
3. বিল্ড শেষ হলে **Artifacts** সেকশন থেকে **`Ads-Hisab-Manager-Pro-APK`** জিপ ডাউনলোড করে ভেতরের **`Ads-Hisab-Manager-Pro.apk`** ফোনে ইনস্টল করুন।

### ২. PWABuilder দিয়ে ২ মিনিটে Play Store-রেডি APK / AAB
এই প্রজেক্টের `public/manifest.json` এবং PNG আইকনগুলো (`192x192`, `512x512`, `maskable 512x512`) এখন সম্পূর্ণ APK-রেডি করা আছে।
1. আপডেটটি Render (`adsmanagerbd.onrender.com`)-এ ডিপ্লয় করুন।
2. [pwabuilder.com](https://www.pwabuilder.com/)-এ গিয়ে `https://adsmanagerbd.onrender.com` লিখুন।
3. **Package for stores → Android → Generate Package** ক্লিক করে Signed `.apk` ও `.aab` ডাউনলোড করুন।

### ৩. Android Studio / লোকাল Gradle দিয়ে বিল্ড
```bash
cd android-apk
gradle assembleDebug
```
আউটপুট ফাইল: `android-apk/app/build/outputs/apk/debug/app-debug.apk`
