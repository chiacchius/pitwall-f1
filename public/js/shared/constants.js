// Tabelle di lookup dalla specifica UDP "Data Output from F1 25: 2026 Season Pack" v1.2.
// Condiviso tra server (Node) e browser.

export const PACKET_NAMES = {
  0: 'Motion', 1: 'Session', 2: 'Lap Data', 3: 'Event', 4: 'Participants',
  5: 'Car Setups', 6: 'Car Telemetry', 7: 'Car Status', 8: 'Final Classification',
  9: 'Lobby Info', 10: 'Car Damage', 11: 'Session History', 12: 'Tyre Sets',
  13: 'Motion Ex', 14: 'Time Trial', 15: 'Lap Positions', 16: 'Car Telemetry 2',
};

const C = {
  mercedes: '#27F4D2', ferrari: '#E8002D', redbull: '#3671C6', williams: '#64C4FF',
  aston: '#229971', alpine: '#0093CC', rb: '#6692FF', haas: '#B6BABD', mclaren: '#FF8000',
  sauber: '#52E252', audi: '#C1002B', cadillac: '#D4AF37', f2: '#7D8794', generic: '#9AA4B2',
};

const TEAM_TABLE = [
  [0, 'Mercedes', C.mercedes], [1, 'Ferrari', C.ferrari], [2, 'Red Bull Racing', C.redbull],
  [3, 'Williams', C.williams], [4, 'Aston Martin', C.aston], [5, 'Alpine', C.alpine],
  [6, 'RB', C.rb], [7, 'Haas', C.haas], [8, 'McLaren', C.mclaren], [9, 'Sauber', C.sauber],
  [41, 'F1 Generic', C.generic], [104, 'F1 Custom Team', '#E0E0E0'], [129, 'Konnersport', '#9C27B0'],
  [142, "APXGP '24", '#1C1C1C'], [154, "APXGP '25", '#1C1C1C'], [155, "Konnersport '24", '#9C27B0'],
  [158, "Art GP '24", C.f2], [159, "Campos '24", C.f2], [160, "Rodin Motorsport '24", C.f2],
  [161, "AIX Racing '24", C.f2], [162, "DAMS '24", C.f2], [163, "Hitech '24", C.f2],
  [164, "MP Motorsport '24", C.f2], [165, "Prema '24", C.f2], [166, "Trident '24", C.f2],
  [167, "Van Amersfoort Racing '24", C.f2], [168, "Invicta '24", C.f2],
  [185, "Mercedes '24", C.mercedes], [186, "Ferrari '24", C.ferrari], [187, "Red Bull Racing '24", C.redbull],
  [188, "Williams '24", C.williams], [189, "Aston Martin '24", C.aston], [190, "Alpine '24", C.alpine],
  [191, "RB '24", C.rb], [192, "Haas '24", C.haas], [193, "McLaren '24", C.mclaren], [194, "Sauber '24", C.sauber],
  [465, "Art GP '25", C.f2], [466, "Campos '25", C.f2], [467, "Rodin Motorsport '25", C.f2],
  [468, "AIX Racing '25", C.f2], [469, "DAMS '25", C.f2], [470, "Hitech '25", C.f2],
  [471, "MP Motorsport '25", C.f2], [472, "Prema '25", C.f2], [473, "Trident '25", C.f2],
  [474, "Van Amersfoort Racing '25", C.f2], [475, "Invicta '25", C.f2],
  [476, "Mercedes '26", C.mercedes], [477, "Ferrari '26", C.ferrari], [478, "Red Bull Racing '26", C.redbull],
  [479, "Williams '26", C.williams], [480, "Aston Martin '26", C.aston], [481, "Alpine '26", C.alpine],
  [482, "RB '26", C.rb], [483, "Haas '26", C.haas], [484, "McLaren '26", C.mclaren],
  [485, "Audi '26", C.audi], [486, "Cadillac '26", C.cadillac],
  [489, "Art GP '26", C.f2], [490, "Campos '26", C.f2], [491, "Rodin Motorsport '26", C.f2],
  [492, "AIX Racing '26", C.f2], [493, "DAMS '26", C.f2], [494, "Hitech '26", C.f2],
  [495, "MP Motorsport '26", C.f2], [496, "Prema '26", C.f2], [497, "Trident '26", C.f2],
  [498, "Van Amersfoort Racing '26", C.f2], [499, "Invicta '26", C.f2],
];
export const TEAMS = Object.fromEntries(TEAM_TABLE.map(([id, name, color]) => [id, { name, color }]));
export function team(id) {
  return TEAMS[id] || { name: `Team ${id}`, color: C.generic };
}

