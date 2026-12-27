import { request } from './network.mjs';
import { airportTimeZone } from './airport-timezones.mjs';
import { waypointTimeZone } from './navlog-metadata.mjs';
import { ofpNotamBriefing } from '../public/notam-model.js';
import { parseIcaoAltBand, parseIcaoMovement, parseIcaoPolygon } from '../public/sigwx-model.js';
import { iataToIcao } from '../public/airline-logos.js';
// Keep planned values separate from future simulator telemetry.
const value = (v) => typeof v === 'string' || typeof v === 'number' ? String(v).trim() || null : null;
const upper = (v) => value(v)?.toUpperCase() ?? null;
const records = v => (Array.isArray(v) ? v : [v]).filter(item => item && typeof item === 'object');
function numeric(v) {
  const s = value(v);
  return s !== null && Number.isFinite(Number(s)) ? Number(s) : null;
}

// SimBrief's lower-level scenarios describe the whole OFP, including winds
// and aircraft performance. Keep the provider's signs, seconds and mass unit.
function lowerLevelImpacts(raw, weightUnit) {
  const initial = numeric(raw.general.initial_altitude);
  if (!(initial > 0)) return [];
  const delta = (difference, total, baseline) => numeric(difference) ??
    (numeric(total) > 0 && numeric(baseline) > 0 ? numeric(total) - numeric(baseline) : null);
  const levels = [];
  for (let dropFt = 1000; dropFt <= 6000 && dropFt < initial; dropFt += 1000) {
    const key = 'minus_' + dropFt + 'ft';
    if (!Object.hasOwn(raw.impacts ?? {}, key)) continue;
    const item = raw.impacts[key];
    const level = numeric(item?.initial_fl);
    // Empty elements mean unavailable. Never apply a different FL's figures.
    const valid = item && typeof item === 'object' && !Array.isArray(item) &&
      (item.initial_fl == null || level * 100 === initial - dropFt);
    levels.push({
      dropFt,
      timeSeconds: valid ? delta(item.time_difference, item.time_enroute, raw.times?.est_time_enroute) : null,
      burn: valid && weightUnit ? delta(item.burn_difference, item.enroute_burn, raw.fuel?.enroute_burn) : null,
    });
  }
  return levels;
}

const compactId = v => upper(v)?.replace(/[^A-Z0-9]/gu, '') || null;

/**
 * Resolve a 3-letter ICAO airline designator from explicit SimBrief carrier fields or
 * flight identifiers, mapping known 2-letter IATA codes (e.g. CX / CX584 -> CPA) while
 * leaving unknown carriers null.
 */
export function resolveAirlineIcao({ icao, iata, callsign, flightNumber, registration } = {}) {
  const explicit = upper(icao);
  if (explicit && /^[A-Z]{3}$/u.test(explicit)) return explicit;
  if (explicit && Object.hasOwn(iataToIcao, explicit)) return iataToIcao[explicit];
  const explicitIata = upper(iata);
  if (explicitIata && Object.hasOwn(iataToIcao, explicitIata)) return iataToIcao[explicitIata];
  const regCompact = compactId(registration);
  for (const candidate of [upper(callsign), upper(flightNumber)]) {
    if (!candidate) continue;
    const icaoPrefix = candidate.match(/^([A-Z]{3})\s*(?=[0-9])/u)?.[1];
    if (icaoPrefix) return icaoPrefix;
    const iataPrefix = candidate.match(/^([A-Z]{2})\s*(?=[0-9])/u)?.[1];
    if (iataPrefix && Object.hasOwn(iataToIcao, iataPrefix)) {
      if (regCompact && compactId(candidate) === regCompact) continue;
      return iataToIcao[iataPrefix];
    }
  }
  return null;
}

/** Backfill a missing or IATA airline ICAO on a previously cached/recovered plan. */
export function normalizePlanAirline(plan) {
  if (!plan?.flight) return plan;
  const airline = plan.flight.airline;
  const current = typeof airline === 'string' ? airline : airline?.icao;
  const resolved = resolveAirlineIcao({
    icao: current,
    callsign: typeof airline === 'object' ? airline?.callsign : null,
    flightNumber: plan.flight.number,
    registration: plan.flight.registration,
  });
  if (!resolved || resolved === current) return plan;
  if (airline && typeof airline === 'object') {
    const name = !airline.name || airline.name === 'AkiEFB' || airline.name === current ? resolved : airline.name;
    return { ...plan, flight: { ...plan.flight, airline: { ...airline, icao: resolved, name } } };
  }
  return { ...plan, flight: { ...plan.flight, airline: { icao: resolved, callsign: null, name: resolved, logo: null } } };
}

