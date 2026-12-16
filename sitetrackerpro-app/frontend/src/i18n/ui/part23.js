// BIM import: the take-off upload, the Excel paste panel, the import report and
// the material totals that the quantity survey and digital twin read.

const entries = [
  ['Bring a quantity take-off from Revit, ArchiCAD, Navisworks or any IFC tool into the evidence chain. Imported components feed the quantity survey, BOM and digital twin.', 'ከRevit፣ ArchiCAD፣ Navisworks ወይም ከየትኛውም የIFC መሣሪያ የብዛት ተከፋፍሎ መውሰድን ወደ ማስረጃ ሰንሰለቱ ያምጡ። የገቡ ክፍሎች የብዛት ጥናቱን፣ BOMንና ዲጂታል መንትዩን ይመግባሉ።', "Revit, ArchiCAD, Navisworks yookaan meeshaa IFC kamiyyuu irraa baay'ina galmoofame gara sakatta'aa ragaa keessatti fidi. Elementoonni galan qorannoo baay'inaa, BOM fi twin dijiitaala ni fayyadu."],
  ['Imported take-off rows', 'የገቡ የተከፋፍሎ መውሰድ ረድፎች', 'Tarreen baay\'inaa galan'],
  ['Material lines', 'የቁሳቁስ መስመሮች', 'Sararoota meeshaa'],
  ['Grouped by material and unit', 'በቁሳቁስና በአሃድ የተመደበ', 'Meeshaa fi unkaan walitti qabame'],
  ['Import status', 'የማስገባት ሁኔታ', 'Haala galchaa'],
  ['Ready', 'ዝግጁ', 'Qophii'],
  ['Waiting', 'በመጠበቅ ላይ', 'Eegaa jira'],
  ['Available to survey and twin', 'ለጥናቱና ለመንትዩ ይገኛል', 'Qorannoo fi twiniif ni argama'],
  ['No components imported', 'የገባ ክፍል የለም', 'Elementiin hin galin'],
  ['Select a range, copy it, and paste the rows here.', 'ክልል ይምረጡ፣ ይቅዱት፣ ከዚያ ረድፎቹን እዚህ ይለጥፉ።', 'Daangaa filadhu, garagalchi, sana booda tarree asitti maxxansi.'],
  ['Import take-off', 'ተከፋፍሎ መውሰድ አስገባ', 'Galmee baay\'inaa galchi'],
  ['Import pasted rows', 'የተለጠፉ ረድፎችን አስገባ', 'Tarree maxxanfame galchi'],
  ['Pasted rows', 'የተለጠፉ ረድፎች', 'Tarree maxxanfame'],
  ['Review skipped rows', 'የተዘለሉትን ረድፎች ይገምግሙ', 'Tarree darbame ilaali'],
  ['Import complete', 'ማስገባቱ ተጠናቅቋል', 'Galchiin xumurame'],
  ['Line', 'መስመር', 'Sarara'],
  ['Reason', 'ምክንያት', 'Sababa'],
  ['Grouped exactly as the quantity survey will read them.', 'የብዛት ጥናቱ እንደሚያነባቸው በትክክል የተመደቡ።', "Akka qorannoon baay'inaa isaan dubbatuun walitti qabaman."],
  ['{n} lines', '{n} መስመሮች', '{n} sararoota'],
  ['Import a take-off above and the quantity survey and digital twin will have data to work with.', 'ከላይ ተከፋፍሎ መውሰድ ያስገቡ፤ የብዛት ጥናቱና ዲጂታል መንትዩ የሚሠሩበት ውሂብ ይኖራቸዋል።', "Gubbaa irratti baay'ina galmoofame galchi; qorannoon baay'inaa fi twin dijiitaalaan daataa hojjachuuf qabaatu."],
  ['Total quantity', 'አጠቃላይ ብዛት', "Baay'ina waliigalaa"],
  ['Phase', 'ደረጃ', 'Sadarkaa'],
  ['Unassigned', 'ያልተመደበ', 'Hin ramadamin'],
  ['Source:', 'ምንጭ፦', 'Madda:'],
  ['Choose a project in the top bar first.', 'መጀመሪያ ከላይ ባለው አሞሌ ፕሮጀክት ይምረጡ።', 'Duraan baarrii gubbaa irraa pirojekti filadhu.'],
  ['Choose a CSV or TSV take-off file first.', 'መጀመሪያ የCSV ወይም TSV ተከፋፍሎ መውሰድ ፋይል ይምረጡ።', "Duraan faayilii baay'inaa CSV yookaan TSV filadhu."],
  ['Paste some take-off rows first.', 'መጀመሪያ ጥቂት የተከፋፍሎ መውሰድ ረድፎችን ይለጥፉ።', "Duraan tarree baay'inaa muraasa maxxansi."],
  ['Delete every component in this project? The quantity survey, BOM and 3D viewer will be empty again.', 'በዚህ ፕሮጀክት ውስጥ ያሉትን ሁሉንም ክፍሎች ይሰርዙ? የብዛት ጥናቱ፣ BOMና የ3D መመልከቻው እንደገና ባዶ ይሆናሉ።', "Elementii hunda pirojektii kana keessaa haqi? Qorannoon baay'inaa, BOM fi ilaaltuun 3D ammas duuwwaatu."],
  ['{n} rows currently feed the digital twin.', '{n} ረድፎች በአሁኑ ጊዜ ዲጂታል መንትዩን ይመግባሉ።', "Tarreen {n} amma twin dijiitaalaaf nyaata ta'u."],
];

export default entries;
