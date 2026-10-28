"""
Interactive first-time setup for the HMIS.

Place at:  api/management/commands/seed_initial_data.py

Usage:
    python manage.py seed_initial_data
    python manage.py seed_initial_data --no-flush      # keep existing data (may hit unique clashes)

Flow
----
1. PHASE 1 - interview: you answer every question first (nothing is written yet).
2. PHASE 2 - summary + final confirmation (you must type FLUSH to wipe the DB).
3. PHASE 3 - flush the database, then seed everything in one transaction:
       license -> branches -> departments -> wards & beds -> users ->
       lab / radiology / procedure catalogs -> emergency bays -> insurers ->
       ICD-10 codes (delegates to seed_icd10_codes) ->
       medicines (delegates to seed_medicine_kenya_udate)

Only apps whose models were provided are seeded (api, branches, inpatient,
emergency, insurance, licensing). Add further seed_* functions at the bottom
of Command.SEEDERS for mch, theatre, dialysis, icu, dental, etc.
"""
from datetime import timedelta

from django.conf import settings
from django.core.management import call_command
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.utils import timezone

# ---------------------------------------------------------------------------
# Default data (all prices in KES - edit freely)
# ---------------------------------------------------------------------------
DEFAULT_PASSWORD = "Welcome@123"

DEFAULT_DEPARTMENTS = [
    ("General Outpatient (OPD)", 500),
    ("Internal Medicine", 1200),
    ("Pediatrics", 1000),
    ("Gynecology & Obstetrics", 1500),
    ("Surgery", 1500),
    ("Orthopedics", 1500),
    ("ENT", 1200),
    ("Dental", 1000),
    ("Eye Clinic", 1000),
]

# name, ward_type, gender_restriction, daily_rate, beds, bed prefix
DEFAULT_WARDS = [
    ("General Ward - Male", "GENERAL", "MALE", 1500, 10, "M"),
    ("General Ward - Female", "GENERAL", "FEMALE", 1500, 10, "F"),
    ("Maternity Ward", "MATERNITY", "FEMALE", 2000, 8, "MT"),
    ("Pediatric Ward", "PEDIATRIC", "MIXED", 1500, 8, "P"),
    ("Surgical Ward", "SURGICAL", "MIXED", 2500, 6, "S"),
    ("Isolation Ward", "ISOLATION", "MIXED", 3000, 2, "I"),
    ("Private Wing", "PRIVATE", "MIXED", 5000, 6, "PV"),
    ("ICU", "ICU", "MIXED", 15000, 4, "ICU"),
    ("HDU", "HDU", "MIXED", 8000, 4, "HDU"),
]

def _parse(block):
    """Turn 'CODE|Name|Price' lines into (code, name, price) tuples."""
    rows = []
    for line in block.strip().splitlines():
        code, name, price = line.split("|")
        rows.append((code.strip(), name.strip(), int(price)))
    return rows


