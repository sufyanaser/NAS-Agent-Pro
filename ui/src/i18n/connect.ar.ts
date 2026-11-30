import type { connectEn } from './connect.en';

// Arabic strings of the Connect ChatGPT screen. Links and codes sit in their own left-to-right elements, never inside a sentence.
export const connectAr: Record<keyof typeof connectEn, string> = {
  'nav.connect': 'ربط ChatGPT',
  'connect.intro': 'أضف الرابط أدناه إلى ChatGPT ثم وافق على الطلب من هنا. لا يُشارَك شيء مع ChatGPT قبل موافقتك.',
  'connect.notConfigured': 'هذه النسخة غير مُعدّة للربط مع ChatGPT: ملف الإعدادات لا يحوي قسم remote، فلا يوجد رابط لعرضه.',
  'connect.step1': '1. انسخ الرابط',
  'connect.step1Hint': 'الرابط نفسه لكل نسخ التطبيق. يُربط ChatGPT بهذا الحاسوب عبر الموافقة في الخطوة 3.',
  'connect.linkLabel': 'رابط الموصّل',
  'connect.step2': '2. أضفه في ChatGPT',
  'connect.step2Hint': 'في ChatGPT افتح Settings ثم Connectors، أضف custom connector والصق الرابط. تفتح لك صفحة تعرض رمز الموافقة.',
  'connect.step3': '3. وافق من هنا',
  'connect.codeLabel': 'رمز الموافقة من صفحة ChatGPT',
  'connect.approve': 'موافقة',
  'connect.approving': 'جارٍ الاعتماد...',
  'connect.approved': 'تمت الموافقة: {client}. ارجع إلى ChatGPT وسيكتمل الربط تلقائياً.',
  'connect.failed': 'لم تتم الموافقة: {error}',
  'connect.codeInvalid': 'الرمز ثمانية أحرف وأرقام، مثل ABCD-2345.',
  'connect.status': 'الحالة',
  'connect.tunnelUp': 'هذا الحاسوب متصل بالـ relay.',
  'connect.tunnelDown': 'هذا الحاسوب غير متصل بالـ relay بعد.',
  'connect.notRegistered': 'لم يقبل الـ relay هذا الحاسوب بعد. التطبيق يعيد المحاولة في الخلفية، ويلزم اتصال بالإنترنت.',
  'connect.grants': 'اتصالات ChatGPT المعتمدة: {n}',
  'connect.refresh': 'تحديث الحالة',
};
