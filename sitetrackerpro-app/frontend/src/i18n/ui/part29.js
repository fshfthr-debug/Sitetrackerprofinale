// Audit trail and account screens: the filter bar, the table headings, the event names the
// record stores as codes, the CSV notices, and the password and two-factor messages.
// Rows are [English, Amharic, Afaan Oromo]. Tigrinya pairs for the same phrases are in ti.js.

const entries = [
  ['Workspace / accountability', 'የስራ ቦታ / ተጠያቂነት', 'Iddo hojii / itti gaafatamummaa'],
  ['Every sign-in, upload, deletion and role change, newest first. The record is append-only: nothing in the app can edit or remove an entry, and a deleted account leaves its history behind.', 'እያንዳንዱ መግቢያ፣ ጭነት፣ ስረዛና የሚና ለውጥ፣ አዲሱ መጀመሪያ። መዝገቡ የሚጨመር ብቻ ነው፦ በመተግበሪያው ውስጥ ማንም ግቤትን ማርትዕ ወይም ማስወገድ አይችልም፤ የጠፋ አካውንትም ታሪኩን ትቶ ይሄዳል።', "Seensa, fe'umsa, haquufi jijjiirama gahee hunda, ijji haaraan dura. Galmeen dabaluu qofa: appii keessatti namni tokko galmee gulaaluu ykn balleessuu hin danda'u; herregni haqamees seenaa isaa gadi dhiisee deema."],
  ['Preparing…', 'በማዘጋጀት ላይ…', "Qophaa'aa jira…"],
  ['Download CSV', 'CSV አውርድ', 'CSV buusi'],
  ['Kind of event', 'የክስተቱ ዓይነት', 'Gosa taateewwanii'],
  ['Person', 'ሰው', 'Namicha'],
  ['email or name', 'ኢሜይል ወይም ስም', 'imeelii ykn maqaa'],
  ['The audit trail is limited to administrators. Everything else in SiteTrackerPro still works for your account.', 'የክትትል መዝገቡ ለአስተዳዳሪዎች ብቻ ነው። ሌላው በSiteTrackerPro ያለው ነገር ሁሉ ለአካውንትዎ አሁንም ይሰራል።', 'Galmeen hordoffii bulchitootaaf qofa. Wanti kaan SiteTrackerPro keessa jiru herrega keetiif ammas ni hojjeta.'],
  ['Could not load the audit trail. Check your connection and try again.', 'የክትትል መዝገቡን መጫን አልተቻለም። ግንኙነትዎን ያረጋግጡና እንደገና ይሞክሩ።', "Galmee hordoffii fe'uu hin dandeenye. Quunnamtii kee mirkaneessii irra deebi'ii yaali."],
  ['Could not load the next page. Please try again.', 'የሚቀጥለውን ገጽ መጫን አልተቻለም። እባክዎ እንደገና ይሞክሩ።', "Fuula itti aanu fe'uu hin dandeenye. Maaloo irra deebi'ii yaali."],
  ['The file holds the newest 20,000 events. Narrow the dates to download the older ones as well.', 'ፋይሉ አዲሶቹን 20,000 ክስተቶች ይዟል። የቆዩትንም ለማውረድ ቀኖቹን ያጥብቁ።', 'Faayilli taateewwan haaraa 20,000 qabaata. Isaan duraanis buusuuf guyyoota daangessii.'],
  ['The audit trail has been downloaded.', 'የክትትል መዝገቡ ተወርዷል።', 'Galmeen hordoffii buufameera.'],
  ['Could not create the download. Check your connection and try again.', 'ማውረዱን መፍጠር አልተቻለም። ግንኙነትዎን ያረጋግጡና እንደገና ይሞክሩ።', "Buufannaa uumuu hin dandeenye. Quunnamtii kee mirkaneessii irra deebi'ii yaali."],
  ['Who', 'ማን', 'Eenyu'],
  ['What happened', 'ምን ተፈጠረ', "Maal ta'e"],
  ['Unknown', 'ያልታወቀ', 'Hin beekamu'],
  ['Showing {shown} of {total} events.', 'ከ{total} ክስተቶች {shown} ይታያሉ።', '{total} taateewwan keessaa {shown} agarsiisaa jira.'],
  ['Showing {shown} of {total} event.', 'ከ{total} ክስተት {shown} ይታያል።', '{total} taatee keessaa {shown} agarsiisaa jira.'],
  ['Loading…', 'በመጫን ላይ…', "Fe'aa jira…"],
  ['Load older events', 'የቆዩ ክስተቶችን ጫን', "Taateewwan duraanii fe'i"],

  // Event names, stored on the server as codes such as upload.bim.
  ['Signed in', 'ገብቷል', 'Seeneera'],
  ['Failed sign-in', 'ያልተሳካ መግቢያ', 'Seensa hin milkoofne'],
  ['Signed in with authenticator', 'በአረጋጋጭ መተግበሪያ ገብቷል', 'Appiliikeeshinii mirkaneessuun seeneera'],
  ['Two-factor turned on', 'ባለሁለት-ደረጃ ተከፍቷል', "Karaan lamaan kaka'eera"],
  ['Two-factor turned off', 'ባለሁለት-ደረጃ ተዘግቷል', 'Karaan lamaan cufameera'],
  ['Account created', 'አካውንት ተፈጥሯል', 'Herregni uumameera'],
  ['Role changed', 'ሚና ተቀይሯል', 'Gaheen jijjiirameera'],
  ['BIM / take-off upload', 'የBIM / take-off ጭነት', "BIM / take-off fe'umsa"],
  ['GIS dataset upload', 'የGIS ዳታሴት ጭነት', "GIS daataaseetii fe'umsa"],
  ['Survey points upload', 'የዳሰሳ ነጥቦች ጭነት', "Qabxiiwwan qorannoo fe'umsa"],
  ['Control points upload', 'የመቆጣጠሪያ ነጥቦች ጭነት', "Qabxiiwwan to'annoo fe'umsa"],
  ['Project deleted', 'ፕሮጀክት ተሰርዟል', 'Pirojektii haqameera'],
  ['Take-off rows deleted', 'የtake-off ረድፎች ተሰርዘዋል', 'Tarreen take-off haqameera'],
  ['GIS dataset deleted', 'የGIS ዳታሴት ተሰርዟል', 'GIS daataaseetiin haqameera'],
  ['Saved query deleted', 'የተቀመጠ ጥያቄ ተሰርዟል', 'Gaaffiin qabame haqameera'],
  ['Alignment point deleted', 'የመስመር ነጥብ ተሰርዟል', 'Qabxiin sararaa haqameera'],
  ['Old audit entries removed', 'የቆዩ የክትትል ግቤቶች ተወግደዋል', "Galmeewwan hordoffii duraanii ba'an"],

  // Groups in the "Kind of event" filter.
  ['Sign-ins', 'መግቢያዎች', 'Seensa'],
  ['Uploads', 'ጭነቶች', "Fe'umsa"],
  ['Retention', 'የማቆያ ጊዜ', 'Yeroo qabannaa'],

  // Outcomes, which arrive as codes such as mfa_setup.
  ['failure', 'ውድቀት', 'Kufaatii'],
  ['mfa setup', 'የሁለት-ደረጃ ማዋቀር', 'Qophii karaa lamaanii'],
  ['warning', 'ማስጠንቀቂያ', 'Akeekkachiisa'],

  // Account screen: password changes.
  ['Enter your current password.', 'የአሁኑን የይለፍ ቃልዎን ያስገቡ።', 'Jecha darbii ammaa kee galchi.'],
  ['Use at least 12 characters for the new password.', 'ለአዲሱ የይለፍ ቃል ቢያንስ 12 ፊደሎችን ይጠቀሙ።', 'Jecha darbii haaraaf yoo xiqqaate qubee 12 fayyadami.'],
  ['The two new passwords do not match.', 'ሁለቱ አዲስ የይለፍ ቃሎች አይመሳሰሉም።', 'Jechoonni darbii haaraan lamaan hin walfakkaatan.'],
  ['Choose a password that is different from your current one.', 'ከአሁኑ የይለፍ ቃልዎ የተለየ የይለፍ ቃል ይምረጡ።', "Jecha darbii ammaa kee irraa adda ta'e filadhu."],
  ['Password updated.', 'የይለፍ ቃል ተዘምኗል።', 'Jecha darbiin haaromfameera.'],
  ['Could not change the password. Please try again.', 'የይለፍ ቃል መቀየር አልተቻለም። እባክዎ እንደገና ይሞክሩ።', "Jecha darbii jijjiiruu hin dandeenye. Maaloo irra deebi'ii yaali."],
  ['Please fix these:', 'እባክዎ እነዚህን ያስተካክሉ፦', 'Maaloo kana sirreessi:'],
  ['Password not changed:', 'የይለፍ ቃል አልተቀየረም፦', 'Jecha darbiin hin jijjiiramne:'],

  // Account screen: two-factor panel.
  ['Could not read the two-factor status.', 'የሁለት-ደረጃ ሁኔታን ማንበብ አልተቻለም።', 'Haala karaa lamaanii dubbisuu hin dandeenye.'],
  ['Could not start the setup. Try again.', 'ማዋቀሩን መጀመር አልተቻለም። እንደገና ይሞክሩ።', "Qophii jalqabuu hin dandeenye. Irra deebi'ii yaali."],
  ['Two-factor is on for this account.', 'የሁለት-ደረጃ ማረጋገጫ ለዚህ አካውንት በርቷል።', 'Karaan lamaan herrega kanaaf banameera.'],
  ['That code was not accepted. Wait for the next one.', 'ያ ኮድ አልተቀበለም። የሚቀጥለውን ይጠብቁ።', 'Koodiin sun hin fudhatamne. Kan itti aanu eegi.']
];

export default entries;