LAB_TESTS = _parse("""
CBC|Full Haemogram (CBC)|600
HB|Haemoglobin (Hb)|150
HCT|Haematocrit (PCV)|150
ESR|ESR|250
MPS|Malaria Parasite (BS)|200
MRDT|Malaria Rapid Diagnostic Test|250
BFMP|Blood Film for Morphology|400
RETIC|Reticulocyte Count|400
PLT|Platelet Count|250
WBCD|WBC Differential Count|300
SICKLE|Sickling Test|300
HBELEC|Haemoglobin Electrophoresis|2500
G6PD|G6PD Screening|1200
BGRH|Blood Group & Rhesus|300
CROSSM|Cross-Matching|800
DCT|Direct Coombs Test|900
ICT|Indirect Coombs Test|900
PT|Prothrombin Time (PT)|600
INR|INR|600
APTT|APTT|700
BT|Bleeding Time|200
CT|Clotting Time|200
FIBR|Fibrinogen|1200
DDIM|D-Dimer|2500
FDP|Fibrin Degradation Products|1500
TCT|Thrombin Time|900
FERR|Serum Ferritin|1500
IRON|Serum Iron|800
TIBC|Total Iron Binding Capacity|900
TRANSF|Transferrin|1200
B12|Vitamin B12|2000
FOLATE|Serum Folate|1800
LUPUS|Lupus Anticoagulant|3500
PROTC|Protein C|4000
PROTS|Protein S|4000
ATIII|Antithrombin III|4000
FVIII|Factor VIII Assay|4500
FIX|Factor IX Assay|4500
VWF|Von Willebrand Factor|5000
BMA|Bone Marrow Aspirate Analysis|8000
CD4|CD4 Count|1500
HBF|Fetal Haemoglobin|1800
OFT|Osmotic Fragility Test|1500
MONO|Monospot Test|500
HBPLTS|Platelet Function Test|3000
MCV|Red Cell Indices|300
RBS|Random Blood Sugar|150
FBS|Fasting Blood Sugar|150
PPBS|Post-Prandial Blood Sugar|150
OGTT|Oral Glucose Tolerance Test|800
HBA1C|HbA1c|1200
FRUCT|Fructosamine|1500
UREA|Urea|400
CREAT|Creatinine|400
UEC|Urea, Electrolytes & Creatinine|1500
EGFR|eGFR|500
URIC|Uric Acid|400
NA|Sodium|300
K|Potassium|300
CL|Chloride|300
HCO3|Bicarbonate|300
CA|Calcium (Total)|400
CAION|Ionised Calcium|900
MG|Magnesium|600
PHOS|Phosphate|500
ALB|Albumin|400
TP|Total Protein|400
TBIL|Total Bilirubin|400
DBIL|Direct Bilirubin|400
BILNEO|Neonatal Bilirubin|500
ALT|ALT (SGPT)|400
AST|AST (SGOT)|400
ALP|Alkaline Phosphatase|400
GGT|Gamma GT|500
LDH|LDH|600
AMYL|Amylase|800
LIPASE|Lipase|1200
CK|Creatine Kinase (CK)|900
CKMB|CK-MB|1200
TROP|Troponin|2000
TROPI|Troponin I (Quantitative)|2500
BNP|BNP|3500
NTBNP|NT-proBNP|4000
MYOG|Myoglobin|1800
HCY|Homocysteine|2500
LFT|Liver Function Tests|1500
RFT|Renal Function Tests|1200
LIPID|Lipid Profile|1200
CHOL|Total Cholesterol|400
TG|Triglycerides|400
HDL|HDL Cholesterol|500
LDL|LDL Cholesterol|500
APOA|Apolipoprotein A1|2000
APOB|Apolipoprotein B|2000
LPA|Lipoprotein (a)|2500
CRP|C-Reactive Protein|800
HSCRP|High-Sensitivity CRP|1500
PCT|Procalcitonin|3500
LACT|Lactate|1200
AMMON|Ammonia|1800
ABG|Arterial Blood Gas|2000
OSMO|Serum Osmolality|1200
CRCL|Creatinine Clearance|900
UACR|Urine Albumin-Creatinine Ratio|1200
UPCR|Urine Protein-Creatinine Ratio|1000
U24PRO|24-Hour Urine Protein|900
U24CR|24-Hour Urine Creatinine|700
U24NA|24-Hour Urine Sodium|600
U24K|24-Hour Urine Potassium|600
U24CA|24-Hour Urine Calcium|700
U24URIC|24-Hour Urine Uric Acid|700
ACP|Acid Phosphatase|900
CHE|Cholinesterase|1500
PTH|Parathyroid Hormone|3500
VITD|Vitamin D (25-OH)|3500
VITA|Vitamin A|3000
VITB1|Vitamin B1 (Thiamine)|3000
VITB6|Vitamin B6|3000
VITC|Vitamin C|2500
VITE|Vitamin E|3000
ZINC|Zinc|2000
COPPER|Copper|2000
CERULO|Ceruloplasmin|2500
UIOD|Urine Iodine|2000
SELEN|Selenium|3000
TSH|TSH|1200
FT3|Free T3|1200
FT4|Free T4|1200
T3|Total T3|1000
T4|Total T4|1000
TFT|Thyroid Function Tests (TSH, FT3, FT4)|2500
ATPO|Anti-TPO Antibodies|2500
ATG|Anti-Thyroglobulin Antibodies|2500
THYROG|Thyroglobulin|3000
PRL|Prolactin|1500
FSH|FSH|1200
LH|LH|1200
EST|Oestradiol (E2)|1500
PROG|Progesterone|1500
TESTO|Testosterone (Total)|1800
FTESTO|Free Testosterone|2500
DHEAS|DHEA-S|2500
OHP17|17-OH Progesterone|3000
ANDRO|Androstenedione|3000
CORT|Cortisol (Morning)|1800
CORTPM|Cortisol (Evening)|1800
ACTH|ACTH|3500
GH|Growth Hormone|3000
IGF1|IGF-1|3500
INSUL|Insulin (Fasting)|2000
CPEP|C-Peptide|2500
AMH|Anti-Mullerian Hormone|4500
BHCG|Beta-hCG (Quantitative)|1500
PREG|Pregnancy Test (Urine)|200
SHBG|SHBG|2500
ALDO|Aldosterone|3500
RENIN|Renin|3500
METAN|Plasma Metanephrines|6000
CALCIT|Calcitonin|3500
PSA|PSA (Total)|1500
FPSA|Free PSA|1800
AFP|Alpha-Fetoprotein (AFP)|1800
CEA|CEA|1800
CA125|CA 125|2500
CA153|CA 15-3|2500
CA199|CA 19-9|2500
NSE|Neuron-Specific Enolase|3500
CYFRA|CYFRA 21-1|3500
HE4|HE4|5000
HIV|HIV Rapid Test|300
HIVELISA|HIV ELISA (4th Generation)|800
HBSAG|Hepatitis B Surface Antigen|500
HBSAB|Hepatitis B Surface Antibody|700
HBCAB|Hepatitis B Core Antibody|900
HBEAG|Hepatitis B e Antigen|900
HBEAB|Hepatitis B e Antibody|900
HAVIGM|Hepatitis A IgM|1200
HAVIGG|Hepatitis A IgG|1200
HCV|Hepatitis C Antibody|800
HEVIGM|Hepatitis E IgM|1500
VDRL|VDRL / Syphilis|300
TPHA|TPHA|600
RPR|RPR|400
WIDAL|Widal Test|400
TYPHI|Typhidot IgM/IgG|900
BRUC|Brucella Agglutination|500
BRUCELISA|Brucella IgG/IgM ELISA|1800
TOXOIGG|Toxoplasma IgG|1500
TOXOIGM|Toxoplasma IgM|1500
RUBIGG|Rubella IgG|1500
RUBIGM|Rubella IgM|1500
CMVIGG|CMV IgG|1500
CMVIGM|CMV IgM|1500
HSV1|Herpes Simplex 1 IgG/IgM|1800
HSV2|Herpes Simplex 2 IgG/IgM|1800
EBVVCA|EBV VCA IgG/IgM|2500
VZVIGG|Varicella Zoster IgG|1800
DENGNS1|Dengue NS1 Antigen|1800
DENGIGM|Dengue IgM/IgG|1800
CHIKV|Chikungunya IgM|2500
RF|Rheumatoid Factor|700
ASOT|ASO Titre|700
ANA|Antinuclear Antibodies (ANA)|2500
DSDNA|Anti-dsDNA|3000
ANCA|ANCA|3500
ENA|ENA Panel|5000
C3|Complement C3|1800
C4|Complement C4|1800
IGG|Immunoglobulin G|1500
IGA|Immunoglobulin A|1500
IGM|Immunoglobulin M|1500
IGE|Total IgE|1800
CCP|Anti-CCP|3000
HLAB27|HLA-B27|5000
ACL|Anticardiolipin Antibodies|3000
AGLIA|Anti-Gliadin Antibodies|2500
TTG|Anti-tTG IgA|3000
AMA|Anti-Mitochondrial Antibodies|3000
ASMA|Anti-Smooth Muscle Antibodies|3000
LKM|Anti-LKM Antibodies|3000
HPYL|H. Pylori Antigen|800
HPYLAB|H. Pylori Antibody|700
COVAG|COVID-19 Rapid Antigen|1500
COVAB|COVID-19 Antibody|1800
CRYAG|Cryptococcal Antigen|2000
QUANTI|Quantiferon-TB Gold|6000
MANTOUX|Mantoux (Tuberculin Skin Test)|500
HYDAT|Hydatid Serology|2000
SCHISTO|Schistosoma Serology|1800
SPEP|Serum Protein Electrophoresis|2500
IMMFIX|Immunofixation Electrophoresis|5000
BJP|Bence Jones Protein|1200
UCS|Urine Culture & Sensitivity|1500
BCS|Blood Culture & Sensitivity|2500
STCS|Stool Culture & Sensitivity|1500
WSCS|Wound Swab Culture & Sensitivity|1500
HVSCS|High Vaginal Swab C&S|1500
URETHCS|Urethral Swab C&S|1500
THRCS|Throat Swab C&S|1500
SPUCS|Sputum Culture & Sensitivity|1500
PUSCS|Pus Swab Culture & Sensitivity|1500
EARCS|Ear Swab Culture & Sensitivity|1500
EYECS|Eye Swab Culture & Sensitivity|1500
SEMCS|Semen Culture & Sensitivity|1500
NASCS|Nasal Swab Culture|1500
CATHCS|Catheter Tip Culture|1500
TISSCS|Tissue Culture & Sensitivity|2000
BFCS|Body Fluid Culture & Sensitivity|2000
ASCCS|Ascitic Fluid Culture|2000
PLEURCS|Pleural Fluid Culture|2000
SYNCS|Synovial Fluid Culture|2000
CSFCS|CSF Culture & Sensitivity|2500
MRSA|MRSA Screen|2000
GRAM|Gram Stain|300
AFB|AFB Smear (ZN Stain)|300
GENEX|GeneXpert MTB/RIF|3500
TBCULT|TB Culture|3500
FUNGCS|Fungal Culture|2000
KOH|KOH Preparation|400
INKIND|India Ink Preparation|500
SKINSC|Skin Scrapings (Fungal)|700
TRICH|Wet Mount (Trichomonas)|300
CHLAMAG|Chlamydia Antigen|1500
NGCS|Gonorrhoea Culture|1500
LEISH|Leishmania Smear|1500
MICROF|Microfilaria Smear|500
SCHOVA|Urine for Schistosoma Ova|300
STOOL|Stool Microscopy (O/C)|250
STOOLOCC|Stool Occult Blood|400
STOOLRS|Stool Reducing Substances|300
STOOLPH|Stool pH|200
STOOLEL|Stool Elastase|3500
STOOLCAL|Faecal Calprotectin|4000
ROTA|Rotavirus Antigen|1500
CDIFF|C. difficile Toxin|2500
CHOLCS|Stool Culture for Cholera|1500
UA|Urinalysis|200
UKET|Urine Ketones|150
UMICRO|Urine Microscopy|250
UPROT|Urine Protein|150
UGLU|Urine Glucose|150
UBILI|Urine Bile Salts & Pigments|250
UCALC|Urine Calcium|400
UOSMO|Urine Osmolality|1200
UELEC|Urine Electrolytes|1000
UMALB|Urine Microalbumin|1000
UDRUG|Urine Drug Screen|2500
SEMEN|Semen Analysis|1500
SEMVIT|Sperm Vitality Test|800
PLEURF|Pleural Fluid Analysis|2000
ASCF|Ascitic Fluid Analysis|2000
SAAG|Serum-Ascites Albumin Gradient|1200
SYNF|Synovial Fluid Analysis|2000
CSFFULL|CSF Full Analysis|3000
CSFCHEM|CSF Protein & Glucose|1200
CSFCELL|CSF Cell Count|800
PERICF|Pericardial Fluid Analysis|2000
SPUTCYT|Sputum Cytology|1500
PAP|Pap Smear|1500
FNAC|Fine Needle Aspiration Cytology|3000
HISTS|Histology (Small Specimen)|4000
HISTL|Histology (Large Specimen)|7000
CYTOF|Fluid Cytology|2500
IHC|Immunohistochemistry (Per Marker)|5000
FROZEN|Frozen Section|8000
DIGOX|Digoxin Level|2500
PHENY|Phenytoin Level|2500
CARBAM|Carbamazepine Level|2500
VALP|Valproate Level|2500
LITH|Lithium Level|2500
VANC|Vancomycin Level|3000
PARA|Paracetamol Level|2000
SALIC|Salicylate Level|2000
ETOH|Blood Alcohol|2000
LEAD|Blood Lead Level|3500
CARBOXY|Carboxyhaemoglobin|2000
METHB|Methaemoglobin|2000
CYCLOS|Cyclosporin Level|4500
TACRO|Tacrolimus Level|4500
HIVVL|HIV Viral Load|4000
HIVDNA|HIV DNA PCR (Early Infant Diagnosis)|3500
HBVDNA|Hepatitis B Viral Load|7000
HCVRNA|Hepatitis C RNA (Viral Load)|8000
COVPCR|COVID-19 PCR|4000
CMVPCR|CMV PCR|6000
EBVPCR|EBV PCR|6000
HPVPCR|HPV DNA Test|5000
CTNG|Chlamydia/Gonorrhoea PCR|4500
STIPCR|STI Multiplex PCR Panel|9000
HSVPCR|HSV PCR|5000
MENPCR|Meningitis Multiplex PCR|10000
KARYO|Karyotype|12000
BRCA|BRCA1/2 Testing|60000
JAK2|JAK2 Mutation|15000
ALLERG|Allergy Panel (Inhalant)|8000
FOODALL|Food Allergy Panel|8000
ANC|Antenatal Profile|3500
PREMAR|Pre-Marital Screening Profile|4000
EXECH|Executive Health Profile|9000
DIABP|Diabetic Profile|3500
CARDP|Cardiac Profile|5000
ARTP|Arthritis Profile|3500
ANAEP|Anaemia Profile|3500
FERTF|Fertility Profile (Female)|9000
FERTM|Fertility Profile (Male)|6000
LIVP|Liver Profile|3000
RENP|Renal Profile|3000
BONEP|Bone Profile|3000
PREOP|Pre-Operative Profile|3500
HEPP|Hepatitis Panel (A, B, C)|3500
STDP|STD Screen (HIV, VDRL, HBsAg)|1200
FEVERP|Fever Profile|2500
TORCH|TORCH Panel|6500
ELEC|Electrolytes (Na, K, Cl)|900
""")