export const TRACKS = {
  0: 'Melbourne', 2: 'Shanghai', 3: 'Sakhir', 4: 'Catalunya', 5: 'Monaco', 6: 'Montréal',
  7: 'Silverstone', 9: 'Hungaroring', 10: 'Spa-Francorchamps', 11: 'Monza', 12: 'Singapore',
  13: 'Suzuka', 14: 'Abu Dhabi', 15: 'Austin', 16: 'Interlagos', 17: 'Red Bull Ring',
  19: 'Città del Messico', 20: 'Baku', 26: 'Zandvoort', 27: 'Imola', 29: 'Jeddah', 30: 'Miami',
  31: 'Las Vegas', 32: 'Losail', 39: 'Silverstone (inversa)', 40: 'Red Bull Ring (inversa)',
  41: 'Zandvoort (inversa)', 42: 'Madrid',
};

export const SESSION_TYPES = {
  0: 'Sessione', 1: 'Prove libere 1', 2: 'Prove libere 2', 3: 'Prove libere 3', 4: 'Prove brevi',
  5: 'Qualifica 1', 6: 'Qualifica 2', 7: 'Qualifica 3', 8: 'Qualifica breve', 9: 'Qualifica one-shot',
  10: 'Sprint Shootout 1', 11: 'Sprint Shootout 2', 12: 'Sprint Shootout 3',
  13: 'Sprint Shootout breve', 14: 'Sprint Shootout one-shot', 15: 'Gara', 16: 'Gara 2', 17: 'Gara 3',
  18: 'Time Trial',
};
export const isRaceSession = (t) => t >= 15 && t <= 17;
export const isQualiSession = (t) => t >= 5 && t <= 14;

export const WEATHER = {
  0: 'Sereno', 1: 'Poco nuvoloso', 2: 'Coperto', 3: 'Pioggia leggera', 4: 'Pioggia forte', 5: 'Temporale',
};

export const SAFETY_CAR = { 0: null, 1: 'Safety car', 2: 'Virtual safety car', 3: 'Giro di formazione' };

export const FORMULA = {
  0: 'F1', 1: 'F1 Classic', 2: 'F2', 3: 'F1 Generic', 4: 'Beta', 6: 'Esports', 8: 'F1 World',
  9: 'F1 Elimination', 13: 'F1 26',
};

// Mescole "visive" (quelle mostrate a schermo)
export const VISUAL_COMPOUNDS = {
  16: { short: 'S', name: 'Soft', color: '#E8312F' },
  17: { short: 'M', name: 'Medium', color: '#F5C518' },
  18: { short: 'H', name: 'Hard', color: '#EDEDED' },
  7: { short: 'I', name: 'Intermedie', color: '#3BB54A' },
  8: { short: 'W', name: 'Full wet', color: '#2D7DD2' },
  9: { short: 'D', name: 'Asciutto', color: '#EDEDED' },
  10: { short: 'W', name: 'Bagnato', color: '#2D7DD2' },
  15: { short: 'W', name: 'Bagnato', color: '#2D7DD2' },
  19: { short: 'SS', name: 'Super soft', color: '#C63FD1' },
  20: { short: 'S', name: 'Soft', color: '#E8312F' },
  21: { short: 'M', name: 'Medium', color: '#F5C518' },
  22: { short: 'H', name: 'Hard', color: '#EDEDED' },
};
export function compound(visual) {
  return VISUAL_COMPOUNDS[visual] || { short: '?', name: 'Sconosciuta', color: '#7D8794' };
}

export const ACTUAL_COMPOUNDS = {
  16: 'C5', 17: 'C4', 18: 'C3', 19: 'C2', 20: 'C1', 21: 'C0', 22: 'C6', 7: 'Inter', 8: 'Wet',
  9: 'Dry', 10: 'Wet', 11: 'Super soft', 12: 'Soft', 13: 'Medium', 14: 'Hard', 15: 'Wet',
};

export const ERS_MODES = { 0: 'Nessuno', 1: 'Medium', 2: 'Hotlap', 3: 'Overtake' };
export const FUEL_MIX = { 0: 'Lean', 1: 'Standard', 2: 'Rich', 3: 'Max' };

export const PIT_STATUS = { 0: '', 1: 'PIT', 2: 'BOX' };
export const DRIVER_STATUS = { 0: 'Garage', 1: 'Giro lanciato', 2: 'Giro di rientro', 3: 'Giro di uscita', 4: 'In pista' };
export const RESULT_STATUS = {
  0: 'Non valido', 1: 'Inattivo', 2: 'Attivo', 3: 'Arrivato', 4: 'DNF', 5: 'DSQ', 6: 'NC', 7: 'Ritirato',
};

