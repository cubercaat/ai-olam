# AI Olam — Telegram bot + Mini App

Obunachilar Instagram nikini yozib, 3D shaharda bino quradi, yozma va ovozli chatda gaplashadi.
Bot orqali Telegram Stars ham sotiladi.

## Bepul serverga joylash (Render + Upstash)
1. **GitHub**: shu papkani private repo'ga yuklang. `.env` va tokenlar GitHub'ga **hech qachon** chiqmaydi (`.gitignore`).
2. **Upstash** (upstash.com) → Redis → Create Database → "REST API" bo'limidan `UPSTASH_REDIS_REST_URL` va `UPSTASH_REDIS_REST_TOKEN` ni oling.
   Render bepul serveri har qayta ishga tushganda diskni o'chiradi, ma'lumotlar shu yerda saqlanadi.
3. **Render** (render.com) → New → Web Service → GitHub repo → Free. **Environment** bo'limiga:
   `BOT_TOKEN`, `PUBLIC_URL` (https://ai-olam-xxxx.onrender.com), `OWNER_ID`, `ADMIN_IDS`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`.
4. **UptimeRobot** (uptimerobot.com) → har 5 daqiqada `https://…onrender.com/health` ni tekshirsin. Aks holda Render
   15 daqiqa jim tursa serverni uxlatib qo'yadi. Oyiga 750 soat bepul, bitta xizmat uchun 24/7 ga yetadi.
5. **BotFather**: `/setuserpic` → `branding/avatar-city.png`, `/setdescription` va description rasmi → `branding/banner-640x360.png`.

Cheklovlar: bepul Render sekin (0.1 CPU), ovozli xona va ko'p odam bilan qiynalishi mumkin.
Odam ko'paysa oyiga ~5$ lik VPS'ga o'tkazing (o'sha kod, `.env` bilan, `node server.js`).

## Ishga tushirish
Faqat Node.js 18+ kerak, `npm install` shart emas.

