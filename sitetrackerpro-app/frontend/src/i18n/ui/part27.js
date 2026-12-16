// Risk & fraud screen: the live market-rate note, the scoring factors the server returns,
// and the counters in the summary tiles.

const entries = [
  ['Filled from {region}: 14-day median {price} from {evidence}.', 'ከ{region} የተሞላ፦ የ14 ቀን መካከለኛ {price} ከ{evidence}።', 'Kan {region} guutame: giddu-galeessa guyyaa 14 {price} {evidence} irraa.'],
  ['Filled from {region}: 14-day median {price} from {evidence}, plus the {pct}% credit tolerance.', 'ከ{region} የተሞላ፦ የ14 ቀን መካከለኛ {price} ከ{evidence}፣ ከዚህ በላይ የ{pct}% የዱቤ ልዩነት።', 'Kan {region} guutame: giddu-galeessa guyyaa 14 {price} {evidence} irraa, dabalataan qooda liqii {pct}%.'],
  ['{n} verified supplier quote', '{n} የተረጋገጠ የአቅራቢ ዋጋ', "{n} gatii dhiyeessaa mirkanaa'e"],
  ['{n} verified supplier quotes', '{n} የተረጋገጡ የአቅራቢ ዋጋዎች', "{n} gatiiwwan dhiyeessitoota mirkanaa'an"],
  ['{n} Conmart listing', '{n} የConmart ዝርዝር', '{n} tarreeffama Conmart'],
  ['{n} Conmart listings', '{n} የConmart ዝርዝሮች', '{n} tarreeffamoota Conmart'],
  ['Measured value, tolerance and contribution.', 'የተለካ እሴት፣ መቻቻልና አስተዋጽኦ።', 'Gatii safarame, obsa fi gumaacha.'],
  ['{points} of {max}', '{points} ከ{max}', '{points} {max} keessaa'],
  ['of {total}', 'ከ{total}', '{total} keessaa'],
  ['{pct}% total', '{pct}% ጠቅላላ', '{pct}% waliigala'],
  ['Unit price vs market price', 'የአንድ ክፍል ዋጋ ከገበያ ዋጋ ጋር', 'Gatii tokkoon tokkoon gatii gabaa waliin'],
  ['Delivered quantity vs expected quantity', 'የተላለፈ ብዛት ከተጠበቀ ብዛት ጋር', "Baay'ina dhiyaate baay'ina eegame waliin"],
  ['Delivery date vs expected date', 'የማድረሻ ቀን ከተጠበቀው ቀን ጋር', 'Guyyaa dhiyeessii guyyaa eegame waliin'],
  ['Inside the {tolerance}{unit} tolerance - no points.', 'ከ{tolerance}{unit} መቻቻል ውስጥ — ነጥብ የለም።', 'Obsa {tolerance}{unit} keessatti — qabxii hin jiru.'],
  ['Scores from {tolerance}{unit}; reaches the full {cap} points at {saturation}{unit}.', 'ከ{tolerance}{unit} ጀምሮ ይመዘናል፤ ሙሉ {cap} ነጥቡን የሚደርሰው በ{saturation}{unit} ነው።', 'Kan {tolerance}{unit} irraa qabxii argata; qabxii guutuu {cap} {saturation}{unit} irratti argata.'],
  ['Invoiced below market price - no overcharge to flag.', 'ከገበያ ዋጋ በታች የተሓተመ — የሚታወቅ ትርፍ የለም።', 'Gatii gabaa gadii irratti baafame — dabalataan hin jiru.'],
];

export default entries;
