// Strutture dei pacchetti UDP.
// - Formato 2026: "Data Output from F1 25: 2026 Season Pack" v1.2 (24 vetture, pacchetto 16)
// - Formato 2025: specifica F1 25 originale (22 vetture)
// Le dimensioni calcolate vengono verificate contro quelle dichiarate nella specifica
// (vedi EXPECTED_SIZES e tests/schema.test.js).

import { struct } from './codec.js';

export const HEADER = struct([
  ['packetFormat', 'u16'], ['gameYear', 'u8'], ['gameMajorVersion', 'u8'], ['gameMinorVersion', 'u8'],
  ['packetVersion', 'u8'], ['packetId', 'u8'], ['sessionUID', 'u64'], ['sessionTime', 'f32'],
  ['frameIdentifier', 'u32'], ['overallFrameIdentifier', 'u32'], ['playerCarIndex', 'u8'],
  ['secondaryPlayerCarIndex', 'u8'],
]);

export const EXPECTED_SIZES = {
  2026: { 0: 1325, 1: 926, 2: 1399, 3: 45, 4: 1470, 5: 1233, 6: 1448, 7: 1445, 8: 1134, 9: 1062, 10: 1133, 11: 1460, 12: 231, 13: 273, 14: 104, 15: 1231, 16: 269 },
  2025: { 0: 1349, 1: 753, 2: 1285, 3: 45, 4: 1284, 5: 1133, 6: 1352, 7: 1239, 8: 1042, 9: 954, 10: 1041, 11: 1460, 12: 231, 13: 273, 14: 101, 15: 1131 },
};

export const SUPPORTED_FORMATS = [2026, 2025];

// Dettagli evento (union da 12 byte, interpretata in base al codice)
const u8 = (n) => [n, 'u8'];
export const EVENT_DETAILS = {
  FTLP: struct([u8('vehicleIdx'), ['lapTime', 'f32']]),
  RTMT: struct([u8('vehicleIdx'), u8('reason')]),
  DRSD: struct([u8('reason')]),
  TMPT: struct([u8('vehicleIdx')]),
  RCWN: struct([u8('vehicleIdx')]),
  PENA: struct([u8('penaltyType'), u8('infringementType'), u8('vehicleIdx'), u8('otherVehicleIdx'), u8('time'), u8('lapNum'), u8('placesGained')]),
  SPTP: struct([u8('vehicleIdx'), ['speed', 'f32'], u8('isOverallFastestInSession'), u8('isDriverFastestInSession'), u8('fastestVehicleIdxInSession'), ['fastestSpeedInSession', 'f32']]),
  STLG: struct([u8('numLights')]),
  DTSV: struct([u8('vehicleIdx')]),
  SGSV: struct([u8('vehicleIdx'), ['stopTime', 'f32']]),
  FLBK: struct([['flashbackFrameIdentifier', 'u32'], ['flashbackSessionTime', 'f32']]),
  BUTN: struct([['buttonStatus', 'u32']]),
  OVTK: struct([u8('overtakingVehicleIdx'), u8('beingOvertakenVehicleIdx')]),
  SCAR: struct([u8('safetyCarType'), u8('eventType')]),
  COLL2026: struct([u8('vehicle1Idx'), u8('vehicle2Idx'), u8('severity')]),
  COLL2025: struct([u8('vehicle1Idx'), u8('vehicle2Idx')]),
  PMEN: struct([u8('reason')]),
};
export const EVENT_DETAILS_SIZE = 12;