```bash
cp .env.example .env     # qiymatlarni to'ldiring
node server.js
```
Server HTTPS domen ortida turishi kerak (Nginx + Let's Encrypt, Railway, Render yoki VPS).
Ishga tushganda o'zi webhook, "Shahar" menyu tugmasi va /start buyrug'ini o'rnatadi.

Brauzerda sinash: `DEV=1 node server.js`, keyin `http://localhost:3000/?dev=1`
(`?dev=2`, `?dev=3` — boshqa test foydalanuvchilar). Production'da `DEV` qo'ymang.

## Shahar
- **19 520 joy**: 61 ta nomli ko'cha × 80 uchastka × 4 tomon, har 10 uchastkada ko'ndalang ko'cha
- Bino turlari: uy (4 uslub), ko'p qavatli uy, do'kon, supermarket, sartaroshxona, kafe, game club, ofis
- Biznes binolarda nomi peshlavhada yoziladi, bosilsa tavsifi va Instagram havolasi chiqadi
- Uzoqdagi binolar soddalashtirilgan ko'rinishda chiziladi, yaqindagilar to'liq. 10 ming bino telefonda ham sekinlashmaydi

## Narxlar (Telegram Stars)
| Nima | Narx |
|---|---|
| 1-qavat | bepul |
| 2–5-qavat | har biri 10 ⭐ (5 qavat = 40 ⭐) |
| 6–50-qavat | har biri 20 ⭐ (10 qavat = 140 ⭐, 50 qavat = 940 ⭐) |
| 2-, 3-, … bino | har biri +50 ⭐, soni cheklanmagan |
| Hovli | 30 ⭐ |

- **Hovli**: binoning yonidagi uchastka bo'sh bo'lsa, uni hovli qilib olish mumkin. Ichiga basseyn, favvora,
  bog', bolalar maydonchasi, shiypon, mashina, gulzor, mangal qo'yiladi (keyin xohlagancha o'zgartiriladi)
- **10+ qavat**: tomga reklama bayrog'i qo'yiladi. Egasi yozuv va havola yozadi, bino bosilganda havola ochiladi.
  Adminlar nomaqbul reklamani bino kartochkasidan o'chira oladi
- To'langan qavatlar saqlanadi: binoni pasaytirib, keyin qaytarib baland qilish bepul

## Bot egasi (`OWNER_ID`)
- Hamma narsa bepul: bino, qavat, hovli, reklama. Bino soni cheklanmagan, Instagram obunasi so'ralmaydi
- **Chorraha reklamalari**: Qurish oynasida "📢 Chorraha reklamasi" tugmasi. Xaritani kerakli chorrahaga surib,
  yozuv, pastki yozuv va havola kiritiladi, chorrahada ikki tomonlama katta reklama shiti paydo bo'ladi (30 tagacha)
- Egasi avtomatik admin hisoblanadi

## Maydon: yozma va ovozli chat
- **Yozma chat**: xabar yozgan odamning binosi tepasida pufakcha chiqadi
- **Ovozli xona** (Telegram guruh ovozli chatiga o'xshash): sahnada gapiradiganlar (standart 6 kishi), qolganlar tinglaydi.
  Tinglovchi "So'z so'rash" bosadi, admin sahnaga chiqaradi. `OPEN_STAGE=1` bo'lsa so'rovsiz chiqiladi
- **Adminlar** (`ADMIN_IDS`): odamni bosib 5 daqiqa / 30 daqiqa / 1 soat / 1 kunga ovozsiz qiladi (yozma va ovozli ikkalasida),
  sahnadan tushiradi, xabarni o'chiradi. Botda ham: `/mute ID DAQIQA`, `/unmute ID`, `/stats`, `/admin`

Ovoz to'g'ridan-to'g'ri qurilmalar orasida yuradi (WebRTC). Bu ~60 kishilik xona uchun yetadi.
Mobil internetda (Beeline, Ucell, Uzmobile) ulanish ishonchli bo'lishi uchun **TURN server** kerak:
o'z coturn serveringiz yoki Metered.ca kabi xizmat, `.env` ga `TURN_URL/USER/PASS` yoziladi.
Yuzlab tinglovchili xona kerak bo'lsa, LiveKit kabi media serverga o'tish kerak bo'ladi.

## Stars do'koni (bot)
1. Mijoz paketni tanlaydi (`STARS_PACKAGES`), kimga yuborishni yozadi (o'ziga yoki @username)
2. Kartaga to'laydi (`PAY_CARD`) va chek rasmini yuboradi
3. Chek admin chatiga keladi: **✅ Tasdiqlash** yoki **❌ Rad etish**
4. Tasdiqlansa Stars yuboriladi:
   - `STARS_PROVIDER=manual` — admin Fragment orqali yuboradi va "Qo'lda yuborildi" ni bosadi
   - `STARS_PROVIDER=http` — `lib/provider.js` provider API'ni chaqiradi. **Provider hujjatiga qarab
     `buildRequest` va `isSuccess` funksiyalarini moslang**, har bir provayderda so'rov formati boshqacha
5. Xato bo'lsa admin "Qayta urinish" yoki "Qo'lda yuborildi" ni tanlaydi

## Fayllar
```
server.js          HTTP server va yo'nalishlar
lib/config.js      sozlamalar (.env)
lib/pricing.js     qavat va bino narxlari
lib/city.js        binolar, yozma chat, mute
lib/voice.js       ovozli xona (signaling, sahna, qo'l ko'tarish)
lib/bot.js         bot menyusi, Mini App to'lovlari, Stars do'koni
lib/provider.js    Stars yuboruvchi provider (shu yerga API ulanadi)
public/index.html  Mini App (3D shahar)
branding/          bot avatari va tavsif rasmi
public/layout.js   shahar rejasi (ko'chalar, uchastkalar) — server va Mini App birga ishlatadi
data/db.json       ma'lumotlar (avtomatik yaratiladi, zaxira nusxa oling)
```

## Ma'lumotlar
Hammasi `data/db.json` da. 10 ming bino uchun yetadi. Har kuni zaxira nusxa oling.
Mini App to'lovlarida `chargeId` saqlanadi, kerak bo'lsa Stars `refundStarPayment` bilan qaytariladi.

## Referal
- Botda **👥 Referal** tugmasi: shaxsiy havola, kirganlar va uy qurganlar soni, referal balans.
- Do'st faqat **botga yangi kirib, AI OLAM'ni ochib uy qursa** hisoblanadi (Telegram imzolagan Mini App login), shuning uchun /start bosadigan botlar hech narsa olmaydi.
- Har bir do'st uchun mukofot admin panelda: **⚙️ Admin panel → 👥 Referal narxi** (standart 2 ⭐).
- Referal Stars qavat, hovli, yangi bino va havo shari uchun avtomatik ishlatiladi yoki 50 ⭐ dan Telegram'ga yechib olinadi.

## Ma'lumotlar qayerda saqlanadi
- `UPSTASH_REDIS_REST_URL` va `UPSTASH_REDIS_REST_TOKEN` berilgan bo'lsa: Upstash Redis.
- Aks holda, `BOT_TOKEN` va `OWNER_ID` bo'lsa: **Telegram zaxira**. Butun baza bot bilan egasining chatidagi pin qilingan bitta faylda saqlanadi va har ~20 soniyada yangilanadi. Bu xabarni o'chirmang va pindan olmang.
- Ikkalasi ham bo'lmasa: `data/db.json` (Render bepul tarifida qayta ishga tushganda o'chadi).
- Hozirgi rejimni `/health` sahifasi ko'rsatadi.

