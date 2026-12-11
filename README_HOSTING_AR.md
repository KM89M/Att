# دليل النشر على استضافة مجانية مع بقاء الذكاء الاصطناعي و OCR فعالين

هذا المشروع جاهز للعمل على الاستضافات المجانية دون أي تكلفة، مع دعم ثلاث طرق لقراءة أوراق الحضور:
1. **الذكاء الاصطناعي (Gemini Free Tier API)**: لقراءة الصور والتواقيع بدقة عالية + تشغيل المساعد الذكي.
2. **محرك OCR المحلي (Tesseract.js)**: يعمل بالكامل داخل متصفح المستخدم (عربي + إنجليزي) مجاناً وبدون استهلاك أي حصة API.
3. **الوضع الهجين (OCR + AI)**: يستخرج النص محلياً بـ OCR ثم يرسله للذكاء الاصطناعي لتنظيم الأسماء والتواريخ بأقل استهلاك ممكن للحصة المجانية.

---

## الخيار 1: الاستضافة المجانية على Vercel (الأسرع والأسهل)
المشروع يحتوي بالفعل على ملف `vercel.json` ودوال Serverless في مجلد `api/attendance/`.
1. ارفع المشروع إلى مستودع **GitHub**.
2. ادخل إلى [vercel.com](https://vercel.com) وسجّل الدخول بحساب GitHub، ثم اختر **Add New Project** واختر المستودع.
3. من قسم **Environment Variables** أضف المتغير:
   - `GEMINI_API_KEY` = مفتاحك المجاني من [Google AI Studio](https://aistudio.google.com/apikey).
4. اضغط **Deploy**.
5. **خطوة مهمة لتسجيل الدخول (Firebase Auth)**: بعد النشر سيعطيك Vercel رابطاً مثل `your-app.vercel.app`. افتح [Firebase Console](https://console.firebase.google.com) -> **Authentication** -> **Settings** -> **Authorized domains** وأضف نطاق Vercel الخاص بك ليعمل تسجيل الدخول بحساب Google.

---

## الخيار 2: الاستضافة المجانية على Render.com (Node.js)
1. ارفع المشروع إلى **GitHub**.
2. في [render.com](https://render.com) اختر **New Web Service** (الخطة المجانية Free).
3. اضبط الإعدادات التالية:
   - **Build Command**: `npm install && npm run build`
   - **Start Command**: `NODE_ENV=production npm start`
4. أضف في **Environment Variables**:
   - `GEMINI_API_KEY` = مفتاحك المجاني من Google AI Studio.
   - `NODE_ENV` = `production`
5. أضف رابط Render النهائي إلى **Authorized domains** في Firebase Authentication.
