'use strict';
/**
 * Amharic and Afaan Oromo names for the Ethiopian standard materials.
 *
 * The English record is the key: the translation is attached to a row by matching
 * material_type, so the 80+ existing records keep their ids, quantities, costs and notes —
 * only two optional columns are filled in. A material somebody added locally is left
 * untouched (and can be searched by its English name as before).
 *
 * Translations are supplied for the whole standard library. Where a term is a loanword in
 * common site use (OPC, PVC, CMU) it is written the way a supervisor would say it rather
 * than forced into an invented word: a wrong translation on a purchase order is worse than
 * a recognised loanword.
 */

const MATERIAL_NAMES = {
  // ---------------------------------------------------------------- Finishes
  'Aluminum Window Frame': { am: 'የአሉሚኒየም መስኮት ፍሬም', om: 'Firaamii foddaa aluumiiniyamii' },
  'Ceramic Tiles (Floor)': { am: 'የሴራሚክ ወለል ሰድላ', om: 'Sallaa lafa seeraamikii' },
  'Ceramic Tiles (Wall)': { am: 'የሴራሚክ ግድግዳ ሰድላ', om: 'Sallaa dallaa seeraamikii' },
  'Clear Glass': { am: 'ግልጽ መስታወት', om: 'Gilaasii ifaa' },
  'Door Frame (Wood)': { am: 'የእንጨት በር ፍሬም', om: 'Firaamii balbalaa muka' },
  'Paint (Emulsion)': { am: 'ቀለም (ኢሙልሽን)', om: 'Halluu (emulshinii)' },
  'Suspended Ceiling Material': { am: 'ተንጠልጣይ ጣሪያ ቁሳቁስ', om: 'Meeshaa bantii fannifamaa' },
  'Wood Flooring (Parquet)': { am: 'የእንጨት ወለል (ፓርኬት)', om: 'Lafa muka (paarkeetii)' },
  'Wooden Door': { am: 'የእንጨት በር', om: 'Balbala muka' },

  // -------------------------------------------------------------- Foundation
  'Blinding Concrete (100mm)': { am: 'የብሊንዲንግ ኮንክሪት (100 ሚሜ)', om: 'Konkiriitii haguuggii (mm 100)' },
  'Cement (Type I OPC)': { am: 'ሲሚንቶ (ዓይነት 1 OPC)', om: 'Simintoo (gosa 1 OPC)' },
  'Form Work Lumber': { am: 'የፎርም ወርክ እንጨት', om: 'Muka fooromaa' },
  'Gravel (Coarse Aggregate)': { am: 'ጠጠር (ወፍራም ስብስብ)', om: 'Dhagaa (agriigaatii gurraacha)' },
  'PCC Base Course': { am: 'ፒሲሲ የመሠረት ንጣፍ', om: 'PCC boqonnaa bu\'uuraa' },
  'Rebar Steel (Y12)': { am: 'የማጠናከሪያ ብረት (Y12)', om: 'Sibiila jajjabeessaa (Y12)' },
  'Sand (Foundation Grade)': { am: 'አሸዋ (የመሠረት ደረጃ)', om: 'Cirracha (sadarkaa bu\'uuraa)' },

  // -------------------------------------------------------------- Structural
  'Beam Rebar (Y12)': { am: 'የቢም ማጠናከሪያ ብረት (Y12)', om: 'Sibiila jajjabeessaa (beam) Y12' },
  'Cement for Structure': { am: 'ለመዋቅር ሲሚንቶ', om: 'Simintoo ijaarsaa' },
  'Coarse Aggregate (20mm)': { am: 'ወፍራም ስብስብ (20 ሚሜ)', om: 'Agriigaatii gurraacha (mm 20)' },
  'Column Rebar (Y16)': { am: 'የአምድ ማጠናከሪያ ብረት (Y16)', om: 'Sibiila jajjabeessaa utubaa (Y16)' },
  'M Sand (Concrete)': { am: 'ኤም አሸዋ (ኮንክሪት)', om: 'Cirracha M (konkiriitii)' },
  'Slab Rebar (Y10)': { am: 'የስላብ ማጠናከሪያ ብረት (Y10)', om: 'Sibiila jajjabeessaa (slab) Y10' },
  'Steel Reinforcement Mesh': { am: 'የብረት ማጠናከሪያ መረብ', om: 'Sibiila jajjabeessaa (mesh)' },
  'Structural Steel Beams': { am: 'የመዋቅር ብረት ቢሞች', om: 'Sibiila ijaarsaa (steel beams)' },

  // ----------------------------------------------------------------- Masonry
  'Burnt Clay Bricks': { am: 'የተጋገረ የሸክላ ጡብ', om: 'Xurree suphee gubame' },
  'CMU Blocks (400×200×200)': { am: 'ሲኤምዩ ብሎኮች (400×200×200)', om: 'Bilookii CMU (400×200×200)' },
  'Cement Mortar': { am: 'የሲሚንቶ ሞርታር', om: 'Mortar simintoo' },
  'Plaster Cement': { am: 'የፕላስተር ሲሚንቶ', om: 'Simintoo plastaaraa' },
  'Plaster Sand': { am: 'የፕላስተር አሸዋ', om: 'Cirracha plastaaraa' },
  'Sand for Mortar': { am: 'ለሞርታር አሸዋ', om: 'Cirracha mortar' },

  // ----------------------------------------------------------------- Roofing
  'Bituminous Waterproofing': { am: 'ቢትዩሚን የውሃ መከላከያ', om: 'Bituumeenii bishaan dhorkaa' },
  'Concrete Roofing Tiles': { am: 'የኮንክሪት ጣሪያ ሰድላ', om: 'Sallaa bantii konkiriitii' },
  'Corrugated GI Sheets': { am: 'ቆርቆሮ (GI) ሉህ', om: 'Baalii qorqorroo (GI)' },
  'Fasteners/Screws': { am: 'መቀርቀሪያ/ስክሩዎች', om: 'Nyaara/iskiruu' },
  'Mild Steel Roof Trusses': { am: 'የጣሪያ ብረት ትራስ', om: 'Sibiila bantii (truss)' },
  'Ridge Caps': { am: 'የጣሪያ ሪጅ ሽፋን', om: 'Qarqara bantii (ridge)' },

  // ------------------------------------------------------------------ Safety
  'Emergency Exit Signage': { am: 'የአደጋ መውጫ ምልክት', om: 'Mallattoo ba\'uu hatattamaa' },
  'Fire Extinguisher (ABC)': { am: 'የእሳት ማጥፊያ (ABC)', om: 'Dhaamsituu ibiddaa (ABC)' },
  'Safety Paint (Yellow)': { am: 'የደህንነት ቀለም (ቢጫ)', om: 'Halluu nageenyaa (keelloo)' },
  'Safety Sand Bins': { am: 'የደህንነት አሸዋ ሳጥን', om: 'Saanduqii cirracha nageenyaa' },
  'Steel Handrails': { am: 'የብረት የእጅ መድረክ', om: 'Harka qabduu sibiilaa' },

  // --------------------------------------------------------------------- MEP
  'Copper Pipe (DN20)': { am: 'የመዳብ ቧንቧ (DN20)', om: 'Ujummoo sibiila diimaa (DN20)' },
  'Distribution Board (63A)': { am: 'የኤሌክትሪክ ማከፋፈያ ቦርድ (63A)', om: 'Boordii raabsaa (63A)' },
  'Electrical Cable (2.5mm²)': { am: 'የኤሌክትሪክ ኬብል (2.5 ሚሜ²)', om: 'Keebilii ellektirikii (mm² 2.5)' },
  'Electrical Conduit (25mm)': { am: 'የኤሌክትሪክ ቱቦ (25 ሚሜ)', om: 'Ujummoo ellektirikii (mm 25)' },
  'Light Outlets': { am: 'የመብራት መውጫዎች', om: 'Bu\'aa ibsaa' },
  'PVC Pipe (50mm)': { am: 'ፒቪሲ ቧንቧ (50 ሚሜ)', om: 'Ujummoo PVC (mm 50)' },
  'Power Outlets': { am: 'የኃይል መውጫዎች', om: 'Bu\'aa humnaa' },
  'Sanitary Fixtures Set': { am: 'የሳኒታሪ መገልገያ ስብስብ', om: 'Setii meeshaa qulqullinaa' },
  Switches: { am: 'ስዊቾች', om: 'Swiichii' },
  'Water Meter': { am: 'የውሃ መለኪያ', om: 'Madaallii bishaanii' }
};