RADIOLOGY_TESTS = [
    ("XR-CHEST", "X-Ray Chest", 1500), ("XR-LIMB", "X-Ray Limb", 1500),
    ("XR-SPINE", "X-Ray Spine", 2000), ("XR-ABD", "X-Ray Abdomen", 1500),
    ("US-ABD", "Ultrasound Abdomen", 2500), ("US-OBS", "Ultrasound Obstetric", 2000),
    ("US-PELV", "Ultrasound Pelvis", 2000), ("ECG", "ECG", 1000),
    ("ECHO", "Echocardiogram", 5000), ("CT-HEAD", "CT Scan Head", 10000),
    ("CT-CHEST", "CT Scan Chest", 12000), ("CT-ABD", "CT Scan Abdomen", 14000),
    ("MRI-BRAIN", "MRI Brain", 20000), ("MAMMO", "Mammogram", 4000),
]

INPATIENT_PROCEDURES = _parse("""
DRESS|Wound Dressing (Small)|500
DRESSL|Wound Dressing (Large)|800
DRESSB|Burns Dressing|1500
DRESSP|Pressure Sore Dressing|1000
DRESSC|Post-Operative Wound Dressing|700
SUTRM|Suturing (Minor)|1500
SUTRL|Suturing (Major / Complex)|3500
SUTREM|Suture Removal|400
STAPREM|Staple Removal|500
DEBRIDE|Wound Debridement|2000
SDEBR|Surgical Debridement (Ward)|5000
ABSC|Incision & Drainage of Abscess|2500
CYSTEX|Cyst Excision (Minor)|3500
LIPOMA|Lipoma Excision|4000
INGTOE|Ingrown Toenail Removal|2500
FBREM|Foreign Body Removal (Superficial)|1500
BURNDB|Burn Debridement|3000
SKINGR|Skin Graft Dressing Change|2500
IVCAN|IV Cannulation|300
IVCANP|IV Cannulation (Paediatric)|500
IVCUT|IV Cutdown|3000
CVC|Central Venous Catheter Insertion|8000
PICC|PICC Line Insertion|10000
ARTLINE|Arterial Line Insertion|6000
IVINF|IV Infusion Setup|300
IVCHG|IV Line Change|200
INTRAOS|Intraosseous Access|3000
VENEP|Venepuncture / Blood Draw|150
ABGS|Arterial Blood Gas Sampling|800
INJIM|Intramuscular Injection|100
INJIV|Intravenous Injection|150
INJSC|Subcutaneous Injection|100
INJID|Intradermal Injection|100
INTARTIC|Intra-articular Injection|3000
CATH-URI|Urinary Catheterization (Male)|1000
CATHF|Urinary Catheterization (Female)|800
CATHCH|Catheter Change|800
CATHREM|Catheter Removal|200
SPCATH|Suprapubic Catheterization|6000
BLADIRR|Bladder Irrigation|1500
NGT|Nasogastric Tube Insertion|800
NGTREM|NG Tube Removal|150
NGFEED|NG Tube Feeding Session|300
GASTLAV|Gastric Lavage|1500
ENEMA|Enema|500
SUPPOS|Rectal Suppository Administration|150
DISIMP|Manual Evacuation of Faeces|800
STOMA|Stoma Care|700
PARACEN|Diagnostic Abdominal Paracentesis|3500
PARACTH|Therapeutic Paracentesis|5000
THORACEN|Pleural Tap (Thoracentesis)|4000
CHEST-DR|Chest Drain Insertion|5000
CHESTDRR|Chest Drain Removal|1000
PERICARD|Pericardiocentesis|9000
LP|Lumbar Puncture|3000
JOINTASP|Joint Aspiration|3000
NEB|Nebulization|400
OXYTH|Oxygen Therapy (Per Day)|1000
CPAP|CPAP Therapy (Per Day)|3000
BIPAP|BiPAP Therapy (Per Day)|5000
SUCT|Airway Suction|300
TRACHC|Tracheostomy Care|1000
TRACHCH|Tracheostomy Tube Change|2500
INTUB|Endotracheal Intubation|5000
VENT|Mechanical Ventilation (Per Day)|12000
CPR|CPR / Resuscitation|5000
DEFIB|Defibrillation / Cardioversion|5000
ECG|ECG Recording (Bedside)|1000
CARDMON|Cardiac Monitoring (Per Day)|1500
PULSOX|Continuous Pulse Oximetry (Per Day)|500
BLOOD-TX|Blood Transfusion (Per Unit)|2500
PLTTX|Platelet Transfusion|3000
FFPTX|Fresh Frozen Plasma Transfusion|3000
EXCHTX|Exchange Transfusion|15000
PHOTO|Phototherapy (Per Day)|3000
PLASTER|Plaster / Cast Application|2500
CASTREM|Cast Removal|700
SPLINT|Splint Application|1500
TRACTION|Skin Traction Application|3000
SKELTRAC|Skeletal Traction|8000
FRACRED|Closed Fracture Reduction|6000
DISLRED|Joint Dislocation Reduction|5000
BACKSL|Back Slab Application|2000
COMPBAND|Compression Bandaging|600
PHYSIO|Physiotherapy Session|1500
CHESTPHY|Chest Physiotherapy|1200
PRESSCARE|Pressure Area Care|300
BEDBATH|Bed Bath / Hygiene Care|300
TEPID|Tepid Sponging|200
EARLAV|Ear Syringing|800
EARFB|Ear Foreign Body Removal|1500
NASALPACK|Nasal Packing|2500
EYEIRR|Eye Irrigation|600
EYEFB|Eye Foreign Body Removal|2000
VAGEX|Vaginal Examination (Obstetric)|500
VAGPACK|Vaginal Packing|1500
EPISREP|Episiotomy / Perineal Tear Repair|3500
MVA|Manual Vacuum Aspiration|6000
DNC|Dilatation & Curettage|8000
CTG|Fetal Heart Monitoring (CTG)|1500
INDUCT|Labour Induction (Oxytocin)|3000
IUCDINS|IUCD Insertion|2500
IUCDREM|IUCD Removal|1500
IMPLINS|Contraceptive Implant Insertion|2500
IMPLREM|Contraceptive Implant Removal|2500
CIRCUM|Circumcision|4000
DRE|Digital Rectal Examination|500
PROCT|Proctoscopy|2500
HAEMBAND|Haemorrhoid Banding|5000
SKINBX|Punch / Skin Biopsy|3000
FNAC|Fine Needle Aspiration (Bedside)|2500
BGM|Blood Glucose Monitoring (Bedside)|150
INSSC|Insulin Sliding Scale Management (Per Day)|500
FLUIDBAL|Fluid Balance Charting (Per Day)|300
""")

