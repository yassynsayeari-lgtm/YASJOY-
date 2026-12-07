# تكوين جسر YASJOY VIP إلى YAS SHOP

تضيف هذه الملفات فئة YAS SHOP المدمجة إلى حساب VIP، والتحقق من ملكية عضوية المتجر برمز بريد، والتحويل إلى محفظة العميل في YAS SHOP.

## متغيرات Cloudflare المطلوبة

في Cloudflare Pages → مشروع YASJOY → Settings → Variables and Secrets، أضف:

- `YAS_SHOP_BRIDGE_URL`: عنوان HTTPS لدالة Firebase `yasjoyBridge` في مشروع `yas-shop`، المنطقة `europe-west1`.
- `YAS_SHOP_BRIDGE_SECRET`: نفس السر المخزن في Firebase Secret Manager باسم `YASJOY_BRIDGE_SECRET`.

لا تحفظ السر داخل المستودع أو HTML. أعد نشر Cloudflare Pages بعد إضافة المتغيرات.

## مسارات API الجديدة

- `POST /api/acct/shop-link-start`: يطلب رمزاً إلى البريد المحفوظ في حساب Firebase Authentication المقابل لرقم VIP.
- `POST /api/acct/shop-link-confirm`: يؤكد الرمز ويربط UID المستخدم في YASJOY بحساب المتجر.
- `POST /api/acct/shop-transfer`: يحجز جميع النقاط المتاحة في حساب VIP ثم يطلب إضافتها إلى رصيد المتجر. يستخدم معرف تحويل واحد عند إعادة المحاولة.

ويعيد `POST /api/acct/me` حالة الربط وسجل التحويلات إلى YAS SHOP عند اختيار هذه الفئة.

## شروط التشغيل

1. يحتاج المستخدم إلى تسجيل الدخول إلى YASJOY عبر Google.
2. يجب أن يكون المسؤول قد أنشأ عضوية للعميل في YAS SHOP، وأن يكون رقم VIP نشطاً.
3. يجب وجود بريد إلكتروني في Firebase Authentication لحساب YAS SHOP؛ لا يُقبل بريد يكتبه المستخدم بدلاً من البريد المسجل.
4. يجب تثبيت إضافة Firebase Trigger Email في مشروع YAS SHOP كي يصل رمز التحقق.
5. يجب تكوين المتغيرين في Cloudflare، ونشر دالة Firebase وقواعد Firestore المحدثة.
6. فئة YAS SHOP ورقم عضويتها ثابتان بعد الربط ولا يمكن تغييرهما من ملف المستخدم.

## السعر والحد الأدنى

- سعر ثابت: 1,000 نقطة = 1 USD.
- يحدد مسؤول YAS SHOP الحد الأدنى من صفحة الإدارة `admin-app/www/vip.html`.
- التحويل ينقل كامل رصيد النقاط المتاح وليس الحد الأدنى فقط.
- عند وجود تحويل قيد المعالجة، يعاد استخدام رقم العملية نفسه لتفادي مضاعفة الخصم أو الإيداع.

## ملاحظة مهمة

هذا المستودع لا ينشر تطبيق YAS SHOP ولا يضبط أسراره تلقائياً. كما أن تطبيق عميل YAS SHOP الحالي ما زال يستخدم نموذج دخول محلياً تجريبياً؛ يلزم ربطه بـ Firebase Authentication وFirestore قبل أن تعمل العضويات والبريد والمحفظة بصورة إنتاجية متكاملة.