/** The two names for a material, or empty strings when this build has no translation. */
function namesFor(materialType) {
  const entry = MATERIAL_NAMES[String(materialType || '').trim()];
  return entry ? { am: entry.am, om: entry.om } : { am: null, om: null };
}

/**
 * Add the optional columns and fill them in for the standard library.
 *
 * COALESCE on the way in means an edited translation is never overwritten by a later boot,
 * and rows whose material_type has no entry here simply keep both columns NULL — which the
 * interface treats as "English only", not as an error.
 */
async function ensureMaterialsBilingual(pool) {
  for (const table of ['materials_ethiopian_standards', 'materials_custom']) {
    await pool.query(`ALTER TABLE IF EXISTS ${table} ADD COLUMN IF NOT EXISTS name_am VARCHAR(255)`);
    await pool.query(`ALTER TABLE IF EXISTS ${table} ADD COLUMN IF NOT EXISTS name_om VARCHAR(255)`);
  }

  const english = Object.keys(MATERIAL_NAMES);
  if (!english.length) return;
  const amharic = english.map(name => MATERIAL_NAMES[name].am);
  const oromo = english.map(name => MATERIAL_NAMES[name].om);

  await pool.query(
    `UPDATE materials_ethiopian_standards AS m
        SET name_am = COALESCE(m.name_am, v.name_am),
            name_om = COALESCE(m.name_om, v.name_om)
       FROM (SELECT * FROM unnest($1::text[], $2::text[], $3::text[]) AS t(material_type, name_am, name_om)) AS v
      WHERE lower(btrim(m.material_type)) = lower(btrim(v.material_type))`,
    [english, amharic, oromo]
  );
}

module.exports = {
  MATERIAL_NAMES,
  namesFor,
  ensureMaterialsBilingual
};