EMERGENCY_PROCEDURES = _parse("""
ED-SUTURE|Suturing (Minor)|1500
ED-SUTURC|Suturing (Complex)|3500
ED-SUTFACE|Facial Laceration Repair|3000
ED-SUTSCALP|Scalp Laceration Repair|2000
ED-SUTREM|Suture Removal|400
ED-GLUE|Tissue Adhesive Wound Closure|1200
ED-STERI|Steri-Strip Wound Closure|800
ED-STAPLE|Skin Stapling|1500
ED-DRESS|Wound Dressing (Small)|500
ED-DRESSL|Wound Dressing (Large)|800
ED-BURNS|Burns Dressing|1500
ED-BURNDB|Burn Debridement|3000
ED-WOUNDIR|Wound Irrigation & Cleaning|700
ED-DEBRIDE|Wound Debridement|2000
ED-BITE|Animal Bite Wound Management|2000
ED-ABSC|Incision & Drainage (Abscess)|2500
ED-FBSKIN|Foreign Body Removal (Skin)|1500
ED-FBEAR|Foreign Body Removal (Ear)|1500
ED-FBNOSE|Foreign Body Removal (Nose)|1500
ED-FBEYE|Foreign Body Removal (Eye)|2000
ED-FBTHROAT|Foreign Body Removal (Throat)|2500
ED-FBRECT|Foreign Body Removal (Rectal)|3000
ED-FISHHK|Fish Hook Removal|1500
ED-RINGREM|Ring Removal|800
ED-SUBUNG|Subungual Haematoma Drainage|1000
ED-IVLINE|IV Line Insertion|300
ED-IVLINP|IV Line Insertion (Paediatric)|500
ED-IVCUT|IV Cutdown|3000
ED-CVC|Central Venous Catheter Insertion|8000
ED-ARTLINE|Arterial Line Insertion|6000
ED-IOLINE|Intraosseous Access|3000
ED-VENEP|Venepuncture / Blood Draw|150
ED-ABG|Arterial Blood Gas Sampling|800
ED-INJIM|Intramuscular Injection|100
ED-INJIV|Intravenous Injection|150
ED-INJSC|Subcutaneous Injection|100
ED-CATH|Urinary Catheterization (Male)|1000
ED-CATHF|Urinary Catheterization (Female)|800
ED-SPCATH|Suprapubic Catheterization|6000
ED-BLADIRR|Bladder Irrigation|1500
ED-NGT|Nasogastric Tube Insertion|800
ED-GASTRIC|Gastric Lavage|1500
ED-CHARCOAL|Activated Charcoal Administration|600
ED-ENEMA|Enema|500
ED-NEB|Nebulization|400
ED-OXYGEN|Oxygen Therapy|500
ED-AIRWAY|Oro/Nasopharyngeal Airway Insertion|500
ED-BAGMASK|Bag-Valve-Mask Ventilation|1500
ED-CPAP|CPAP Therapy|3000
ED-BIPAP|BiPAP Therapy|5000
ED-INTUB|Endotracheal Intubation|5000
ED-RSI|Rapid Sequence Intubation|6500
ED-LMA|Laryngeal Mask Airway Insertion|3000
ED-CRICO|Cricothyroidotomy|8000
ED-TRACH|Emergency Tracheostomy|12000
ED-SUCT|Airway Suction|300
ED-VENT|Mechanical Ventilation (Per Hour)|800
ED-CPR|CPR / Resuscitation|5000
ED-DEFIB|Defibrillation|5000
ED-CARDV|Synchronised Cardioversion|5000
ED-PACING|Transcutaneous Pacing|6000
ED-PERICARD|Pericardiocentesis|9000
ED-CHEST|Chest Drain Insertion|5000
ED-NEEDLED|Needle Decompression (Chest)|3000
ED-THORACEN|Pleural Tap (Thoracentesis)|4000
ED-PARACEN|Abdominal Paracentesis|3500
ED-LP|Lumbar Puncture|3000
ED-ECG|ECG|1000
ED-CARDMON|Cardiac Monitoring (Per Hour)|200
ED-POCUS|Point-of-Care Ultrasound|2500
ED-FAST|FAST Scan|3000
ED-RBS|Point-of-Care Blood Glucose|150
ED-POCLAB|Point-of-Care Lab Testing|600
ED-SPLINT|Splinting|2500
ED-BACKSL|Back Slab Application|2000
ED-PLASTER|Plaster / Cast Application|2500
ED-DISLRED|Joint Dislocation Reduction|5000
ED-DISLSH|Shoulder Dislocation Reduction|6000
ED-DISLFIN|Finger Dislocation Reduction|2500
ED-FRACRED|Closed Fracture Reduction|6000
ED-TRACTION|Skin Traction Application|3000
ED-SLING|Arm Sling Application|500
ED-CSPINE|Cervical Collar Application|1000
ED-SPINEBRD|Spinal Board Immobilisation|1500
ED-PELVBND|Pelvic Binder Application|2000
ED-TOURN|Tourniquet Application|500
ED-HAEMSTAT|Haemorrhage Control / Pressure Dressing|1000
ED-NASPACK|Nasal Packing|2500
ED-EPISTAX|Epistaxis Cautery|2500
ED-EARLAV|Ear Syringing|800
ED-EYEIRR|Eye Irrigation|600
ED-CANTHOT|Lateral Canthotomy|6000
ED-TOOTHRE|Avulsed Tooth Re-implantation|3000
ED-JAWREL|Jaw Dislocation Reduction|3500
ED-ARTHRO|Arthrocentesis|3000
ED-DELIV|Emergency Delivery|8000
ED-EPISIO|Episiotomy / Perineal Repair|3500
ED-PPH|Postpartum Haemorrhage Management|7000
ED-NEOSUC|Neonatal Resuscitation|4000
ED-UMBCATH|Umbilical Catheterisation|5000
ED-TORSION|Testicular Torsion Detorsion|5000
ED-HERNIA|Hernia Reduction|3000
ED-RECTPROL|Rectal Prolapse Reduction|2500
ED-DRE|Digital Rectal Examination|500
ED-VAGEX|Vaginal Examination|500
ED-CTG|Fetal Heart Monitoring (CTG)|1500
ED-ANTIVEN|Antivenom Administration|3000
ED-INSULIN|Insulin Infusion (DKA Protocol)|2500
ED-THROMBOL|Thrombolysis Administration|8000
ED-BLOODTX|Blood Transfusion (Per Unit)|2500
ED-FLUIDBOL|Rapid Fluid Resuscitation|800
ED-TEPID|Tepid Sponging|200
ED-COOLING|Active Cooling|2000
ED-WARMING|Active Rewarming|2000
ED-SEIZURE|Seizure Management|1500
ED-RESTRAIN|Physical / Chemical Restraint|1500
ED-SEDAT|Procedural Sedation|4000
ED-NERVEBLK|Regional Nerve Block|3500
ED-TETANUS|Tetanus Prophylaxis|500
ED-RABIES|Rabies PEP Administration|1500
ED-PEP|HIV PEP Initiation|1500
""")

