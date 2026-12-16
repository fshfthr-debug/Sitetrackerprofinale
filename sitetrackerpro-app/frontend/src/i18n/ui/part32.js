// Programme schedule (WBS) screen.
//
// Rows are [English, Amharic, Afaan Oromoo]. Anything left out falls back to English, so a
// missing line never shows a blank label. Construction words are the ones used on an Ethiopian
// site rather than a literal dictionary translation.
const entries = [
  ['Schedule & WBS', 'የሥራ መርሐ ግብር እና WBS', 'Sagantaa hojii fi WBS'],
  ['Delivery · programme', 'አፈጻጸም · መርሐ ግብር', 'Raawwii · sagantaa'],
  ['Programme schedule', 'የሥራ መርሐ ግብር', 'Sagantaa hojii'],
  [
    'The plan the site is measured against: tasks, dates and weights imported from Microsoft Project, kept next to the quantities, progress and payments recorded here.',
    'ጣቢያው የሚለካበት እቅድ፡ ከMicrosoft Project የገቡ ተግባራት፣ ቀናትና ክብደቶች፣ ከዚህ የተመዘገቡ ብዛቶች፣ እድገትና ክፍያዎች ጎን ለጎን።',
    'Karoora iddoon itti safaramu: hojiiwwan, guyyaa fi ulfina Microsoft Project irraa galan, baay\'ina, guddina fi kaffaltii asitti galmeeffaman waliin.'
  ],
  ['Import Microsoft Project XML', 'የMicrosoft Project XML አስገባ', 'XML Microsoft Project galchi'],
  ['Importing…', 'በማስገባት ላይ…', 'Galfamaa jira…'],
  ['Importing a new file replaces the current programme.', 'አዲስ ፋይል ማስገባት የአሁኑን መርሐ ግብር ይተካል።', 'Faayilii haaraa galchuun sagantaa ammaa bakka buusa.'],
  ['In Microsoft Project choose File > Save As, then XML Format (*.xml).', 'በMicrosoft Project ውስጥ File > Save As ከዚያ XML Format (*.xml) ይምረጡ።', 'Microsoft Project keessatti File > Save As, sana booda XML Format (*.xml) filadhu.'],
  ['Choose the .xml file', 'የ.xml ፋይሉን ይምረጡ', 'Faayilii .xml filadhu'],
  ['Tasks', 'ተግባራት', 'Hojiiwwan'],
  ['Activities', 'እንቅስቃሴዎች', 'Gochaawwan'],
  ['Milestones', 'የምዕራፍ ጫፎች', 'Milkaawwan'],
  ['Milestones done', 'የተጠናቀቁ ምዕራፎች', 'Milkaawwan xumuraman'],
  ['Plan window', 'የእቅድ ጊዜ', 'Yeroo karooraa'],
  ['Percent complete', 'የተጠናቀቀ በመቶኛ', 'Dhibbeentaa xumurame'],
  ['Overdue', 'የተዘገዩ', 'Duubatti hafan'],
  ['Task', 'ተግባር', 'Hojii'],
  ['WBS', 'WBS', 'WBS'],
  ['Duration', 'ቆይታ', 'Turtii'],
  ['Start', 'መጀመሪያ', 'Jalqaba'],
  ['Finish', 'ማብቂያ', 'Xumura'],
  ['Predecessors', 'ቀዳሚ ተግባራት', 'Hojiiwwan duraanii'],
  ['Days', 'ቀናት', 'Guyyaa'],
  ['No programme yet', 'እስካሁን መርሐ ግብር የለም', 'Hanga ammaatti sagantaan hin jiru'],
  [
    'Import the plan once from Microsoft Project and every review meeting starts from the same dates.',
    'እቅዱን አንድ ጊዜ ከMicrosoft Project ያስገቡ፤ ከዚያ ሁሉም የግምገማ ስብሰባ ከዚሁ ቀናት ይጀምራል።',
    'Karoora yeroo tokko Microsoft Project irraa galchi; sana booda walgahiin gamaaggamaa hundi guyyaa kana irraa jalqaba.'
  ],
  ['Programme imported', 'መርሐ ግብሩ ገብቷል', 'Sagantaan galeera'],
  ['The programme could not be imported.', 'መርሐ ግብሩን ማስገባት አልተቻለም።', 'Sagantaa galchuun hin danda\'amne.'],
  ['No project is active. Choose one from the project list in the top bar.', 'ንቁ የሆነ ፕሮጀክት የለም። ከላይኛው አሞሌ ካለው ዝርዝር አንዱን ይምረጡ።', 'Pirojektii hojiirra jiru hin jiru. Tarree bantii olii irraa tokko filadhu.'],
  ['Export the plan in Microsoft Project as XML, then import it here.', 'እቅዱን በMicrosoft Project እንደ XML ያውጡ፣ ከዚያ እዚህ ያስገቡ።', 'Karoora Microsoft Project keessatti XML godhii baasi, sana booda asitti galchi.']
];

export default entries;
