// The Feature Guide pop-up: its own chrome, then the title, kicker and summary of
// every guide. The steps and tips are in part09 and part10.
const entries = [
  ['Feature guide', 'የባህሪ መመሪያ', 'Qajeelfama amalaa'],
  ['of', 'ከ', 'keessaa'],
  ['Why this screen', 'ለምን ይህ ገጽ', 'Fuulli kun maaliif'],
  ['How to use it', 'እንዴት እንደሚጠቀሙበት', 'Akkamitti fayyadamuu'],
  ['Watch out for', 'ይጠንቀቁ', 'Of agoonfadhu'],
  ['Open automatically on first visit', 'በመጀመሪያ ጉብኝት በራስ-ሰር ይክፈት', "Daawwannaa jalqabaa irratti ofiin bani"],
  ['All features', 'ሁሉም ባህሪያት', 'Amaloota hunda'],
  ['Next', 'ቀጣይ', 'Itti aanu'],
  ['Got it', 'ገባኝ', 'Hubadhe'],
  ['here', 'እዚህ', 'as'],
  ['Related features', 'ተዛማጅ ባህሪያት', 'Amaloota walqabatan'],
  ['Open this feature', 'ይህን ባህሪ ይክፈቱ', 'Amala kana bani'],
  ['Previous feature', 'የቀድሞው ባህሪ', 'Amala duraa'],
  ['Next feature', 'ቀጣዩ ባህሪ', 'Amala itti aanu'],
  ['Guides explain the screen; the server still enforces roles and validates every record. Press', 'መመሪያዎቹ ገጹን ያብራራሉ፤ ሰርቨሩ ግን ሚናዎችን ያስፈጽማል እና እያንዳንዱን መዝገብ ያረጋግጣል። ይጫኑ', 'Qajeelfamoonni fuula ibsu; sarvariin garuu gahee raawwachiisee galmee hunda mirkaneessa. Tuqi'],
  ['at any time to reopen this guide.', 'በማንኛውም ጊዜ ይህን መመሪያ እንደገና ለመክፈት።', 'yeroo kamiyyuu qajeelfama kana irra deebi\'ii banuuf.'],

  ['Operations / live portfolio', 'ሥራዎች / ቀጥታ ፖርትፎሊዮ', 'Hojiilee / kuusaa kallattii'],
  ['Overview — one operating picture', 'አጠቃላይ እይታ — አንድ የሥራ ምስል', 'Ilaalcha waliigalaa — suuraa hojii tokko'],
  ['The overview joins every project you can see: budgets, field progress, payment-risk flags and site context. Nothing here is entered on this screen; it is assembled from the records further in.', 'አጠቃላይ እይታው የሚያዩትን ሁሉንም ፕሮጀክት ያጣምራል፦ በጀቶች፣ የመስክ እድገት፣ የክፍያ ስጋት ምልክቶችና የቦታ ዐውድ። በዚህ ገጽ ላይ ምንም አይገባም፤ ከውስጥ ካሉት መዝገቦች ይገነባል።', "Ilaalchi waliigalaa pirojektii hunda ati argitu walitti fida: baajata, adeemsa dirree, mallattoo balaa kaffaltii fi haala saayitii. Asitti homtuu hin galmoofu; galmeewwan keessaa irraa ijaarama."],

  ['Operations / portfolio register', 'ሥራዎች / የፖርትፎሊዮ መዝገብ', 'Hojiilee / galmee kuusaa'],
  ['Projects — the portfolio register', 'ፕሮጀክቶች — የፖርትፎሊዮ መዝገብ', 'Pirojektiiwwan — galmee kuusaa'],
  ['Every project is a record with a name, location, budget, client and delivery window. Field, spatial, quantity and commercial records all attach to a project.', 'እያንዳንዱ ፕሮጀክት ስም፣ ቦታ፣ በጀት፣ ደንበኛና የማስረከቢያ ጊዜ ያለው መዝገብ ነው። የመስክ፣ የቦታ፣ የብዛትና የንግድ መዝገቦች ሁሉ ከፕሮጀክት ጋር ይያያዛሉ።', "Pirojektiin hundi galmee maqaa, iddoo, baajata, maamila fi yeroo dhiyeessii qabudha. Galmeen dirree, iddoo, baay'inaa fi daldalaa hundi pirojektii waliin hidhama."],

  ['Projects / record', 'ፕሮጀክቶች / መዝገብ', 'Pirojektiiwwan / galmee'],
  ['Project record', 'የፕሮጀክት መዝገብ', 'Galmee pirojektii'],
  ['The single home for a project: identity, location, budget, client and delivery window. Edits here are what the dashboard, the map and the commercial screens read.', 'ለፕሮጀክቱ አንድ ቦታ፦ መለያ፣ ቦታ፣ በጀት፣ ደንበኛና የማስረከቢያ ጊዜ። እዚህ የሚደረጉ ለውጦች ዳሽቦርዱ፣ ካርታውና የንግድ ገጾቹ የሚያነቡት ናቸው።', "Iddoo tokkicha pirojektii: eenyummaa, iddoo, baajata, maamila fi yeroo dhiyeessii. Jijjiiramni asirratti taasifamu daashboordii, kaartaa fi fuulota daldalaa irratti dubbifama."],

  ['Projects / create', 'ፕሮጀክቶች / መፍጠር', 'Pirojektiiwwan / uumuu'],
  ['Create a project', 'ፕሮጀክት ይፍጠሩ', 'Pirojektii uumi'],
  ['A project must exist before field, spatial or commercial records can be attached to it. Four fields carry the most weight: name, location, budget and delivery window.', 'የመስክ፣ የቦታ ወይም የንግድ መዝገቦች ከመያያዛቸው በፊት ፕሮጀክት መኖር አለበት። አራት መስኮች በጣም ወሳኝ ናቸው፦ ስም፣ ቦታ፣ በጀትና የማስረከቢያ ጊዜ።', "Galmeen dirree, iddoo yookaan daldalaa itti hidhamuuf dura pirojektiin jiraachuu qaba. Dirreewwan afur caalaatti ulfaataa: maqaa, iddoo, baajata fi yeroo dhiyeessii."],

  ['Spatial operations / workspace', 'የቦታ ሥራዎች / የሥራ ቦታ', 'Hojiilee iddoo / iddoo hojii'],
  ['Map intelligence across Ethiopia', 'የካርታ ግንዛቤ በመላው ኢትዮጵያ', 'Hubannoo kaartaa Itoophiyaa guutuutti'],
  ['A map-first record of layers, terrain, survey control and georeferencing. The Ethiopia coverage panel draws the 11 regional boundaries, national place search and how your portfolio is distributed across the country.', 'ንብርብሮችን፣ የመሬት ገጽታን፣ የሱርቬይ መቆጣጠሪያንና ጂኦ-ማጣቀሻን በካርታ መጀመሪያ የሚያሳይ መዝገብ። የኢትዮጵያ ሽፋን ፓነል 11 የክልል ድንበሮችን፣ ብሔራዊ የቦታ ፍለጋንና ፖርትፎሊዮዎ በአገሪቱ እንዴት እንደተከፋፈለ ያሳያል።', "Galmee kaartaan jalqabu saffisa, bocaa lafaa, to'annoo suurvee fi georeferensii. Paaneliin haguuggii Itoophiyaa daangaa naannoo 11, barbaacha iddoo biyyaalessaa fi kuusaan kee akkamitti biyya keessatti qoodame agarsiisa."],

  ['Operations / digital twin', 'ሥራዎች / ዲጂታል ትዊን', 'Hojiilee / twin dijitaalaa'],
  ['Digital twin', 'ዲጂታል ትዊን', 'Twin dijitaalaa'],
  ['The three-dimensional view of a project: BIM models, georeferenced CAD drawings and terrain surfaces, with element identity and measurement kept alongside the model.', 'የፕሮጀክት ባለሶስት አቅጣጫ እይታ፦ የBIM ሞዴሎች፣ ጂኦ-ማጣቀሻ ያላቸው የCAD ሥዕሎችና የመሬት ገጽታዎች፣ የክፍል መለያና መለኪያ ከሞዴሉ ጎን ተጠብቀው።', "Ilaalcha sadarkaa sadee pirojektii: moodeelota BIM, fakkiiwwan CAD georeferensii qaban fi bocaa lafaa, eenyummaa elementii fi safaruun moodeela waliin taa'u."],

  ['Delivery / field survey', 'አፈጻጸም / የመስክ ሱርቬይ', 'Raawwii / suurvee dirree'],
  ['Field survey — control points', 'የመስክ ሱርቬይ — የመቆጣጠሪያ ነጥቦች', "Suurvee dirree — qabxiiwwan to'annoo"],
  ['Control points are the measured reference for everything else. Each point carries coordinates, a status and a description, and is exported to CSV for the instrument.', 'የመቆጣጠሪያ ነጥቦች ለሁሉም ነገር የተለካ ማጣቀሻ ናቸው። እያንዳንዱ ነጥብ መጋጠሚያ፣ ሁኔታና መግለጫ ይዞ ለመሣሪያው ወደ CSV ይላካል።', "Qabxiiwwan to'annoo wabii safarame waan biraa hundaaf ta'a. Qabxiin hundi koordineetii, haala fi ibsa qabatee meeshaaf CSV ta'ee ergama."],

  ['Delivery / measurement', 'አፈጻጸም / መለኪያ', 'Raawwii / safara'],
  ['Quantity survey', 'የብዛት ቅየሳ', "Suurvee baay'inaa"],
  ['Measured quantities by item, with rates. This is the bridge between what was built and what can be paid for.', 'በዕቃ የተለኩ ብዛቶች ከተመኖች ጋር። ይህ በተሠራውና ሊከፈል በሚችለው መካከል ድልድይ ነው።', "Baay'ina meeshaa tokkoon tokkoon safarame gatii waliin. Kun gidduu waan ijaarame fi waan kaffalamuu danda'u jiruutti hidha."],

  ['Delivery / progress and budget', 'አፈጻጸም / እድገትና በጀት', 'Raawwii / adeemsa fi baajata'],
  ['Progress & budget', 'እድገትና በጀት', 'Adeemsa fi baajata'],
  ['Physical progress against money spent. A project can be behind schedule, ahead of spend, or both — this screen shows which.', 'የአካላዊ እድገት ከወጣው ገንዘብ ጋር። ፕሮጀክት ከጊዜ በላይ ሊዘገይ፣ ከወጪ ቀድሞ ሊሆን ወይም ሁለቱም ሊሆኑ ይችላሉ — ይህ ገጽ የትኛውን ያሳያል።', "Adeemsi qaamaa maallaqa bahe waliin. Pirojektiin yeroon duubatti hafuu, baasii dursuu yookaan lamaanuu ta'uu danda'a — fuulli kun kam akka ta'e agarsiisa."],

  ['Assurance / payment risk', 'ማረጋገጫ / የክፍያ ስጋት', 'Mirkaneessa / balaa kaffaltii'],
  ['Risk & fraud', 'ስጋትና ማጭበርበር', 'Balaa fi gowwoomsaa'],
  ['Payment-risk flags assembled from progress, quantities, materials and survey records. Each flag is a reason to look before certifying, not a verdict.', 'ከእድገት፣ ከብዛት፣ ከቁሳቁስና ከሱርቬይ መዝገቦች የተሰበሰቡ የክፍያ ስጋት ምልክቶች። እያንዳንዱ ምልክት ከማረጋገጥ በፊት የመመልከት ምክንያት ነው፣ ፍርድ አይደለም።', "Mallattoowwan balaa kaffaltii adeemsa, baay'ina, meeshaa fi galmee suurvee irraa walitti qabaman. Mallattoon hundi mirkaneessuu dura ilaaluuf sababa, murtoo miti."],

  ['Reference / Ethiopian standards', 'ማጣቀሻ / የኢትዮጵያ መስፈርቶች', 'Wabii / ulaagaa Itoophiyaa'],
  ['Materials library', 'የቁሳቁስ ቤተ-መጽሐፍት', 'Kuusaa meeshaa'],
  ['Standard material costs and quantities for Ethiopian construction, alongside project-specific rates. Used to price quantities and to sense-check a rate.', 'ለኢትዮጵያ ግንባታ መደበኛ የቁሳቁስ ወጪና ብዛት፣ ከፕሮጀክት ተመኖች ጋር። ብዛቶችን ለመተምንና ተመንን ለማመዛዘን ያገለግላል።', "Baasii fi baay'ina meeshaa idilee ijaarsa Itoophiyaaf, gatiiwwan pirojektii waliin. Baay'ina gatii gochuuf fi gatii madaaluuf oola."],

  ['Workspace / models', 'የሥራ ቦታ / ሞዴሎች', 'Iddoo hojii / moodeelota'],
  ['BIM import', 'BIM ማስገቢያ', 'Seensa BIM'],
  ['Bring IFC models into a project so elements, storeys and quantities can be inspected in the digital twin.', 'የIFC ሞዴሎችን ወደ ፕሮጀክት ያስገቡ፤ ክፍሎች፣ ደረጃዎችና ብዛቶች በዲጂታል ትዊኑ ውስጥ እንዲታዩ።', "Moodeelota IFC pirojektii keessa galchi, elementoonni, sadarkaawwan fi baay'inni twin dijitaalaa keessatti akka ilaalaman."],

  ['Workspace / access control', 'የሥራ ቦታ / የመዳረሻ ቁጥጥር', 'Iddoo hojii / to\'annoo hayyamaa'],
  ['Team & access', 'ቡድንና ተደራሽነት', 'Garee fi hayyama'],
  ['One role per account. Viewers read everything, analysts add and edit project data, admins also delete records and assign roles. The API enforces the role, whatever the screen offers.', 'በአንድ መለያ አንድ ሚና። ተመልካቾች ሁሉንም ያነባሉ፣ ተንታኞች የፕሮጀክት ውሂብ ይጨምራሉ እና ያርትዓሉ፣ አስተዳዳሪዎች መዝገቦችን ይሰርዛሉ እና ሚናዎችን ይመድባሉ። ሰርቨሩ ሚናውን ያስፈጽማል፣ ገጹ ምንም ቢያቀርብ።', "Gahee tokko herrega tokkoof. Ilaaltoonni hunda dubbisu, xiinxaltoonni daataa pirojektii dabalu fi gulaalu, bulchoonni galmee haqanii gahee ramadu. API'n gahee raawwachiisa, fuulli maal iyyuu yoo dhiyeesse."],

  ['Account / security', 'መለያ / ደህንነት', 'Herrega / nageenya'],
  ['Account & security', 'መለያና ደህንነት', 'Herrega fi nageenya'],
  ['Rotate your own password. The server verifies the current password and applies the same strength rules the form shows.', 'የራስዎን የይለፍ ቃል ይቀይሩ። ሰርቨሩ የአሁኑን የይለፍ ቃል ያረጋግጣል እና ቅጹ የሚያሳያቸውን የጥንካሬ ደንቦች ይተገበራል።', "Jecha darbii kee ofii kee jijjiiri. Sarvariin jecha darbii ammaa mirkaneessee seera ciminaa unkni agarsiisu raawwata."],

  ['Account security', 'የመለያ ደህንነት', 'Nageenya herregaa']
];

export default entries;