# bay_number, zone, hourly_rate   (EmergencyBay.bay_number is globally unique, not per-branch)
EMERGENCY_BAYS = [
    ("TR-1", "TRIAGE", 0), ("TR-2", "TRIAGE", 0),
    ("RES-1", "RESUSCITATION", 800), ("RES-2", "RESUSCITATION", 800),
    ("GEN-1", "GENERAL", 500), ("GEN-2", "GENERAL", 500),
    ("GEN-3", "GENERAL", 500), ("GEN-4", "GENERAL", 500),
    ("OBS-1", "OBSERVATION", 400), ("OBS-2", "OBSERVATION", 400),
]

# name, code, type, requires_preauth
INSURERS = [
    ("Social Health Authority (SHA)", "SHA", "SHA", False),
    ("AAR Insurance", "AAR", "PRIVATE", True),
    ("Britam", "BRITAM", "PRIVATE", True),
    ("CIC Insurance", "CIC", "PRIVATE", True),
    ("Jubilee Insurance", "JUBILEE", "PRIVATE", True),
    ("Madison Insurance", "MADISON", "PRIVATE", True),
    ("APA Insurance", "APA", "PRIVATE", True),
    ("Resolution Insurance", "RESOLUTION", "PRIVATE", True),
    ("UAP Old Mutual", "UAP", "PRIVATE", True),
    ("Minet Kenya", "MINET", "PRIVATE", True),
    ("GA Insurance", "GA", "PRIVATE", True),
]

