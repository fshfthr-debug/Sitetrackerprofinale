// Quantity survey: material totals, the rate build-up and the saved bill of materials.

const entries = [
  ['Totals are built from the imported take-off, grouped by material and unit. Set a rate once, then generate the bill of materials used for procurement and payment.', 'ድምሮቹ ከገባው ተከፋፍሎ መውሰድ የተገነቡ ሲሆን በቁሳቁስና በአሃድ የተመደቡ ናቸው። ዋጋውን አንድ ጊዜ ያስገቡ፣ ከዚያ ለግዢና ለክፍያ የሚያገለግለውን የቁሳቁስ ዝርዝር ያውጡ።', "Ida'anni galmee baay'inaa galame irraa ijaaraman, meeshaa fi unkaan walitti qabaman. Gatii yeroo tokko galchi, sana booda galmee meeshaalee bittaa fi kaffaltiif oolu baasi."],
  ['Rated total', 'በዋጋ የተገመተ ድምር', "Ida'ama gatii qabu"],
  ['{priced} of {lines} lines priced', 'ከ{lines} መስመሮች {priced} በዋጋ ተገምተዋል', 'Sararoota {lines} keessaa {priced} gatii qabu'],
  ['Unpriced', 'ዋጋ የሌላቸው', 'Gatii hin qabne'],
  ['Excluded from total', 'ከድምሩ የተገለሉ', "Ida'ama keessaa ba'an"],
  ['Every line priced', 'ሁሉም መስመሮች በዋጋ ተገምተዋል', 'Sararri hundi gatii qaba'],
  ['{n} of {m} material lines have no rate yet, so they add 0 ETB. The total stays incomplete until every line is rated.', 'ከ{m} የቁሳቁስ መስመሮች {n} እስካሁን ዋጋ የላቸውም፣ ስለዚህ 0 ብር ይጨምራሉ። ሁሉም መስመር እስኪዋጋ ድረስ ድምሩ ያልተሟላ ነው።', "Sararoota meeshaa {m} keessaa {n} amma gatii hin qaban, kanaaf 0 ETB ida'u. Sararri hundi gatii hanga argatu ida'anni guutuu hin ta'u."],
  ['Import a take-off on the BIM Import screen and the survey will fill in automatically.', 'በBIM ማስገቢያ ገጽ ላይ ተከፋፍሎ መውሰድ ያስገቡ፤ ጥናቱ በራሱ ይሞላል።', "Fuula BIM Import irratti baay'ina galmeessi; qorannoon ofumaan ni guutama."],
  ['Rate (ETB)', 'ዋጋ (ብር)', 'Gatii (ETB)'],
  ['no rate', 'ዋጋ የለም', 'gatii hin qabu'],
  ['Rate for {material} per {unit}', 'የ{material} ዋጋ ለአንድ {unit}', 'Gatii {material} unka {unit}'],
  ['Total', 'ድምር', "Ida'ama"],
  ['Generating…', 'በማመንጨት ላይ…', 'Ijaaraa jira…'],
  ['Generate bill of materials', 'የቁሳቁስ ዝርዝር አውጣ', 'Galmee meeshaalee baasi'],
  ['Save rates', 'ዋጋዎችን አስቀምጥ', "Gatii olkaa'i"],
  ['Generated', 'የተዘጋጀው', 'Kan ijaarame'],
  ['Not generated yet.', 'እስካሁን አልተዘጋጀም።', 'Amma hin ijaaramne.'],
  ['Rate the material lines, then generate a BOM to price procurement.', 'የቁሳቁስ መስመሮችን ዋጋ ይስጡ፣ ከዚያ ግዢውን ለመወገን BOM ያውጡ።', 'Sararoota meeshaa gatii kenni, sana booda bittaa gatii kennuuf BOM baasi.'],
  ['{n} priced', '{n} በዋጋ ተገምተዋል', '{n} gatii qabu'],
  ['Re-priced with current rates. The saved total was {amount} ETB — regenerate to store the new figure.', 'በአሁኑ ዋጋዎች እንደገና ተገምግሟል። የተቀመጠው ድምር {amount} ብር ነበር — አዲሱን ቁጥር ለማስቀመጥ እንደገና ያውጡ።', "Gatii ammaa waliin irra deebi'ee gatii kenname. Ida'anni olkaa'ame {amount} ETB ture — lakkoofsa haaraa olkaa'uuf irra deebi'ii baasi."],
  ['Total (ETB)', 'ድምር (ብር)', "Ida'ama (ETB)"],
  ['Nothing to put in a BOM yet — import a take-off on the BIM Import screen first.', 'እስካሁን በBOM ውስጥ የሚካተት ነገር የለም — መጀመሪያ በBIM ማስገቢያ ገጽ ተከፋፍሎ መውሰድ ያስገቡ።', "Amma BOM keessa galchuuf waan hin jiru — duraan fuula BIM Import irratti baay'ina galmoofame galchi."],
  ['BOM generated and saved.', 'BOM ተዘጋጅቶ ተቀምጧል።', "BOM ijaaramee olkaa'ame."],
  ['Rates saved — {priced} of {lines} lines now priced.', 'ዋጋዎች ተቀምጠዋል — ከ{lines} መስመሮች {priced} አሁን በዋጋ ተገምተዋል።', "Gatiin olkaa'ame — sararoota {lines} keessaa {priced} amma gatii qabu."],
];

export default entries;