export const FIA_FLAGS = { '-1': null, 0: null, 1: 'Verde', 2: 'Blu', 3: 'Gialla' };

export const SURFACES = {
  0: 'Asfalto', 1: 'Cordolo', 2: 'Cemento', 3: 'Roccia', 4: 'Ghiaia', 5: 'Fango', 6: 'Sabbia',
  7: 'Erba', 8: 'Acqua', 9: 'Pavé', 10: 'Metallo', 11: 'Rigato',
};

export const PENALTY_TYPES = {
  0: 'Drive through', 1: 'Stop & go', 2: 'Penalità in griglia', 3: 'Promemoria penalità',
  4: 'Penalità di tempo', 5: 'Avvertimento', 6: 'Squalifica', 7: 'Rimosso dal giro di formazione',
  8: 'Timer sosta prolungata', 9: 'Regolamento gomme', 10: 'Giro invalidato',
  11: 'Giro attuale e successivo invalidati', 12: 'Giro invalidato senza motivo',
  13: 'Giro attuale e successivo invalidati senza motivo', 14: 'Giro attuale e precedente invalidati',
  15: 'Giro attuale e precedente invalidati senza motivo', 16: 'Ritirato', 17: 'Timer bandiera nera',
};

export const INFRINGEMENTS = {
  0: 'Ostruzione per guida lenta', 1: 'Ostruzione contromano', 2: 'Retromarcia in partenza',
  3: 'Collisione grave', 4: 'Collisione lieve', 5: 'Posizione non restituita dopo collisione',
  6: 'Posizioni non restituite dopo collisione', 7: 'Taglio di curva con guadagno di tempo',
  8: 'Sorpasso tagliando una curva', 9: 'Sorpassi tagliando le curve', 10: 'Linea di uscita box superata',
  11: 'Bandiere blu ignorate', 12: 'Bandiere gialle ignorate', 13: 'Drive through ignorato',
  14: 'Troppi drive through', 15: 'Drive through da scontare entro n giri',
  16: 'Drive through da scontare in questo giro', 17: 'Eccesso di velocità in pit lane',
  18: 'Sosta troppo lunga', 19: 'Regolamento gomme ignorato', 20: 'Troppe penalità',
  21: 'Avvertimenti multipli', 22: 'Vicino alla squalifica', 23: 'Scelta gomme non regolare',
  24: 'Scelta gomme non regolare (multipla)', 25: 'Giro invalidato: taglio di curva',
  26: 'Giro invalidato: uscita larga', 27: 'Uscita larga con guadagno minimo',
  28: 'Uscita larga con guadagno significativo', 29: 'Uscita larga con guadagno estremo',
  30: 'Giro invalidato: muro', 31: 'Giro invalidato: flashback', 32: 'Giro invalidato: reset in pista',
  33: 'Ostruzione in pit lane', 34: 'Partenza anticipata', 35: 'Collisione con safety car',
  36: 'Sorpasso in regime di safety car', 37: 'Velocità eccessiva sotto safety car',
  38: 'Velocità eccessiva sotto VSC', 39: 'Giro di formazione troppo lento',
  40: 'Parcheggio nel giro di formazione', 41: 'Ritiro per guasto meccanico',
  42: 'Ritiro per danni terminali', 43: 'Troppo distante dalla safety car', 44: 'Timer bandiera nera',
  45: 'Stop & go non scontato', 46: 'Drive through non scontato', 47: 'Sostituzione componente motore',
  48: 'Sostituzione cambio', 49: 'Modifica in parco chiuso', 50: 'Penalità in griglia di lega',
  51: 'Penalità per retry', 52: 'Guadagno di tempo illegale', 53: 'Pit stop obbligatorio',
  54: 'Attributo assegnato',
};

export const RETIREMENT_REASONS = {
  0: 'non valido', 1: 'ritirato', 2: 'arrivato', 3: 'danni terminali', 4: 'inattivo',
  5: 'giri insufficienti', 6: 'bandiera nera', 7: 'bandiera rossa', 8: 'guasto meccanico',
  9: 'sessione saltata', 10: 'sessione simulata',
};

export const DRS_DISABLED_REASONS = { 0: 'pista bagnata', 1: 'safety car', 2: 'bandiera rossa', 3: 'giri minimi non raggiunti' };
export const SC_EVENT_TYPES = { 0: 'in pista', 1: 'rientra', 2: 'rientrata', 3: 'ripresa gara' };
export const COLLISION_SEVERITY = { 0: 'lieve', 1: 'media', 2: 'grave' };