/** Logo assets are supplied locally; unknown airlines never use another airline's logo. */
export function resolveAirline(plan, brands = {}) {
  const callsign = upper(plan.atc?.callsign);
  const icao = resolveAirlineIcao({
    icao: plan.general?.icao_airline,
    iata: plan.general?.iata_airline,
    callsign,
    flightNumber: plan.general?.flight_number,
    registration: plan.aircraft?.reg,
  });
  const brand = icao ? brands[icao] : null;
  return {
    icao,
    callsign: callsign ?? (icao && value(plan.general?.flight_number)
      ? `${icao}${value(plan.general.flight_number)}` : null),
    name: value(brand?.name) ?? icao ?? 'AkiEFB',
    logo: value(brand?.logo),
  };
}

export function parseSimBrief(input, brands = {}) {
  const raw = typeof input === 'string' ? JSON.parse(input) : input;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('SimBrief response must be a JSON object.');
  const status = value(raw.fetch?.status);
  if (status && !/^success$/iu.test(status)) throw new Error(`SimBrief: ${status}`);
  const origin = upper(raw.origin?.icao_code);
  const destination = upper(raw.destination?.icao_code);
  if (!origin || !destination || !raw.general) throw new Error('Missing SimBrief origin, destination or general data.');
  const units = upper(raw.params?.units ?? raw.general?.units);
  const weightUnit = ['KGS', 'KG'].includes(units) ? 'kg' : ['LBS', 'LB'].includes(units) ? 'lb' : null;
  const navlog = records(raw.navlog?.fix);
  const fuelBuckets = records(raw.fuel_extra?.bucket);
  const tankeringBucket = fuelBuckets.find(bucket => upper(bucket.label) === 'TANKERING');
  const tankering = numeric(tankeringBucket?.fuel);
  const optionalExtra = numeric(raw.fuel?.extra_optional);
  const extraBucket = fuelBuckets.find(bucket => upper(bucket.label) === 'EXTRA');
  const discretionaryExtra = optionalExtra != null && tankering != null
    ? Math.max(0, optionalExtra - tankering) : numeric(extraBucket?.fuel);
  const minimumTakeoff = numeric(raw.fuel?.min_takeoff), taxi = numeric(raw.fuel?.taxi);
  const tankeringSeconds = numeric(tankeringBucket?.time);
  const optionalSeconds = numeric(raw.times?.extrafuel_time);
  const extraSeconds = optionalSeconds != null && tankeringSeconds != null
    ? Math.max(0, optionalSeconds - tankeringSeconds) : numeric(extraBucket?.time);
  const enduranceSeconds = numeric(raw.times?.endurance);
  // Count roster entries, not dispatch staff. SimBrief does not supply a certified crew total here.
  const flightDeckCount = [raw.crew?.cpt, raw.crew?.fo].map(value).filter(Boolean).length;
  const fa = raw.crew?.fa;
  const attendants = (Array.isArray(fa) ? fa : fa == null ? [] : [fa]).map(value).filter(Boolean);
  const cabinCount = (value(raw.crew?.pu) ? 1 : 0) + attendants.length;
  const hasCrewRoster = flightDeckCount + cabinCount > 0;
  const passengerCount = numeric(raw.weights?.pax_count ?? raw.general.passengers);
  const passengerUnitWeight = numeric(raw.weights?.pax_weight);
  // SimBrief returns one alternate as an object and several as an array.
  const alternates = records(raw.alternate).filter(airport => value(airport.icao_code));
  const ofpSigmets = records(raw.sigmets?.sigmet).map(sig => {
    const text = value(sig.text) ?? '';
    const alt = parseIcaoAltBand(text);
    const startSec = numeric(sig.start);
    const endSec = numeric(sig.end);
    return {
      id: value(sig.id),
      fir: upper(sig.fir),
      firName: value(sig.fir_name),
      hazard: upper(sig.hazard),
      qualifier: upper(sig.qualifier),
      validFrom: startSec != null ? new Date(startSec * 1000).toISOString() : null,
      validTo: endSec != null ? new Date(endSec * 1000).toISOString() : null,
      baseFl: alt.baseFl,
      topFl: alt.topFl,
      movement: parseIcaoMovement(text),
      ring: parseIcaoPolygon(text),
      text,
    };
  }).filter(sig => sig.hazard || sig.text);
  const imgDir = value(raw.images?.directory);
  const sigwxImg = records(raw.images?.map).find(m => /sigwx/iu.test(value(m?.name) ?? '') || /sigwx/iu.test(value(m?.link) ?? ''));
  const sigwxChartUrl = imgDir && value(sigwxImg?.link) ? `${imgDir.replace(/\/?$/u, '/')}${value(sigwxImg.link)}` : null;

  function fixWindProfile(fix) {
    const levels = records(fix?.wind_data?.level)
      .map(l => ({
        altitudeFt: numeric(l.altitude),
        directionDeg: numeric(l.wind_dir),
        speedKt: numeric(l.wind_spd),
      }))
      .filter(l => l.altitudeFt != null && l.directionDeg != null && l.speedKt != null)
      .sort((a, b) => a.altitudeFt - b.altitudeFt);
    if (!levels.length) return { maxWind: null, verticalShearKtPer1kFt: null };
    const maxWind = levels.reduce((best, l) => l.speedKt > best.speedKt ? l : best, levels[0]);
    const cruiseAlt = numeric(fix.altitude_feet);
    let maxShear = 0;
    for (let i = 1; i < levels.length; i++) {
      const a = levels[i - 1], b = levels[i];
      const dAlt = (b.altitudeFt - a.altitudeFt) / 1000;
      if (dAlt < 1) continue;
      if (cruiseAlt != null && (b.altitudeFt < cruiseAlt - 8000 || a.altitudeFt > cruiseAlt + 8000)) continue;
      const ax = a.speedKt * Math.sin(a.directionDeg * Math.PI / 180);
      const ay = a.speedKt * Math.cos(a.directionDeg * Math.PI / 180);
      const bx = b.speedKt * Math.sin(b.directionDeg * Math.PI / 180);
      const by = b.speedKt * Math.cos(b.directionDeg * Math.PI / 180);
      const shearPer1k = Math.hypot(bx - ax, by - ay) / dAlt;
      if (shearPer1k > maxShear) maxShear = shearPer1k;
    }
    return {
      maxWind: { altitudeFt: maxWind.altitudeFt, directionDeg: maxWind.directionDeg, speedKt: maxWind.speedKt },
      verticalShearKtPer1kFt: maxShear > 0 ? Math.round(maxShear * 10) / 10 : null,
    };
  }
  return {
    source: 'simbrief',
    generatedUnix: numeric(raw.params?.time_generated),
    notamBriefing: ofpNotamBriefing(raw.text?.plan_html),
    ofpSigmets,
    sigwxChartUrl,
    airac: value(raw.params?.airac),
    release: value(raw.general?.release),
    atcFlightPlan: typeof raw.atc?.flightplan_text === 'string' && raw.atc.flightplan_text.trim()
      ? raw.atc.flightplan_text : null,
    flight: {
      airline: resolveAirline(raw, brands),
      number: value(raw.general.flight_number),
      origin, destination,
      originIata: upper(raw.origin?.iata_code),
      destinationIata: upper(raw.destination?.iata_code),
      originTimeZone: airportTimeZone(origin),
      destinationTimeZone: airportTimeZone(destination),
      originLatitude: numeric(raw.origin?.pos_lat),
      originLongitude: numeric(raw.origin?.pos_long),
      destinationLatitude: numeric(raw.destination?.pos_lat),
      destinationLongitude: numeric(raw.destination?.pos_long),
      originTransitionAltitudeFt: numeric(raw.origin?.trans_alt),
      destinationTransitionLevelFt: numeric(raw.destination?.trans_level),
      alternate: upper(alternates[0]?.icao_code),
      aircraft: upper(raw.aircraft?.icaocode ?? raw.general.icao_aircraft),
      aircraftName: value(raw.aircraft?.name),
      registration: upper(raw.aircraft?.reg),
      route: value(raw.general.route),
      cruiseAltitudeFt: numeric(raw.general.initial_altitude),
      costIndex: numeric(raw.general.costindex),
      distanceNm: numeric(raw.general.route_distance),
      passengers: numeric(raw.weights?.pax_count ?? raw.general.passengers),
      cargo: numeric(raw.weights?.cargo),
      originName: value(raw.origin?.name),
      destinationName: value(raw.destination?.name),
      departureRunway: value(raw.origin?.plan_rwy),
      arrivalRunway: value(raw.destination?.plan_rwy),
      // An ILS frequency or a STAR is not evidence of the planned approach.
      arrivalApproach: value(raw.destination?.plan_approach ?? raw.destination?.approach),
      fin: value(raw.aircraft?.fin),
      selcal: value(raw.aircraft?.selcal),
      fuelFactor: numeric(raw.aircraft?.fuelfactor),
      cruiseProfile: value(raw.general.cruise_profile),
      isaDeviation: numeric(raw.general.avg_temp_dev),
      sid: value(raw.general.sid_ident),
      sidTransition: value(raw.general.sid_trans),
      star: value(raw.general.star_ident),
      starTransition: value(raw.general.star_trans),
      averageWindComponentKt: numeric(raw.general.avg_wind_comp),
      averageFuelFlow: numeric(raw.fuel?.avg_fuel_flow),
      topOfClimbTemperatureC: numeric(navlog.find(fix => fix.ident === 'TOC')?.oat),
    },
    crew: {
      flightDeckCount: hasCrewRoster ? flightDeckCount : null,
      cabinCount: hasCrewRoster ? cabinCount : null,
      totalCount: hasCrewRoster ? flightDeckCount + cabinCount : null,
      countSource: hasCrewRoster ? 'roster' : null,
    },
    alternates: alternates.map(airport => {
      const latitude = numeric(airport.pos_lat);
      const longitude = numeric(airport.pos_long);
      return {
        icao: upper(airport.icao_code),
        iata: upper(airport.iata_code),
        name: value(airport.name),
        runway: value(airport.plan_rwy),
        distanceNm: numeric(airport.distance),
        burn: numeric(airport.burn),
        eteSeconds: numeric(airport.ete),
        cruiseAltitudeFt: numeric(airport.cruise_altitude),
        timeZone: airportTimeZone(upper(airport.icao_code)),
        ...(latitude != null && longitude != null ? { latitude, longitude } : {}),
      };
    }),
    weather: [raw.origin, raw.destination, ...alternates].filter(a => value(a?.icao_code)).map(a => ({
      icao: upper(a.icao_code), metar: value(a.metar), taf: value(a.taf), issued: value(a.metar_time),
      runway: value(a.plan_rwy),
      atis: records(a.atis).filter(x => value(x.message)).map(x => ({
        network: value(x.network), letter: value(x.letter), message: value(x.message), issued: value(x.issued),
      })),
    })),
    planned: {
      weightUnit,
      levelImpacts: lowerLevelImpacts(raw, weightUnit),
      fuel: {
        ramp: numeric(raw.fuel?.plan_ramp),
        taxi: numeric(raw.fuel?.taxi),
        takeoff: numeric(raw.fuel?.plan_takeoff),
        trip: numeric(raw.fuel?.enroute_burn),
        landing: numeric(raw.fuel?.plan_landing),
        reserve: numeric(raw.fuel?.reserve),
        contingency: numeric(raw.fuel?.contingency),
        alternate: numeric(raw.fuel?.alternate_burn),
        etops: numeric(raw.fuel?.etops),
        extra: numeric(raw.fuel?.extra),
        requirements: minimumTakeoff != null && taxi != null ? minimumTakeoff + taxi : null,
        tankering,
        discretionaryExtra,
      },
      weights: {
        passengers: passengerCount != null && passengerUnitWeight != null ? passengerCount * passengerUnitWeight : null,
        zeroFuel: numeric(raw.weights?.est_zfw),
        takeoff: numeric(raw.weights?.est_tow),
        landing: numeric(raw.weights?.est_ldw),
        operatingEmpty: numeric(raw.weights?.oew),
        payload: numeric(raw.weights?.payload),
        maxZeroFuel: numeric(raw.weights?.max_zfw),
        maxTakeoff: numeric(raw.weights?.max_tow),
        maxLanding: numeric(raw.weights?.max_ldw),
      },
      times: {
        offBlockUnix: numeric(raw.times?.sched_out),
        estimatedOffBlockUnix: numeric(raw.times?.est_out),
        takeoffUnix: numeric(raw.times?.sched_off),
        estimatedTakeoffUnix: numeric(raw.times?.est_off),
        landingUnix: numeric(raw.times?.sched_on),
        onBlockUnix: numeric(raw.times?.sched_in),
        enrouteSeconds: numeric(raw.times?.est_time_enroute),
        estimatedBlockSeconds: numeric(raw.times?.est_block),
        estimatedLandingUnix: numeric(raw.times?.est_on),
        estimatedOnBlockUnix: numeric(raw.times?.est_in),
        taxiSeconds: numeric(raw.times?.taxi_out),
        taxiInSeconds: numeric(raw.times?.taxi_in),
        contingencySeconds: numeric(raw.times?.contfuel_time),
        reserveSeconds: numeric(raw.times?.reserve_time),
        etopsSeconds: numeric(raw.times?.etopsfuel_time),
        extraSeconds: numeric(raw.times?.extrafuel_time),
        enduranceSeconds: numeric(raw.times?.endurance),
        tankeringSeconds,
        discretionaryExtraSeconds: extraSeconds,
        requiredFuelSeconds: enduranceSeconds != null && tankeringSeconds != null && extraSeconds != null
          ? Math.max(0, enduranceSeconds - tankeringSeconds - extraSeconds) : null,
      },
      navlog: navlog.map(fix => {
        const windProf = fixWindProfile(fix);
        return {
          ident: value(fix.ident),
          name: value(fix.name),
          type: value(fix.type),
          frequency: value(fix.frequency),
          fir: value(fix.fir),
          moraFt: numeric(fix.mora),
          distanceNm: numeric(fix.distance),
          trackMagDeg: numeric(fix.track_mag),
          trueAirspeedKt: numeric(fix.true_airspeed),
          groundSpeedKt: numeric(fix.groundspeed),
          windDirectionDeg: numeric(fix.wind_dir),
          windSpeedKt: numeric(fix.wind_spd),
          shear: numeric(fix.shear),
          tropopauseFt: numeric(fix.tropopause_feet),
          oatC: numeric(fix.oat),
          maxWind: windProf.maxWind,
          verticalShearKtPer1kFt: windProf.verticalShearKtPer1kFt,
          timeLegSeconds: numeric(fix.time_leg),
          minimumFuel: numeric(fix.fuel_min_onboard),
          latitude: numeric(fix.pos_lat),
          longitude: numeric(fix.pos_long),
          timeZone: waypointTimeZone(numeric(fix.pos_lat),numeric(fix.pos_long)),
          altitudeFt: numeric(fix.altitude_feet),
          fuelRemaining: numeric(fix.fuel_plan_onboard),
          // Accumulated enroute seconds measured from wheels off.
          timeTotalSeconds: numeric(fix.time_total),
          stage: value(fix.stage),
          viaAirway: value(fix.via_airway),
        };
      }),
    },
    // Disconnected must not be represented as simulated zero values.
    actual: null,
  };
}

