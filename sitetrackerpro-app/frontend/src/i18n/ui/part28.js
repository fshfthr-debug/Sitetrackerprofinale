// Team & access screen: the add-member form, the role list, the invite card that shows a
// temporary password, and the messages the screen reports after a change.
// Rows are [English, Amharic, Afaan Oromo]. Tigrinya pairs for the same phrases are in ti.js.

const entries = [
  ['{name} is now {role}.', '{name} አሁን {role} ነው።', '{name} amma {role} dha.'],
  ['{name} is now a member, as {role}.', '{name} አሁን አባል ሆኗል፣ እንደ {role}።', "{name} amma miseensa ta'e, {role} ta'ee."],
  ['Could not change that role. Please try again.', 'ያንን ሚና መቀየር አልተቻለም። እባክዎ እንደገና ይሞክሩ።', "Gahee sana jijjiiruu hin dandeenye. Maaloo irra deebi'ii yaali."],
  ['Enter the email address they will sign in with.', 'የሚገቡበትን የኢሜይል አድራሻ ያስገቡ።', 'Teessoo imeelii itti seenan galchi.'],
  ['Use at least 12 characters for the temporary password.', 'ለጊዜያዊው የይለፍ ቃል ቢያንስ 12 ፊደሎችን ይጠቀሙ።', 'Jecha darbii yeroo tiif yoo xiqqaate qubee 12 fayyadami.'],
  ['Could not create that account. Please try again.', 'ያንን አካውንት መፍጠር አልተቻለም። እባክዎ እንደገና ይሞክሩ።', "Herrega sana uumuu hin dandeenye. Maaloo irra deebi'ii yaali."],
  ['Copied. Send it to them over a channel you trust, and ask them to change it in Account.', 'ተቀድቷል። በሚተማመኑት መንገድ ይላኩላቸው፣ በአካውንት ውስጥ እንዲቀይሩትም ይጠይቁዋቸው።', "Waraabame. Karaa amantaa ta'een isaaniif ergi; Herrega keessatti akka jijjiiranis gaafadhu."],
  ['Could not copy automatically — select the password above and copy it yourself.', 'በራስ-ሰር መቅዳት አልተቻለም — ከላይ ያለውን የይለፍ ቃል መርጠው ራስዎ ይቅዱ።', "Ofumaan waraabuun hin danda'amne — jecha darbii ol jiru filachii ofii keetiin waraabi."],
  ['Give them a temporary password and a role. They can sign in straight away and change the password in Account.', 'ጊዜያዊ የይለፍ ቃልና ሚና ይስጡዋቸው። ወዲያውኑ መግባት ይችላሉ፤ የይለፍ ቃሉንም በአካውንት ውስጥ መቀየር ይችላሉ።', "Jecha darbii yeroo fi gahee isaaniif kenni. Battalumatti seenuu danda'u; jecha darbii Herrega keessatti jijjiiruu danda'u."],
  ['At least 12 characters, and not built from their email address. Nothing is emailed — you pass it on yourself, and they change it in Account after signing in.', 'ቢያንስ 12 ፊደሎች፣ ከኢሜይል አድራሻቸውም የተገነባ አይሁን። በኢሜይል አይላክም — እርስዎ ራስዎ ያስተላልፉት፣ እነሱም ከገቡ በኋላ በአካውንት ውስጥ ይቀይሩት።', "Yoo xiqqaate qubee 12, teessoo imeelii isaanii irraa hin hojjetamne. Imeeliin hin ergamu — ati ofii keetiin dabarsi; isaanis erga seenanii booda Herrega keessatti jijjiiru."],
  ['Create account', 'አካውንት ፍጠር', 'Herrega uumi'],
  ['Creating…', 'በመፍጠር ላይ…', "Uumaa jira…"],
  ['Suggest a password', 'የይለፍ ቃል ጠቅስ', 'Jecha darbii yaada dhiyeessi'],
  ['The role can be changed later in the list below.', 'ሚናው በኋላ ከታች ባለው ዝርዝር ውስጥ ሊቀየር ይችላል።', "Gaheen booda tarree gadi jiru keessatti jijjiiramuu danda'a."],
  ['Full name (optional)', 'ሙሉ ስም (አማራጭ)', 'Maqaa guutuu (dirqama miti)'],
  ['Temporary password', 'ጊዜያዊ የይለፍ ቃል', 'Jecha darbii yeroo'],
  ['can sign in now. Temporary password:', 'አሁን መግባት ይችላል። ጊዜያዊ የይለፍ ቃል:', "amma seenuu danda'a. Jecha darbii yeroo:"],
  ['Send it over a channel you trust. They should change it in Account after their first sign-in.', 'በሚተማመኑት መንገድ ይላኩላቸው። ለመጀመሪያ ጊዜ ከገቡ በኋላ በአካውንት ውስጥ እንዲቀይሩት ይንገሩዋቸው።', "Karaa amantaa ta'een isaaniif ergi. Erga jalqaba seenanii booda Herrega keessatti akka jijjiiran qabu."],
  ['Loading accounts…', 'አካውንቶች በመጫን ላይ…', "Herregni fe'aa jiru…"],
  ['you', 'እርስዎ', 'ati'],
  ['Role for {email}', 'የ{email} ሚና', 'Gahee {email}'],
  ['Could not load the team. Check your connection and try again.', 'ቡድኑን መጫን አልተቻለም። ግንኙነትዎን ያረጋግጡና እንደገና ይሞክሩ።', "Garee fe'uu hin dandeenye. Quunnamtii kee mirkaneessii irra deebi'ii yaali."],
  ['Team access is limited to administrators. Everything else in SiteTrackerPro still works for your account.', 'የቡድን መዳረሻ ለአስተዳዳሪዎች ብቻ ነው። ሌላው በSiteTrackerPro ያለው ነገር ሁሉ ለአካውንትዎ አሁንም ይሰራል።', 'Seensa garee bulchitootaaf qofa. Wanti kaan SiteTrackerPro keessa jiru herrega keetiif ammas ni hojjeta.'],
  ['Email: ', 'ኢሜይል: ', 'Imeelii: '],
  ['Temporary password: ', 'ጊዜያዊ የይለፍ ቃል: ', 'Jecha darbii yeroo: ']
];

export default entries;
