// Final sweep, part 2: the sign-in and project form labels, the shell's accessible names,
// the BIM viewer toolbar and property panel, and the GIS select placeholders.
// Rows are [English, Amharic, Afaan Oromo]; Tigrinya pairs are in ti.js.

const entries = [
  ['Open projects', 'ፕሮጀክቶችን ክፈት', 'Pirojektiiwwan bani'],
  ['Work email', 'የስራ ኢሜይል', 'Imeelii hojii'],
  ['New password', 'አዲስ የይለፍ ቃል', 'Jecha darbii haaraa'],
  ['Point', 'ነጥብ', 'Qabxii'],
  ['Loading model components…', 'የሞዴል ክፍሎችን በመጫን ላይ…', "Kutoota moodeelaa fe'aa jira…"],
  ['Import a take-off on BIM Import and each component will appear here as a block.', 'በBIM Import ላይ take-off አስገቡ፤ እያንዳንዱ ክፍል እዚህ እንደ ብሎክ ይታያል።', "BIM Import irratti take-off galchi; kutaan tokkoon tokkoon as blookii ta'ee mul'ata."],
  ['Live twin', 'ቀጥታ ትዊን', 'Twin kallattii'],
  ['Select a project from the portfolio to open its connected records.', 'የተገናኙትን መዝገቦች ለመክፈት ከፖርትፎሊዮ ፕሮጀክት ይምረጡ።', 'Galmeewwan hidhaman banuuf poortfooliyoo keessaa pirojektii filadhu.'],
  ['Portfolio / new record', 'ፖርትፎሊዮ / አዲስ መዝገብ', 'Poortfooliyoo / galmee haaraa'],
  ['Name and location are required.', 'ስምና ቦታ ያስፈልጋሉ።', 'Maqaan fi bakki barbaachisa.'],
  ['New', 'አዲስ', 'Haaraa'],
  ['Project name', 'የፕሮጀክት ስም', 'Maqaa pirojektii'],
  ['e.g. Bole mixed-use development', 'ለምሳሌ፦ የቦሌ የተቀላቀለ አገልግሎት ልማት', 'Fakkeenyaaf: misooma Bolee walitti makame'],
  ['Scope, client and the decisions this record supports.', 'ስፋት፣ ደንበኛና ይህ መዝገብ የሚደግፋቸው ውሳኔዎች።', 'Hammangina, maamila fi murtee galmeen kun deeggarsu.'],
  ['Location', 'ቦታ', 'Bakka'],
  ['The record is ready for evidence.', 'መዝገቡ ለማስረጃ ዝግጁ ነው።', 'Galmeen ragaaf qophiidha.'],
  ['Import the take-off', 'take-off አስገባ', 'take-off galchi'],
  ['Survey control points and GIS layers locate the work.', 'የዳሰሳ መቆጣጠሪያ ነጥቦችና የGIS ንብርብሮች ስራውን ያስቀምጣሉ።', "Qabxiiwwan to'annoo qorannoo fi qoxxiiwwan GIS hojii bakka buusu."],
  ['Spend and completion drive the commercial view.', 'ወጪና ማጠናቀቅ የንግድ እይታውን ይመራሉ።', 'Baasiifi xumurri ilaala daldalaa geggeessa.'],
  ['Used for every cost comparison.', 'ለእያንዳንዱ የወጪ ንጽጽር ያገለግላል።', 'Faankishinii gatii hundaaf oola.'],
  ['m², kg, pcs', 'ሜ²፣ ኪግ፣ ፍሬ', 'm², kg, pcs'],
  ['Progress and budget used over time', 'በጊዜ ሂደት የተጠቀመ እድገትና በጀት', 'Guddina fi baajata yeroo waliin fayyadame'],

  // Shell: accessible names and the product subtitle.
  ['Infrastructure intelligence', 'የመሰረተ ልማት ግንዛቤ', "Hubannoo bu'uuraaleessaa"],
  ['Site AI assistant', 'የጣቢያ AI ረዳት', 'Gargaaraa AI bakka'],
  ['Message Site AI', 'ለጣቢያ AI መልእክት', 'AI bakkaaf ergaa'],
  ['Send message', 'መልእክት ላክ', 'Ergaa ergi'],
  ['Open Site AI chat', 'የጣቢያ AI ውይይት ክፈት', 'Chat AI bakka bani'],

  // BIM viewer toolbar.
  ['Show all', 'ሁሉንም አሳይ', 'Hunda agarsiisi'],
  ['Ground only', 'መሬት ብቻ', 'Lafa qofa'],
  ['A real clipping plane on every material — only geometry in front of it is drawn.', 'በእያንዳንዱ ቁሳቁስ ላይ እውነተኛ የመቁረጫ ገጽ — ከፊቱ ያለው ጂኦሜትሪ ብቻ ይሳላል።', "Meeshaa hunda irratti dirree muraa dhugaa — ji'oomitiriin fuuldura jiru qofa kaafama."],
  ['Fit', 'አስማር', 'Walsimu'],
  ['Front', 'ፊት', 'Fuuldura'],
  ['Side', 'ጎን', 'Cinaachaa'],
  ['Top', 'ላይ', 'Gubbaa'],
  ['Select', 'ምረጥ', 'Filadhu'],
  ['Measure', 'ለካ', 'Safari'],
  ['Wireframe', 'የሽቦ ማዕቀፍ', 'Firaamii wayaa'],
  ['Edges', 'ጠርዞች', 'Qarqara'],
  ['Ghost', 'ግልጽ ጥላ', 'Gaaddisa ifa'],

  // BIM viewer property panel.
  ['Schema', 'እቅድ', 'Caasaa'],
  ['Size', 'መጠን', 'Hanga'],
  ['Elements', 'ንጥረ ነገሮች', 'Elementoota'],
  ['Meshes', 'መሽ', 'Meeshiiwwan'],
  ['Storeys', 'ፎቆች', 'Darbiiwwan'],
  ['Unit', 'አሃድ', 'Safartuu'],
  ['Extent', 'ስፋት', "Bal'ina"],
  ['Name', 'ስም', 'Maqaa'],
  ['IFC type', 'የIFC ዓይነት', 'Gosa IFC'],
  ['GlobalId', 'GlobalId', 'GlobalId'],
  ['Storey', 'ፎቅ', 'Darbii'],
  ['Material', 'ቁሳቁስ', 'Meeshaa'],
  ['Geometry', 'ጂኦሜትሪ', "Ji'oomitirii"],
  ['imported from IFC', 'ከIFC የገባ', 'IFC irraa galmeeffame'],
  ['imported from glTF', 'ከglTF የገባ', 'glTF irraa galmeeffame'],
  ['Volume', 'መጠን', 'Hajja'],
  ['Length', 'ርዝመት', 'Dheerina'],
  ['Weight', 'ክብደት', 'Ulfaatina'],
  ['No property sets on this element.', 'በዚህ ንጥረ ነገር ላይ የባህሪ ስብስቦች የሉም።', 'Elementii kana irratti walitti qabaa amaloota hin jiru.'],
  ['Item', 'ንጥል', 'Meeshaa'],
  ['Qty', 'ብዛት', "Baay'ina"],
  ['Quantities go to {name}, the active project in the top bar.', 'ብዛቶች ወደ {name} ይሄዳሉ፣ በላይኛው አሞሌ ያለው ንቁ ፕሮጀክት።', "Baay'inni {name} deema, pirojektii socho'aa barruu gubbaa jiru."],
  ['None yet. Use Measure, then click two points.', 'እስካሁን የለም። Measure ይጠቀሙ፣ ከዚያ ሁለት ነጥቦችን ይጫኑ።', 'Ammas hin jiru. Measure fayyadami, sana booda qabxiiwwan lama tuqi.'],
  ['point to point', 'ከነጥብ ነጥብ', 'qabxiirra qabxii'],

  // GIS select placeholders.
  ['-- Select workspace --', '-- የስራ ቦታ ይምረጡ --', '-- Iddo hojii filadhu --'],
  ['-- Dataset --', '-- ዳታሴት --', '-- Daataaseetii --'],
  ['layers', 'ንብርብሮች', 'Qoxxiiwwan'],
  ['-- choose CRS --', '-- CRS ይምረጡ --', '-- CRS filadhu --'],
  ['-- choose point --', '-- ነጥብ ይምረጡ --', '-- qabxii filadhu --'],
  ['{blocks} blocks · {phases} {word}', '{blocks} ብሎኮች · {phases} {word}', 'Blookii {blocks} · {phases} {word}'],

  // Column guide on the survey point import.
  ['Required:', 'ያስፈልጋል፦', 'Barbaachisa:'],
  [', coordinates and', '፣ መጋጠሚያዎችና', ', koordineetii fi'],
  ['Use', 'ይጠቀሙ', 'Fayyadami'],
  ['or, for a projected CRS,', 'ወይም፣ ለተጣራ CRS፣', 'ykn, CRS pirojektiif,'],
  ['Add', 'ጨምር', 'Dabali'],
  ['(yes/no) to mark benchmarks. Rows are converted to EPSG:4326; elevations are never converted.', '(አዎ/አልበል) መለኪያዎችን ለመለየት። ረድፎች ወደ EPSG:4326 ይቀየራሉ፤ ከፍታዎች ፈጽሞ አይቀየሩም።', "(eeyyee/lakki) qindeessituu mallattoof. Tarreen gara EPSG:4326 jijjiirama; olka'iinsi gonkumaa hin jijjiiramu."],

  // Record links on the twin.
  ['Inspections', 'ምርመራዎች', "Sakatta'iiwwan"],
  ['Photos', 'ፎቶዎች', 'Suuraawwan'],
  ['Documents', 'ሰነዶች', 'Galmeewwan']
];

export default entries;