LICENSE_PRESETS = {
    "STARTER": (20, 10, 5000),
    "STANDARD": (50, 30, 20000),
    "PROFESSIONAL": (150, 100, 100000),
    "ENTERPRISE": (500, 500, 1000000),
    "CUSTOM": (50, 30, 20000),
}


# ---------------------------------------------------------------------------
# Prompt helpers
# ---------------------------------------------------------------------------
def ask(label, default=None, required=False):
    suffix = f" [{default}]" if default not in (None, "") else ""
    while True:
        raw = input(f"{label}{suffix}: ").strip()
        if not raw and default is not None:
            return str(default)
        if raw or not required:
            return raw
        print("  A value is required.")


def ask_int(label, default):
    while True:
        raw = ask(label, default)
        try:
            return int(raw)
        except ValueError:
            print("  Please enter a whole number.")


def confirm(label, default=True):
    hint = "Y/n" if default else "y/N"
    while True:
        raw = input(f"{label} [{hint}]: ").strip().lower()
        if not raw:
            return default
        if raw in ("y", "yes"):
            return True
        if raw in ("n", "no"):
            return False


def choose(label, options, default=1):
    """options: list of (value, text). Returns the chosen value."""
    print(label)
    for i, (_, text) in enumerate(options, 1):
        print(f"  {i:>2}. {text}")
    while True:
        raw = input(f"Select 1-{len(options)} [{default}]: ").strip() or str(default)
        if raw.isdigit() and 1 <= int(raw) <= len(options):
            return options[int(raw) - 1][0]
        print("  Invalid choice.")


