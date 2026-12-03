// Somali for the Feature Guide pop-up and its topic summaries (part08).
const somaliGuide = [
  ['Feature guide', 'Hagaha astaamaha'],
  ['of', 'ka mid'],
  ['Why this screen', 'Sababta shaashaddan'],
  ['How to use it', 'Sida loo isticmaalo'],
  ['Watch out for', 'Ka feejigno'],
  ['Open automatically on first visit', 'Si otomaatig ah u fur booqashada koowaad'],
  ['All features', 'Astaamaha oo dhan'],
  ['Next', 'Xiga'],
  ['Got it', 'Waan fahmay'],
  ['here', 'halkan'],
  ['Related features', 'Astaamaha la xiriira'],
  ['Open this feature', 'Fur astaantan'],
  ['Previous feature', 'Astaanta hore'],
  ['Next feature', 'Astaanta xigta'],
  ['Guides explain the screen; the server still enforces roles and validates every record. Press', 'Hagayaashu waxay sharaxaan shaashadda; server-ku wali wuxuu dhaqangeliyo doorarka oo hubiyaa diiwaan kasta. Riix'],
  ['at any time to reopen this guide.', 'waqti kasta si aad hagahan dib u furto.'],

  ['Operations / live portfolio', 'Hawlgallo / xogta tooska ah'],
  ['Overview — one operating picture', 'Dulmarka — hal sawir hawleed'],
  ['The overview joins every project you can see: budgets, field progress, payment-risk flags and site context. Nothing here is entered on this screen; it is assembled from the records further in.', 'Dulmarku wuxuu isku daraa mashruuc kasta oo aad aragto: miisaaniyado, horumarka goobta, calaamadaha khatarta lacag-bixinta iyo duruufaha goobta. Wax halkan laguma geliyo shaashaddan; waxaa laga soo ururiyaa diiwaannada gudaha ku jira.'],

  ['Operations / portfolio register', 'Hawlgallo / diiwaanka xogta'],
  ['Projects — the portfolio register', 'Mashruucyo — diiwaanka xogta'],
  ['Every project is a record with a name, location, budget, client and delivery window. Field, spatial, quantity and commercial records all attach to a project.', 'Mashruuc kastaa waa diiwaan leh magac, goob, miisaaniyad, macmiil iyo waqtiga gudbinta. Diiwaannada goobta, balka, xadiga iyo ganacsiga dhammaantood waxay ku xiran yihiin mashruuc.'],

  ['Projects / record', 'Mashruucyo / diiwaan'],
  ['Project record', 'Diiwaanka mashruuca'],
  ['The single home for a project: identity, location, budget, client and delivery window. Edits here are what the dashboard, the map and the commercial screens read.', 'Hal hoy mashruuca: aqoonsiga, goobta, miisaaniyadda, macmiilka iyo waqtiga gudbinta. Wax ka beddelka halkan ayaa ah waxa akhrinaya shaashadda guud, khariidadda iyo shaashadaha ganacsiga.'],

  ['Projects / create', 'Mashruucyo / abuur'],
  ['Create a project', 'Abuur mashruuc'],
  ['A project must exist before field, spatial or commercial records can be attached to it. Four fields carry the most weight: name, location, budget and delivery window.', 'Mashruuc waa inuu jiraa ka hor inta aan diiwaannada goobta, balka ama ganacsiga lagu xirin. Afar goobood ayaa ugu miisaan badan: magac, goob, miisaaniyad iyo waqtiga gudbinta.'],

  ['Spatial operations / workspace', 'Hawlgallada balka / goobta shaqada'],
  ['Map intelligence across Ethiopia', 'Sirdoonka khariidadda Itoobiya oo dhan'],
  ['A map-first record of layers, terrain, survey control and georeferencing. The Ethiopia coverage panel draws the 11 regional boundaries, national place search and how your portfolio is distributed across the country.', 'Diiwaan khariidad-hore oo lakabyo, dhul, kontoroolka sahanka iyo joomatari-tixraac leh. Guddiga daboolka Itoobiya wuxuu sawiraa 11 xad-gobol, raadinta goobaha qaranka iyo sida xogtaada mashruucyadu dalka ugu qaybsan tahay.'],

  ['Operations / digital twin', 'Hawlgallo / mataan dijitaal'],
  ['Digital twin', 'Mataan dijitaal'],
  ['The three-dimensional view of a project: BIM models, georeferenced CAD drawings and terrain surfaces, with element identity and measurement kept alongside the model.', 'Aragtida saddex-geesoodka ah ee mashruuca: moodelada BIM, sawirada CAD ee joomatari-tixraaca leh iyo dusha dhulka, iyadoo aqoonsiga qaybaha iyo qiyaasidda ay moodelka la socdaan.'],

  ['Delivery / field survey', 'Gudbin / sahanka goobta'],
  ['Field survey — control points', 'Sahanka goobta — dhibcaha kontoroolka'],
  ['Control points are the measured reference for everything else. Each point carries coordinates, a status and a description, and is exported to CSV for the instrument.', 'Dhibcaha kontoroolka waa tixraaca la qiyaasay ee wax kasta oo kale. Dhibic kastaa waxay qaaddaa isku-duwayaal, xaalad iyo sharaxaad, waxaana loo dhoofiyaa CSV qalabka.'],

  ['Delivery / measurement', 'Gudbin / qiyaasid'],
  ['Quantity survey', 'Qiyaasidda xadiga'],
  ['Measured quantities by item, with rates. This is the bridge between what was built and what can be paid for.', 'Xadiga la qiyaasay shay kasta, oo qiimayaal la socda. Kani waa buundada u dhaxaysa waxa la dhisay iyo waxa lacag loo bixin karo.'],

  ['Delivery / progress and budget', 'Gudbin / horumar iyo miisaaniyad'],
  ['Progress & budget', 'Horumar & miisaaniyad'],
  ['Physical progress against money spent. A project can be behind schedule, ahead of spend, or both — this screen shows which.', 'Horumarka jirka ah iyo lacagta la kharash gareeyay. Mashruucu wuu dib u dhigi karaa jadwalka, wuu ka hor mari karaa kharashka, ama labadaba — shaashaddani waxay muujinaysaa midka.'],

  ['Assurance / payment risk', 'Xaqiijin / khatarta lacag-bixinta'],
  ['Risk & fraud', 'Khatar & khiyaano'],
  ['Payment-risk flags assembled from progress, quantities, materials and survey records. Each flag is a reason to look before certifying, not a verdict.', 'Calaamadaha khatarta lacag-bixinta oo laga soo ururiyey horumarka, xadiga, agabka iyo diiwaannada sahanka. Calaamad kastaa waa sabab la eego ka hor xaqiijinta, ma aha go’aan.'],

  ['Reference / Ethiopian standards', 'Tixraac / heerarka Itoobiya'],
  ['Materials library', 'Kaydka agabka'],
  ['Standard material costs and quantities for Ethiopian construction, alongside project-specific rates. Used to price quantities and to sense-check a rate.', 'Kharashka iyo xadiga agabka caadiga ah ee dhismaha Itoobiya, oo ay la socdaan qiimayaasha mashruuca. Waxaa loo isticmaalaa qiimaynta xadiga iyo hubinta qiimaha.'],

  ['Workspace / models', 'Goob shaqo / moodelada'],
  ['BIM import', 'Soo-gelinta BIM'],
  ['Bring IFC models into a project so elements, storeys and quantities can be inspected in the digital twin.', 'Soo geli moodelada IFC mashruuc si qaybaha, dabaqyada iyo xadiga loogu eego mataanka dijitaalka.'],

  ['Workspace / access control', 'Goob shaqo / xakamaynta gelitaanka'],
  ['One role per account. Viewers read everything, analysts add and edit project data, admins also delete records and assign roles. The API enforces the role, whatever the screen offers.', 'Hal door xisaab kasta. Daawadayaashu wax kasta way akhriyaan, falanqeeyayaashu waxay ku daraan oo tafatiraan xogta mashruuca, maamulayaashuna waxay kaloo tirtiraan diiwaannada oo qoondeeyaan doorarka. API-gu wuxuu dhaqangeliyo doorka, shaashaddu wax kasta ha soo bandhigtay.'],

  ['Account / security', 'Xisaab / amni'],
  ['Account & security', 'Xisaab & amni'],
  ['Rotate your own password. The server verifies the current password and applies the same strength rules the form shows.', 'Beddel furahaaga sirta ah. Server-ku wuxuu hubiyaa furaha hadda oo wuxuu dhaqangeliyaa isla xeerarka xoogga ee foomku muujiyo.'],
  ['Account security', 'Amniga xisaabta']
];

export default somaliGuide;
