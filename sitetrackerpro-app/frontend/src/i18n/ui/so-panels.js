// Somali phrases for the risk & fraud panel, the map and model panel labels and their
// empty states. Pairs are [English, Somali]; anything missing stays English.
const somaliPanels = [
  // Risk & fraud scoring notes (part27).
  ['Filled from {region}: 14-day median {price} from {evidence}.', 'Waxaa laga buuxiyey {region}: dhexdhexaadka 14-maalmood {price} laga helay {evidence}.'],
  ['Filled from {region}: 14-day median {price} from {evidence}, plus the {pct}% credit tolerance.', 'Waxaa laga buuxiyey {region}: dhexdhexaadka 14-maalmood {price} laga helay {evidence}, oo lagu daray dulqaadka deynta {pct}%.'],
  ['{n} verified supplier quote', '{n} qiimo alaab-qeybiye la xaqiijiyey'],
  ['{n} verified supplier quotes', '{n} qiimooyin alaab-qeybiyeyaal la xaqiijiyey'],
  ['{n} Conmart listing', '{n} liis Conmart'],
  ['{n} Conmart listings', '{n} liisas Conmart'],
  ['Measured value, tolerance and contribution.', 'Qiimaha la qiyaasay, dulqaadka iyo wax-ku-biirinta.'],
  ['{points} of {max}', '{points} ka mid ah {max}'],
  ['of {total}', 'ka mid ah {total}'],
  ['{pct}% total', '{pct}% wadarta'],
  ['Unit price vs market price', 'Qiimaha unugga marka la barbardhigo qiimaha suuqa'],
  ['Delivered quantity vs expected quantity', 'Xadiga la keenay marka la barbardhigo xadiga la filayey'],
  ['Delivery date vs expected date', 'Taariikhda keenista marka la barbardhigo taariikhda la filayey'],
  ['Inside the {tolerance}{unit} tolerance - no points.', 'Gudaha dulqaadka {tolerance}{unit} — dhibco ma jiraan.'],
  ['Scores from {tolerance}{unit}; reaches the full {cap} points at {saturation}{unit}.', 'Dhibco wuxuu bilaabaa {tolerance}{unit}; dhibcaha buuxa {cap} wuxuu gaaraa {saturation}{unit}.'],
  ['Invoiced below market price - no overcharge to flag.', 'Waxaa lagu qoray qiimo ka hooseeya qiimaha suuqa — xad-dhaaf la calaamadiyo ma jiro.'],

  // Panel labels and empty states on the map and model screens (part13).
  ['Map', 'Khariidad'],
  ['OSM explorer', 'Baare OSM'],
  ['Georeferencing', 'Joomatari-tixraac'],
  ['Inspector', 'Baare'],
  ['Take-off chart', 'Shaxda qiyaasta'],
  ['3D viewer', 'Bandhigga 3D'],
  ['Send to app', 'U dir app-ka'],
  ['Download take-off CSV', 'Soo deji CSV qiyaasta'],
  ['Run clash check', 'Socodsii hubinta isku-dhaca'],
  ['Save view', 'Kaydi muuqaalka'],
  ['Choose a workspace above.', 'Ka dooro goob shaqo kore.'],
  ['Load an IFC model to see its storeys.', 'Soo rar moodel IFC si aad u aragto dabaqyadiisa.'],
  ['No model loaded.', 'Ma jiro moodel la soo raray.'],
  ['Click an element in the 3D view.', 'Riix qayb ku jirta bandhigga 3D.'],
  ['Load an IFC model to build a take-off.', 'Soo rar moodel IFC si aad u dhisto qiyaas.'],
  ['Open an IFC, GLB or glTF file to view the model', 'Fur fayl IFC, GLB ama glTF si aad u aragto moodelka'],
  ["No processed DEM for this project. Upload one in the 3D viewer's terrain card.", 'Ma jiro DEM la habeeyey mashruucan. Soo geli mid kaarka dhulka ee bandhigga 3D.'],
  ['No survey control points yet. Import them in the Survey GIS tab.', 'Weli ma jiro dhibcaha kontoroolka sahanka. Soo geli tabka Sahanka GIS.']
];

export default somaliPanels;
