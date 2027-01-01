<div align="center">

# 🤖 v2rayNplus Bot

### ربات پشتیبانی و مدیریت گروه تلگرام روی Cloudflare Worker

[![Telegram](https://img.shields.io/badge/Telegram-@v2rayNplus_bot-blue?logo=telegram)](https://t.me/v2rayNplus_bot)
[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-orange?logo=cloudflare)](https://workers.cloudflare.com/)

</div>

## ✨ قابلیت‌ها

### 💬 پشتیبانی خصوصی
- دریافت پیام کاربران در پیوی و فوروارد فوری برای ادمین
- جواب دادن ادمین به کاربر با ریپلای روی پیام فورواردشده در چت ربات

### 👥 مدیریت گروه
- خوش‌آمدگویی عضو جدید (قابل خاموش/روشن با `/welcome on|off` یا «خوش‌آمد روشن/خاموش»)
- اخطار با ریپلای روی پیام کاربر: «گلب من مراعات کن» ← «گلب من سری بعد با تیپا پرت میشی بیرون» ← اخراج در اخطار سوم
- دستورها: `/warn`، `/kick`، `/ban`، `/unban`، `/info`، `/reload`، `/mute`، `/unmute`، `/unwarn`، `/del`
- معادل فارسی دستورها: اخطار، بن و اخراج

### 🔒 پنل قفل‌ها و نگهبانی
با دستور `/panel` (دکمه‌ای):
- قفل لینک، فوروارد، ربات، ویدیو، ویس، عکس، استیکر/گیف، منشن/یوزرنیم و متن طولانی (پیش‌فرض: لینک، فوروارد و ربات قفلن)
- ضداسپم: ۶ پیام در ۸ ثانیه ← حذف پیام و میوت ۱۵ دقیقه («لال»)
- کلمه‌های ممنوعه با `/addword` و `/delword`
- `/setrules` و `/rules` برای قوانین گروه
- `/setwelcome` برای متن خوش‌آمدگویی

## ⚙️ اجرا

- روی **Cloudflare Worker** با وبهوک تلگرام؛ بدون سرور و بدون تأخیر
- شمارش اخطارها و تنظیمات گروه در **Cloudflare KV**
- سورس Worker: [`worker.mjs`](worker.mjs)
- سکرت‌ها: `BOT_TOKEN` و `WEBHOOK_SECRET` به‌صورت Secret و `ADMIN_ID` به‌صورت متغیر در Worker

## 📢 ارتباط

- کانال تلگرام: [@v2rayNplus](https://t.me/v2rayNplus)
- گروه تلگرام: [@V2RAYNPLUS_GP](https://t.me/V2RAYNPLUS_GP)