// Ordine delle ruote negli array: 0 = RL, 1 = RR, 2 = FL, 3 = FR
export const WHEELS = ['RL', 'RR', 'FL', 'FR'];
export const WHEEL_NAMES = { RL: 'Posteriore sx', RR: 'Posteriore dx', FL: 'Anteriore sx', FR: 'Anteriore dx' };

// ID piloti (selezione) — usati dal simulatore e come ripiego se il nome è vuoto
export const DRIVERS = {
  0: 'Carlos Sainz', 3: 'Fernando Alonso', 7: 'Lewis Hamilton', 9: 'Max Verstappen',
  10: 'Nico Hülkenberg', 14: 'Sergio Pérez', 15: 'Valtteri Bottas', 17: 'Esteban Ocon',
  19: 'Lance Stroll', 50: 'George Russell', 54: 'Lando Norris', 58: 'Charles Leclerc',
  59: 'Pierre Gasly', 62: 'Alexander Albon', 94: 'Yuki Tsunoda', 112: 'Oscar Piastri',
  113: 'Liam Lawson', 147: 'Oliver Bearman', 149: 'Isack Hadjar', 161: 'Gabriel Bortoleto',
  162: 'Franco Colapinto', 165: 'Andrea Kimi Antonelli', 188: 'Arvid Lindblad',
};

// Tasti inviati dall'evento "BUTN" (bit della maschera buttonStatus)
export const BUTTON_FLAGS = {
  0x00000001: 'Croce / A', 0x00000002: 'Triangolo / Y', 0x00000004: 'Cerchio / B', 0x00000008: 'Quadrato / X',
  0x00000010: 'Croce direzionale sinistra', 0x00000020: 'Croce direzionale destra', 0x00000040: 'Croce direzionale su',
  0x00000080: 'Croce direzionale giù', 0x00000100: 'Options / Menu', 0x00000200: 'L1 / LB', 0x00000400: 'R1 / RB',
  0x00000800: 'L2 / LT', 0x00001000: 'R2 / RT', 0x00002000: 'Click levetta sinistra', 0x00004000: 'Click levetta destra',
  0x00008000: 'Levetta destra a sinistra', 0x00010000: 'Levetta destra a destra', 0x00020000: 'Levetta destra su',
  0x00040000: 'Levetta destra giù', 0x00080000: 'Tasto speciale',
};
for (let n = 1; n <= 12; n++) BUTTON_FLAGS[0x00100000 * 2 ** (n - 1)] = `UDP Action ${n}`;
export const buttonName = (bit) => BUTTON_FLAGS[bit] || `Tasto 0x${(bit >>> 0).toString(16)}`;

// Nazionalità (appendice della specifica UDP)
export const NATIONALITIES = Object.fromEntries(('1 Americana|2 Argentina|3 Australiana|4 Austriaca|5 Azera|6 Bahreinita|7 Belga|8 Boliviana|9 Brasiliana|10 Britannica|11 Bulgara|12 Camerunese|13 Canadese|14 Cilena|15 Cinese|16 Colombiana|17 Costaricana|18 Croata|19 Cipriota|20 Ceca|21 Danese|22 Olandese|23 Ecuadoriana|24 Inglese|25 Emiratina|26 Estone|27 Finlandese|28 Francese|29 Tedesca|30 Ghanese|31 Greca|32 Guatemalteca|33 Honduregna|34 Hongkonghese|35 Ungherese|36 Islandese|37 Indiana|38 Indonesiana|39 Irlandese|40 Israeliana|41 Italiana|42 Giamaicana|43 Giapponese|44 Giordana|45 Kuwaitiana|46 Lettone|47 Libanese|48 Lituana|49 Lussemburghese|50 Malese|51 Maltese|52 Messicana|53 Monegasca|54 Neozelandese|55 Nicaraguense|56 Nordirlandese|57 Norvegese|58 Omanita|59 Pakistana|60 Panamense|61 Paraguaiana|62 Peruviana|63 Polacca|64 Portoghese|65 Qatariota|66 Rumena|68 Salvadoregna|69 Saudita|70 Scozzese|71 Serba|72 Singaporiana|73 Slovacca|74 Slovena|75 Sudcoreana|76 Sudafricana|77 Spagnola|78 Svedese|79 Svizzera|80 Thailandese|81 Turca|82 Uruguaiana|83 Ucraina|84 Venezuelana|85 Barbadiana|86 Gallese|87 Vietnamita|88 Algerina|89 Bosniaca|90 Filippina')
  .split('|').map((x) => { const i = x.indexOf(' '); return [Number(x.slice(0, i)), x.slice(i + 1)]; }));

// Pannello del display sul volante (MFD) in gara
export const MFD_PANELS = { 0: 'Assetto', 1: 'Box', 2: 'Danni', 3: 'Motore', 4: 'Temperature' };