function build(format) {
  const is26 = format === 2026;
  const N = is26 ? 24 : 22;
  const idType = is26 ? 'u16' : 'u8';

  const carMotion = struct([
    ['worldPositionX', 'f32'], ['worldPositionY', 'f32'], ['worldPositionZ', 'f32'],
    ['worldVelocityX', 'f32'], ['worldVelocityY', 'f32'], ['worldVelocityZ', 'f32'],
    ['worldForwardDirX', 'i16'], ['worldForwardDirY', 'i16'], ['worldForwardDirZ', 'i16'],
    ['worldRightDirX', 'i16'], ['worldRightDirY', 'i16'], ['worldRightDirZ', 'i16'],
    ['gForceLateral', is26 ? 'i16' : 'f32'], ['gForceLongitudinal', is26 ? 'i16' : 'f32'],
    ['gForceVertical', is26 ? 'i16' : 'f32'],
    ['yaw', 'f32'], ['pitch', 'f32'], ['roll', 'f32'],
  ]);

  const marshalZone = struct([['zoneStart', 'f32'], ['zoneFlag', 'i8']]);
  const zone = struct([['zoneStart', 'f32'], ['zoneEnd', 'f32']]);
  const forecast = struct([
    u8('sessionType'), u8('timeOffset'), u8('weather'), ['trackTemperature', 'i8'],
    ['trackTemperatureChange', 'i8'], ['airTemperature', 'i8'], ['airTemperatureChange', 'i8'], u8('rainPercentage'),
  ]);

  const sessionFields = [
    u8('weather'), ['trackTemperature', 'i8'], ['airTemperature', 'i8'], u8('totalLaps'), ['trackLength', 'u16'],
    u8('sessionType'), ['trackId', 'i8'], u8('formula'), ['sessionTimeLeft', 'u16'], ['sessionDuration', 'u16'],
    u8('pitSpeedLimit'), u8('gamePaused'), u8('isSpectating'), u8('spectatorCarIndex'), u8('sliProNativeSupport'),
    u8('numMarshalZones'), ['marshalZones', marshalZone, 21], u8('safetyCarStatus'), u8('networkGame'),
    u8('numWeatherForecastSamples'), ['weatherForecastSamples', forecast, 64], u8('forecastAccuracy'),
    u8('aiDifficulty'), ['seasonLinkIdentifier', 'u32'], ['weekendLinkIdentifier', 'u32'], ['sessionLinkIdentifier', 'u32'],
    u8('pitStopWindowIdealLap'), u8('pitStopWindowLatestLap'), u8('pitStopRejoinPosition'),
    u8('steeringAssist'), u8('brakingAssist'), u8('gearboxAssist'), u8('pitAssist'), u8('pitReleaseAssist'),
    u8('ERSAssist'), u8('DRSAssist'), u8('dynamicRacingLine'), u8('dynamicRacingLineType'), u8('gameMode'),
    u8('ruleSet'), ['timeOfDay', 'u32'], u8('sessionLength'), u8('speedUnitsLeadPlayer'),
    u8('temperatureUnitsLeadPlayer'), u8('speedUnitsSecondaryPlayer'), u8('temperatureUnitsSecondaryPlayer'),
    u8('numSafetyCarPeriods'), u8('numVirtualSafetyCarPeriods'), u8('numRedFlagPeriods'),
    u8('equalCarPerformance'), u8('recoveryMode'), u8('flashbackLimit'), u8('surfaceType'), u8('lowFuelMode'),
    u8('raceStarts'), u8('tyreTemperature'), u8('pitLaneTyreSim'), u8('carDamage'), u8('carDamageRate'),
    u8('collisions'), u8('collisionsOffForFirstLapOnly'), u8('mpUnsafePitRelease'), u8('mpOffForGriefing'),
    u8('cornerCuttingStringency'), u8('parcFermeRules'), u8('pitStopExperience'), u8('safetyCar'),
    u8('safetyCarExperience'), u8('formationLap'), u8('formationLapExperience'), u8('redFlags'),
    u8('affectsLicenceLevelSolo'), u8('affectsLicenceLevelMP'), u8('numSessionsInWeekend'),
    ['weekendStructure', 'u8', 12], ['sector2LapDistanceStart', 'f32'], ['sector3LapDistanceStart', 'f32'],
  ];
  if (is26) {
    sessionFields.push(
      u8('activeAeroTrackStatus'), u8('numActiveAeroZonesFull'), ['activeAeroZonesFull', zone, 8],
      u8('numActiveAeroZonesPartial'), ['activeAeroZonesPartial', zone, 8], u8('numDRSZones'), ['drsZones', zone, 4],
      ['startReactionTime', 'f32'], u8('antiLockBrakesAssist'), u8('tractionControlAssist'),
      u8('dynamicRacingLineHiVis'), u8('dynamicRacingLineColourBlind'), u8('recurringRewindPrompt'),
    );
  }

  const lapData = struct([
    ['lastLapTimeInMS', 'u32'], ['currentLapTimeInMS', 'u32'], ['sector1TimeMSPart', 'u16'], u8('sector1TimeMinutesPart'),
    ['sector2TimeMSPart', 'u16'], u8('sector2TimeMinutesPart'), ['deltaToCarInFrontMSPart', 'u16'],
    u8('deltaToCarInFrontMinutesPart'), ['deltaToRaceLeaderMSPart', 'u16'], u8('deltaToRaceLeaderMinutesPart'),
    ['lapDistance', 'f32'], ['totalDistance', 'f32'], ['safetyCarDelta', 'f32'], u8('carPosition'), u8('currentLapNum'),
    u8('pitStatus'), u8('numPitStops'), u8('sector'), u8('currentLapInvalid'), u8('penalties'), u8('totalWarnings'),
    u8('cornerCuttingWarnings'), u8('numUnservedDriveThroughPens'), u8('numUnservedStopGoPens'), u8('gridPosition'),
    u8('driverStatus'), u8('resultStatus'), u8('pitLaneTimerActive'), ['pitLaneTimeInLaneInMS', 'u16'],
    ['pitStopTimerInMS', 'u16'], u8('pitStopShouldServePen'), ['speedTrapFastestSpeed', 'f32'], u8('speedTrapFastestLap'),
  ]);

  const livery = struct([u8('red'), u8('green'), u8('blue')]);
  const participant = struct([
    u8('aiControlled'), ['driverId', idType], ['networkId', idType], ['teamId', idType], u8('myTeam'),
    u8('raceNumber'), u8('nationality'), ['name', 'str', 32], u8('yourTelemetry'), u8('showOnlineNames'),
    ['techLevel', 'u16'], u8('platform'), u8('numColours'), ['liveryColours', livery, 4],
  ]);

  const carSetup = struct([
    u8('frontWing'), u8('rearWing'), u8('onThrottle'), u8('offThrottle'), ['frontCamber', 'f32'],
    ['rearCamber', 'f32'], ['frontToe', 'f32'], ['rearToe', 'f32'], u8('frontSuspension'), u8('rearSuspension'),
    u8('frontAntiRollBar'), u8('rearAntiRollBar'), u8('frontSuspensionHeight'), u8('rearSuspensionHeight'),
    u8('brakePressure'), u8('brakeBias'), u8('engineBraking'), ['rearLeftTyrePressure', 'f32'],
    ['rearRightTyrePressure', 'f32'], ['frontLeftTyrePressure', 'f32'], ['frontRightTyrePressure', 'f32'],
    u8('ballast'), ['fuelLoad', 'f32'],
  ]);

  const carTelemetry = struct([
    ['speed', 'u16'], ['throttle', 'f32'], ['steer', 'f32'], ['brake', 'f32'], u8('clutch'), ['gear', 'i8'],
    ['engineRPM', 'u16'], u8('drs'), u8('revLightsPercent'), ['revLightsBitValue', 'u16'],
    ['brakesTemperature', 'u16', 4], ['tyresSurfaceTemperature', 'u8', 4], ['tyresInnerTemperature', 'u8', 4],
    ['engineTemperature', is26 ? 'u8' : 'u16'], ['tyresPressure', 'f32', 4], ['surfaceType', 'u8', 4],
  ]);

  const carStatusFields = [
    u8('tractionControl'), u8('antiLockBrakes'), u8('fuelMix'), u8('frontBrakeBias'), u8('pitLimiterStatus'),
    ['fuelInTank', 'f32'], ['fuelCapacity', 'f32'], ['fuelRemainingLaps', 'f32'], ['maxRPM', 'u16'], ['idleRPM', 'u16'],
    u8('maxGears'), u8('drsAllowed'), ['drsActivationDistance', 'u16'], u8('actualTyreCompound'),
    u8('visualTyreCompound'), u8('tyresAgeLaps'), ['vehicleFiaFlags', 'i8'], ['enginePowerICE', 'f32'],
    ['enginePowerMGUK', 'f32'], ['ersStoreEnergy', 'f32'], u8('ersDeployMode'), ['ersHarvestedThisLapMGUK', 'f32'],
    ['ersHarvestedThisLapMGUH', 'f32'],
  ];
  if (is26) carStatusFields.push(['ersHarvestedLimitPerLap', 'f32']);
  carStatusFields.push(['ersDeployedThisLap', 'f32'], u8('networkPaused'));
  const carStatus = struct(carStatusFields);

  const finalClass = struct([
    u8('position'), u8('numLaps'), u8('gridPosition'), u8('points'), u8('numPitStops'), u8('resultStatus'),
    u8('resultReason'), ['bestLapTimeInMS', 'u32'], ['totalRaceTime', 'f64'], u8('penaltiesTime'), u8('numPenalties'),
    u8('numTyreStints'), ['tyreStintsActual', 'u8', 8], ['tyreStintsVisual', 'u8', 8], ['tyreStintsEndLaps', 'u8', 8],
  ]);

  const lobby = struct([
    u8('aiControlled'), ['teamId', idType], u8('nationality'), u8('platform'), ['name', 'str', 32], u8('carNumber'),
    u8('yourTelemetry'), u8('showOnlineNames'), ['techLevel', 'u16'], u8('readyStatus'),
  ]);

  const carDamage = struct([
    ['tyresWear', 'f32', 4], ['tyresDamage', 'u8', 4], ['brakesDamage', 'u8', 4], ['tyreBlisters', 'u8', 4],
    u8('frontLeftWingDamage'), u8('frontRightWingDamage'), u8('rearWingDamage'), u8('floorDamage'),
    u8('diffuserDamage'), u8('sidepodDamage'), u8('drsFault'), u8('ersFault'), u8('gearBoxDamage'),
    u8('engineDamage'), u8('engineMGUHWear'), u8('engineESWear'), u8('engineCEWear'), u8('engineICEWear'),
    u8('engineMGUKWear'), u8('engineTCWear'), u8('engineBlown'), u8('engineSeized'),
  ]);

  const lapHistory = struct([
    ['lapTimeInMS', 'u32'], ['sector1TimeMSPart', 'u16'], u8('sector1TimeMinutesPart'), ['sector2TimeMSPart', 'u16'],
    u8('sector2TimeMinutesPart'), ['sector3TimeMSPart', 'u16'], u8('sector3TimeMinutesPart'), u8('lapValidBitFlags'),
  ]);
  const stintHistory = struct([u8('endLap'), u8('tyreActualCompound'), u8('tyreVisualCompound')]);

  const tyreSet = struct([
    u8('actualTyreCompound'), u8('visualTyreCompound'), u8('wear'), u8('available'), u8('recommendedSession'),
    u8('lifeSpan'), u8('usableLife'), ['lapDeltaTime', 'i16'], u8('fitted'),
  ]);

  const ttSet = struct([
    u8('carIdx'), ['teamId', idType], ['lapTimeInMS', 'u32'], ['sector1TimeInMS', 'u32'], ['sector2TimeInMS', 'u32'],
    ['sector3TimeInMS', 'u32'], u8('tractionControl'), u8('gearboxAssist'), u8('antiLockBrakes'),
    u8('equalCarPerformance'), u8('customSetup'), u8('valid'),
  ]);

  const f4 = (n) => [n, 'f32', 4];
  const f = (n) => [n, 'f32'];

  const packets = {
    0: struct([['carMotionData', carMotion, N]]),
    1: struct(sessionFields),
    2: struct([['lapData', lapData, N], u8('timeTrialPBCarIdx'), u8('timeTrialRivalCarIdx')]),
    3: struct([['eventStringCode', 'u8', 4], ['eventDetails', 'u8', 12]]),
    4: struct([u8('numActiveCars'), ['participants', participant, N]]),
    5: struct([['carSetups', carSetup, N], ['nextFrontWingValue', 'f32']]),
    6: struct([['carTelemetryData', carTelemetry, N], u8('mfdPanelIndex'), u8('mfdPanelIndexSecondaryPlayer'), ['suggestedGear', 'i8']]),
    7: struct([['carStatusData', carStatus, N]]),
    8: struct([u8('numCars'), ['classificationData', finalClass, N]]),
    9: struct([u8('numPlayers'), ['lobbyPlayers', lobby, N]]),
    10: struct([['carDamageData', carDamage, N]]),
    11: struct([
      u8('carIdx'), u8('numLaps'), u8('numTyreStints'), u8('bestLapTimeLapNum'), u8('bestSector1LapNum'),
      u8('bestSector2LapNum'), u8('bestSector3LapNum'), ['lapHistoryData', lapHistory, 100],
      ['tyreStintsHistoryData', stintHistory, 8],
    ]),
    12: struct([u8('carIdx'), ['tyreSetData', tyreSet, 20], u8('fittedIdx')]),
    13: struct([
      f4('suspensionPosition'), f4('suspensionVelocity'), f4('suspensionAcceleration'), f4('wheelSpeed'),
      f4('wheelSlipRatio'), f4('wheelSlipAngle'), f4('wheelLatForce'), f4('wheelLongForce'), f('heightOfCOGAboveGround'),
      f('localVelocityX'), f('localVelocityY'), f('localVelocityZ'), f('angularVelocityX'), f('angularVelocityY'),
      f('angularVelocityZ'), f('angularAccelerationX'), f('angularAccelerationY'), f('angularAccelerationZ'),
      f('frontWheelsAngle'), f4('wheelVertForce'), f('frontAeroHeight'), f('rearAeroHeight'), f('frontRollAngle'),
      f('rearRollAngle'), f('chassisYaw'), f('chassisPitch'), f4('wheelCamber'), f4('wheelCamberGain'),
    ]),
    14: struct([['playerSessionBestDataSet', ttSet], ['personalBestDataSet', ttSet], ['rivalDataSet', ttSet]]),
    15: struct([u8('numLaps'), u8('lapStart'), ['positionForVehicleIdx', 'u8', 50 * N]]),
  };
  if (is26) {
    packets[16] = struct([['carTelemetry2Data', struct([
      u8('activeAeroMode'), u8('activeAeroAvailable'), ['activeAeroActivationDistance', 'u16'], u8('overtakeAvailable'),
      u8('overtakeActive'), ['overtakeActivationDistance', 'u16'], u8('regulations2026'), u8('drivingWrongWay'),
    ]), N]]);
  }
  return { format, numCars: N, packets };
}

export const SCHEMAS = Object.fromEntries(SUPPORTED_FORMATS.map((f) => [f, build(f)]));

// Verifica di coerenza: dimensione calcolata == dimensione dichiarata dalla specifica
export function validateSchemas() {
  const errors = [];
  for (const fmt of SUPPORTED_FORMATS) {
    for (const [id, s] of Object.entries(SCHEMAS[fmt].packets)) {
      const got = HEADER.size + s.size;
      const want = EXPECTED_SIZES[fmt][id];
      if (got !== want) errors.push(`formato ${fmt} pacchetto ${id}: ${got} byte, attesi ${want}`);
    }
  }
  return errors;
}