# ---------------------------------------------------------------------------
class Command(BaseCommand):
    help = "Interactive initial setup: flushes the DB, then seeds branches, users, wards, catalogs, ICD-10 and medicines."

    def add_arguments(self, parser):
        parser.add_argument("--no-flush", action="store_true",
                            help="Skip flushing the database (seeding may fail on duplicates).")

    # ------------------------------------------------------------------
    def handle(self, *args, **opts):
        self.style_h = lambda s: self.style.MIGRATE_HEADING(s)
        plan = {}

        db = settings.DATABASES["default"]
        self.stdout.write(self.style_h("\n=== HMIS INITIAL DATA SETUP ==="))
        self.stdout.write(f"Database: {db['ENGINE']}  ->  {db['NAME']}\n")
        if not opts["no_flush"]:
            self.stdout.write(self.style.WARNING(
                "This command will DELETE ALL DATA in the database above before seeding."))
            if not confirm("Continue to the setup questions?", default=False):
                raise CommandError("Aborted. Nothing was changed.")

        # ---------------- PHASE 1: interview ----------------
        self.stdout.write(self.style_h("\n--- 1/9  License ---"))
        plan["license"] = self.ask_license()

        self.stdout.write(self.style_h("\n--- 2/9  Branches ---"))
        plan["branches"] = self.ask_branches()

        self.stdout.write(self.style_h("\n--- 3/9  Departments ---"))
        plan["departments"] = self.ask_departments()

        self.stdout.write(self.style_h("\n--- 4/9  Wards & beds ---"))
        plan["wards"] = self.ask_wards()
        total_beds = sum(w[4] for w in plan["wards"]) * len(plan["branches"])
        if total_beds > plan["license"]["max_beds"]:
            self.stdout.write(self.style.WARNING(
                f"Note: {total_beds} beds planned but license max_beds is {plan['license']['max_beds']}."))

        self.stdout.write(self.style_h("\n--- 5/9  User accounts ---"))
        plan["password"] = ask("Default password assigned to every account", DEFAULT_PASSWORD)
        plan["users"] = self.ask_users(plan["branches"])

        self.stdout.write(self.style_h("\n--- 6/9  Clinical catalogs ---"))
        plan["lab"] = confirm(f"Seed {len(LAB_TESTS)} lab tests?")
        plan["radiology"] = confirm(f"Seed {len(RADIOLOGY_TESTS)} radiology tests?")
        plan["ip_procedures"] = confirm(f"Seed {len(INPATIENT_PROCEDURES)} inpatient procedures?")
        plan["ed_procedures"] = confirm(f"Seed {len(EMERGENCY_PROCEDURES)} emergency procedures?")
        plan["ed_bays"] = confirm(f"Create {len(EMERGENCY_BAYS)} emergency bays?")

        self.stdout.write(self.style_h("\n--- 7/9  Insurers ---"))
        plan["insurers"] = confirm(f"Seed SHA + {len(INSURERS) - 1} private insurers?")

        self.stdout.write(self.style_h("\n--- 8/9  ICD-10 codes ---"))
        plan["icd10"] = confirm("Import ICD-10 codes from the bundled Excel file?")

        self.stdout.write(self.style_h("\n--- 9/9  Medicines ---"))
        plan["medicines"] = confirm("Import medicines + stock batches from the Kenya Excel file?")
        plan["medicines_all_branches"] = False
        if plan["medicines"] and len(plan["branches"]) > 1:
            plan["medicines_all_branches"] = confirm(
                "Create stock batches in EVERY branch? (No = headquarters branch only)", default=False)

        # ---------------- PHASE 2: summary ----------------
        self.print_summary(plan, opts["no_flush"])
        if not opts["no_flush"]:
            if input("\nType FLUSH to wipe the database and seed: ").strip() != "FLUSH":
                raise CommandError("Aborted. Nothing was changed.")
        elif not confirm("Proceed with seeding?"):
            raise CommandError("Aborted. Nothing was changed.")

        # ---------------- PHASE 3: execute ----------------
        if not opts["no_flush"]:
            self.stdout.write(self.style.WARNING("\nFlushing database..."))
            call_command("flush", interactive=False, verbosity=0)

        with transaction.atomic():
            self.seed_license(plan["license"])
            branch_map = self.seed_branches(plan["branches"])
            self.seed_departments(plan["departments"], branch_map)
            self.seed_wards(plan["wards"], branch_map)
            self.seed_users(plan["users"], plan["password"], branch_map)
            self.seed_catalogs(plan)
            self.seed_insurers(plan)

        # Delegated commands manage their own transactions
        hq = next((b for b in branch_map.values() if b.is_headquarters), list(branch_map.values())[0])
        if plan["icd10"]:
            self.run_sub("seed_icd10_codes")
        if plan["medicines"]:
            if plan["medicines_all_branches"]:
                self.run_sub("seed_medicine_kenya_udate", no_input=True, all_branches=True)
            else:
                self.run_sub("seed_medicine_kenya_udate", no_input=True, branch_id=[str(hq.pk)])

        self.print_credentials(plan)

    # ==================================================================
    # PHASE 1 - questions
    # ==================================================================
    def ask_license(self):
        from licensing.models import LicensePackage
        pkg = choose("License package:", [(v, l) for v, l in LicensePackage.choices], default=2)
        beds, users, patients = LICENSE_PRESETS[pkg]
        return {
            "package": pkg,
            "licensed_to": ask("Licensed to (facility / company name)", "", required=False),
            "max_beds": ask_int("Max beds", beds),
            "max_users": ask_int("Max active staff accounts", users),
            "max_patients": ask_int("Max patient records", patients),
            "days": ask_int("Valid for how many days from today? (0 = no expiry)", 365),
        }

    def ask_branches(self):
        from branches.models import FacilityLevel
        branches = []
        while True:
            first = not branches
            self.stdout.write(f"\nBranch #{len(branches) + 1}" + ("  (headquarters)" if first else ""))
            name = ask("  Branch name", "Main Branch" if first else None, required=True)
            default_code = "".join(c for c in name.upper() if c.isalpha())[:3] or "BR"
            while True:
                code = ask("  Short code (e.g. NRB, MSA)", default_code, required=True).upper()
                if code not in [b["code"] for b in branches]:
                    break
                print("  That code is already used in this setup.")
            branches.append({
                "name": name,
                "code": code,
                "level": choose("  Facility level:", list(FacilityLevel.choices), default=3),
                "county": ask("  County", ""),
                "address": ask("  Address", ""),
                "phone": ask("  Phone", ""),
                "email": ask("  Email", ""),
                "sha_facility_code": ask("  SHA facility code", ""),
                "kra_pin": ask("  Branch KRA PIN", ""),
                "is_headquarters": first,
            })
            if not confirm("Add another branch?", default=False):
                return branches

    def ask_departments(self):
        print("Default clinical departments (fee in KES):")
        for n, f in DEFAULT_DEPARTMENTS:
            print(f"  - {n}: {f}")
        depts = []
        if confirm("Use these defaults?"):
            depts = list(DEFAULT_DEPARTMENTS)
        else:
            for n, f in DEFAULT_DEPARTMENTS:
                if confirm(f"  Include '{n}'?"):
                    depts.append((n, ask_int(f"    Consultation fee for {n}", f)))
        while confirm("Add a custom department?", default=False):
            name = ask("  Department name", required=True)
            depts.append((name, ask_int("  Consultation fee", 500)))
        return depts

    def ask_wards(self):
        print("Default wards (daily rate in KES):")
        for n, t, g, r, b, p in DEFAULT_WARDS:
            print(f"  - {n:<24} {b:>2} beds  @ {r}")
        if confirm("Use these defaults?"):
            return list(DEFAULT_WARDS)
        wards = []
        for n, t, g, r, b, p in DEFAULT_WARDS:
            if not confirm(f"  Include '{n}'?"):
                continue
            wards.append((n, t, g, ask_int(f"    Daily rate for {n}", r),
                          ask_int(f"    Number of beds for {n}", b), p))
        return wards

    def ask_users(self, branches):
        from api.models import Role
        users = []
        taken = set()
        multi = len(branches) > 1
        hq_code = next(b["code"] for b in branches if b["is_headquarters"])

        def add(username, role, first, last, email, phone, branch_code):
            taken.add(username)
            users.append({"username": username, "role": role, "first_name": first, "last_name": last,
                          "email": email, "phone": phone, "branch": branch_code})

        def new_username(label):
            while True:
                u = ask(label, required=False).lower()
                if not u:
                    return ""
                if " " in u:
                    print("  No spaces allowed.")
                elif u in taken:
                    print("  Already used in this setup.")
                else:
                    return u

        print("First, the main administrator (becomes a Django superuser).")
        admin_role = choose("  Admin role:", [
            (Role.GROUP_ADMIN, "Group Admin / Owner (cross-branch)"),
            (Role.SUPER_ADMIN, "Super Admin (single branch)"),
        ], default=1 if multi else 2)
        while True:
            u = new_username("  Admin username")
            if u:
                break
            print("  The admin username is required.")
        add(u, admin_role, ask("  First name", "System"), ask("  Last name", "Admin"),
            ask("  Email", ""), ask("  Phone", ""),
            None if admin_role == Role.GROUP_ADMIN else hq_code)

        staff_roles = [r for r in Role if r not in (Role.GROUP_ADMIN, Role.SUPER_ADMIN)]
        if confirm("\nCreate one demo account per staff role (e.g. 'doctor', 'nurse')?", default=False):
            for b in (branches if multi else branches[:1]):
                for r in staff_roles:
                    uname = r.value.lower() + (f".{b['code'].lower()}" if multi else "")
                    if uname in taken:
                        continue
                    add(uname, r.value, r.label.split()[0], "Demo", "", "", b["code"])
            print(f"  Queued {len(users) - 1} demo accounts.")

        print("\nAdd individual staff accounts (leave username blank to finish).")
        role_options = [(r.value, r.label) for r in staff_roles]
        while True:
            u = new_username("Username")
            if not u:
                break
            role = choose("  Role:", role_options, default=1)
            branch_code = hq_code
            if multi:
                branch_code = choose("  Branch:", [(b["code"], f"{b['name']} ({b['code']})") for b in branches],
                                     default=1)
            add(u, role, ask("  First name", ""), ask("  Last name", ""),
                ask("  Email", ""), ask("  Phone", ""), branch_code)
        return users

    # ------------------------------------------------------------------
    def print_summary(self, plan, no_flush):
        self.stdout.write(self.style_h("\n=== SUMMARY ==="))
        lic = plan["license"]
        self.stdout.write(f"License     : {lic['package']} - {lic['max_beds']} beds / {lic['max_users']} users / "
                          f"{lic['max_patients']} patients")
        self.stdout.write("Branches    : " + ", ".join(f"{b['name']} [{b['code']}]" for b in plan["branches"]))
        self.stdout.write(f"Departments : {len(plan['departments'])} per branch")
        self.stdout.write(f"Wards       : {len(plan['wards'])} per branch, "
                          f"{sum(w[4] for w in plan['wards'])} beds per branch")
        self.stdout.write(f"Users       : {len(plan['users'])} accounts, default password set")
        flags = [("lab tests", "lab"), ("radiology", "radiology"), ("inpatient procedures", "ip_procedures"),
                 ("ED procedures", "ed_procedures"), ("ED bays", "ed_bays"), ("insurers", "insurers"),
                 ("ICD-10", "icd10"), ("medicines", "medicines")]
        self.stdout.write("Also seeding: " + (", ".join(l for l, k in flags if plan[k]) or "nothing else"))
        if not no_flush:
            self.stdout.write(self.style.ERROR("ALL EXISTING DATA WILL BE DELETED."))

    def print_credentials(self, plan):
        self.stdout.write(self.style.SUCCESS("\n=== SETUP COMPLETE ==="))
        self.stdout.write(f"Default password for all accounts: {plan['password']}")
        self.stdout.write(f"{'USERNAME':<28}ROLE")
        for u in plan["users"]:
            self.stdout.write(f"{u['username']:<28}{u['role']}")
        self.stdout.write(self.style.WARNING("Ask every user to change their password on first login."))

    def run_sub(self, name, **kwargs):
        self.stdout.write(self.style_h(f"\nRunning {name} ..."))
        try:
            call_command(name, **kwargs)
        except CommandError as e:
            self.stdout.write(self.style.ERROR(f"  {name} failed: {e}"))
            self.stdout.write(self.style.WARNING("  Fix the cause and re-run that command on its own."))

    # ==================================================================
    # PHASE 3 - seeders
    # ==================================================================
    def seed_license(self, d):
        from licensing.models import FacilityLicense
        today = timezone.localdate()
        FacilityLicense.objects.create(
            package=d["package"], licensed_to=d["licensed_to"],
            max_beds=d["max_beds"], max_users=d["max_users"], max_patients=d["max_patients"],
            valid_from=today, valid_until=today + timedelta(days=d["days"]) if d["days"] else None,
            is_active=True,
        )
        self.stdout.write("  License created")

    def seed_branches(self, branches):
        from branches.models import Branch
        out = {}
        for b in branches:
            out[b["code"]] = Branch.objects.create(**b)
        self.stdout.write(f"  {len(out)} branch(es) created")
        return out

    def seed_departments(self, depts, branch_map):
        from api.models import Department
        n = 0
        for branch in branch_map.values():
            for name, fee in depts:
                Department.objects.create(name=name, branch=branch, consultation_fee=fee)
                n += 1
        self.stdout.write(f"  {n} departments created")

    def seed_wards(self, wards, branch_map):
        from inpatient.models import Ward, Bed
        multi = len(branch_map) > 1
        wn = bn = 0
        for code, branch in branch_map.items():
            for name, wtype, gender, rate, beds, prefix in wards:
                # Ward.name is globally unique, so suffix the branch code when there are several branches
                ward = Ward.objects.create(
                    name=f"{name} - {code}" if multi else name, ward_type=wtype,
                    gender_restriction=gender, default_daily_rate=rate, branch=branch,
                )
                Bed.objects.bulk_create([Bed(ward=ward, bed_number=f"{prefix}{i:02d}") for i in range(1, beds + 1)])
                wn += 1
                bn += beds
        self.stdout.write(f"  {wn} wards / {bn} beds created")

    def seed_users(self, users, password, branch_map):
        from api.models import User, Role
        for i, u in enumerate(users):
            is_admin_role = u["role"] in (Role.GROUP_ADMIN, Role.SUPER_ADMIN)
            user = User(
                username=u["username"], first_name=u["first_name"], last_name=u["last_name"],
                email=u["email"], phone=u["phone"], role=u["role"],
                branch=branch_map.get(u["branch"]) if u["branch"] else None,
                is_staff=is_admin_role, is_superuser=(i == 0),
            )
            user.set_password(password)
            user.save()
        self.stdout.write(f"  {len(users)} user accounts created")

    def _seed_catalog(self, model, rows, label):
        for code, name, price in rows:
            model.objects.get_or_create(code=code, defaults={"name": name, "price": price})
        self.stdout.write(f"  {len(rows)} {label} created")

    def seed_catalogs(self, plan):
        from api.models import LabTestCatalog, RadiologyTestCatalog
        from inpatient.models import ProcedureCatalog
        from emergency.models import EmergencyProcedureCatalog, EmergencyBay
        if plan["lab"]:
            self._seed_catalog(LabTestCatalog, LAB_TESTS, "lab tests")
        if plan["radiology"]:
            self._seed_catalog(RadiologyTestCatalog, RADIOLOGY_TESTS, "radiology tests")
        if plan["ip_procedures"]:
            self._seed_catalog(ProcedureCatalog, INPATIENT_PROCEDURES, "inpatient procedures")
        if plan["ed_procedures"]:
            self._seed_catalog(EmergencyProcedureCatalog, EMERGENCY_PROCEDURES, "emergency procedures")
        if plan["ed_bays"]:
            for number, zone, rate in EMERGENCY_BAYS:
                EmergencyBay.objects.get_or_create(bay_number=number, defaults={"zone": zone, "hourly_rate": rate})
            self.stdout.write(f"  {len(EMERGENCY_BAYS)} emergency bays created")

    def seed_insurers(self, plan):
        if not plan["insurers"]:
            return
        from insurance.models import Insurer
        for name, code, itype, preauth in INSURERS:
            Insurer.objects.get_or_create(code=code, defaults={
                "name": name, "insurer_type": itype, "requires_preauth": preauth})
        self.stdout.write(f"  {len(INSURERS)} insurers created")