export async function fetchSimBrief({ pilotId, username, brands = {}, fetcher = fetch, preserveOriginal }) {
  const id = value(pilotId);
  const user = value(username);
  if (Boolean(id) === Boolean(user)) throw new Error('Provide exactly one Pilot ID or username.');
  if (id && !/^\d+$/u.test(id)) throw new Error('Pilot ID must contain digits only.');
  const url = new URL('https://www.simbrief.com/api/xml.fetcher.php');
  url.searchParams.set(id ? 'userid' : 'username', id ?? user);
  url.searchParams.set('client', 'akiefb');
  url.searchParams.set('json', '1');
  const response = await request(url, { fetcher });
  if (response.status === 400) throw new Error('SimBrief could not find an OFP (HTTP 400). Check the Pilot ID or generate a flight plan first.');
  if (!response.ok) throw new Error(`SimBrief request failed (HTTP ${response.status}).`);
  try {
    const raw = await response.json();
    const plan = parseSimBrief(raw, brands);
    if (preserveOriginal) {
      try {
        const original = await preserveOriginal(raw, id ?? user);
        if (original) plan.originalOfp = original;
      } catch { /* A document cache failure must not prevent flight import. */ }
    }
    return plan;
  }
  catch (error) {
    if (error instanceof SyntaxError) throw new Error('SimBrief returned an unreadable plan. Generate a new OFP or try again.', { cause: error });
    throw error;
  }
}
