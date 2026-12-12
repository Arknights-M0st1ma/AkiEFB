const OFP_HEADER = /^[ \t]*(?:\[[ \t]*NOTAMS?[ \t]*\]|NOTAMS?|LIDO-NOTAM-BULLETIN INCLUDES[^\n]*)[ \t]*$/imu;
const OFP_END = /^[ \t]*=*[ \t]*END OF (?:LIDO-)?NOTAM[- ]BULLETIN\b[^\n]*$/imu;
const NEXT_SECTION = /^[ \t]*(?:\[[ \t]*[A-Z][^\]\n]*\]|CREW INFORMATION|ADDITIONAL BRIEFING DOCUMENTS)[ \t]*$/imu;
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—' };

/** Keep just the published NOTAM section of the SimBrief OFP. */
export function ofpNotamBriefing(html) {
  if (typeof html !== 'string') return null;
  const text = html
    .replace(/\r\n?/gu, '\n')
    .replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/giu, '')
    .replace(/<br\b[^>]*>|<\/(?:pre|p|div|tr|h[1-6])\s*>/giu, '\n')
    .replace(/<\/?[a-z][^>]*>/giu, '')
    .replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp|ndash|mdash);/giu, (entity, name) => {
      if (name[0] !== '#') return ENTITIES[name.toLowerCase()];
      const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return code <= 0x10ffff ? String.fromCodePoint(code) : entity;
    })
    .replace(/\u00a0/gu, ' ');
  const heading = OFP_HEADER.exec(text);
  if (!heading) return null;
  const tail = text.slice(heading.index + heading[0].length);
  const end = OFP_END.exec(tail);
  const next = NEXT_SECTION.exec(tail);
  const limit = end ? end.index + end[0].length : next?.index;
  return (heading[0] + tail.slice(0, limit)).trim();
}

const ABBREVIATIONS = {
  'ACFT STANDS': 'aircraft stands', 'ACFT STAND': 'aircraft stand', 'ACFT': 'aircraft',
  'HR OF SER': 'hours of service', 'NOT AVBL': 'unavailable', 'U/S': 'out of service',
  'RWY': 'runway', 'RWYS': 'runways', 'TWY': 'taxiway', 'TWYS': 'taxiways', 'TXL': 'taxilane',
  'THR': 'threshold', 'DTHR': 'displaced threshold', 'LGT': 'lighting', 'LGTD': 'lighted',
  'CLSD': 'closed', 'AVBL': 'available', 'BTN': 'between', 'SECN': 'section',
  'APCH': 'approach', 'OBST': 'obstacle', 'ELEV': 'elevation', 'HGT': 'height', 'PSN': 'position',
  'AGL': 'above ground level', 'AMSL': 'above mean sea level', 'SFC': 'surface', 'GND': 'ground',
  'WIP': 'work in progress', 'TFC': 'traffic', 'EXC': 'except', 'INOP': 'inoperative', 'AND': 'and',
  'H24': '24 hours', 'UAS': 'unmanned aircraft system', 'WI': 'within', 'WEF': 'effective from',
};
const ABBREVIATION = new RegExp('\\b(?:(RWYS?|TWYS?|TXL|ACFT STANDS?)([ \\t]+[A-Z0-9]{1,3}\\b)|('
  + Object.keys(ABBREVIATIONS).join('|') + '))\\b', 'gu');

function readable(text) {
  return text?.trim().replace(/[^\S\n]+/gu, ' ')
    .replace(ABBREVIATION, (_, facility, ident, abbreviation) => facility
      ? ABBREVIATIONS[facility] + ident : ABBREVIATIONS[abbreviation])
    .replace(/^[a-z]/u, first => first.toUpperCase()) || null;
}

// Only shorten complete, recognised statements. Matching a keyword in isolation
// can turn a lighting outage, an exception or a partial closure into a runway closure.
const STATUS = {
  CLSD: 'closed', CLOSED: 'closed', AVBL: 'available', 'NOT AVBL': 'unavailable',
  'U/S': 'out of service', 'OUT OF SERVICE': 'out of service', INOP: 'inoperative',
  UNREL: 'unreliable', WIP: 'works in progress', 'WORK IN PROGRESS': 'works in progress',
};
const QUALIFIER = {
  '': '', 'DUE TO WIP': ' for works', 'DUE WIP': ' for works', 'DUE TO MAINT': ' for maintenance',
  'EXC EMERG': ' except in emergencies', 'EXC EMERG ACFT': ' except for emergency aircraft',
  'EXC ACFT IN EMERG': ' except for aircraft in an emergency', 'TO LDG': ' to landings', 'TO TKOF': ' to takeoffs',
};
const EQUIPMENT = {
  'LGT': 'lighting', 'THR LGT': 'threshold lights', 'APCH LGT': 'approach lights', 'EDGE LGT': 'edge lights',
  'LOC': 'localizer', 'GP': 'glide path', 'ILS LOC': 'ILS localizer', 'ILS GP': 'ILS glide path',
};
const RUNWAY = /^(?:0?[1-9]|[12]\d|3[0-6])[LCR]?(?:\/(?:0?[1-9]|[12]\d|3[0-6])[LCR]?)?$/u;
const TAXIWAY = /^[A-Z]{1,2}\d{0,2}$/u;
const SURFACES = { TWY: 'taxiway', TXL: 'taxilane', RWY: 'runway' };
const TAXI_REF = '(?:TWY|TXL) [A-Z]{1,2}\\d{0,2}';
const CLOSURE_ITEM = new RegExp('^' + TAXI_REF + '(?: BTN ' + TAXI_REF + ' AND ' + TAXI_REF
  + '| (?:EAST|WEST|NORTH|SOUTH) OF ' + TAXI_REF + ')?$', 'u');
const CONDITION = new RegExp('^(.+?) (' + Object.keys(STATUS).join('|') + ')( .+)?$', 'u');

function facilityName(text) {
  if (text === 'AD' || text === 'AD AP' || text === 'AERODROME') return 'Airport';
  if (text === 'OBST LGT') return 'Obstacle lighting';
  const stand = /^ACFT STAND ([A-Z]?\d{1,3}[A-Z]?)$/u.exec(text);
  if (stand) return 'Stand ' + stand[1];
  const taxiway = /^(TWY|TXL) (\w+)(?: (?:AND|&) \1 (\w+))?( LGT)?$/u.exec(text);
  if (taxiway && TAXIWAY.test(taxiway[2]) && (!taxiway[3] || TAXIWAY.test(taxiway[3]))) {
    const kind = taxiway[1] === 'TWY' ? 'Taxiway' : 'Taxilane';
    return kind + (taxiway[3] ? 's ' + taxiway[2] + ' and ' + taxiway[3] : ' ' + taxiway[2])
      + (taxiway[4] ? ' lighting' : '');
  }
  const runway = /^(?:(ILS|LOC|PAPI|VASI|APCH LGT) )?RWY ([\dLCR/]+)(?: (PAPI|VASI|(?:APCH |EDGE |THR )?LGT|LOC|GP|DME))?$/u.exec(text);
  if (runway && RUNWAY.test(runway[2]) && (!runway[1] || !runway[3] || runway[1] === 'ILS')) {
    const aid = [runway[1], runway[3]].filter(Boolean).join(' ');
    return 'Runway ' + runway[2] + (aid ? ' ' + (EQUIPMENT[aid] ?? aid) : '');
  }
  const navaid = /^(?:NAV )?((?:VOR(?:\/DME)?|DME|NDB) [A-Z]{2,3})$/u.exec(text);
  if (navaid && !navaid[1].endsWith(' NOT')) return navaid[1];
  return null;
}

function headlineClause(text) {
  const threshold = /^RWY (\w+) THR (?:DSPLCD|DISPLACED) (?:BY )?(\d+) ?(FT|M)$/u.exec(text);
  if (threshold && RUNWAY.test(threshold[1])) {
    return 'Runway ' + threshold[1] + ' threshold displaced by ' + threshold[2] + ' ' + threshold[3].toLowerCase();
  }
  // A segment can be specified either side of CLSD. Keep both endpoints.
  let segment = '';
  const between = / BTN (RWY|TWY|TXL) ([A-Z0-9/]+) AND (?:(RWY|TWY|TXL) )?([A-Z0-9/]+)(?= |$)/u.exec(text);
  if (between) {
    const [, first, a, second = first, b] = between;
    if (!(first === 'RWY' ? RUNWAY : TAXIWAY).test(a) || !(second === 'RWY' ? RUNWAY : TAXIWAY).test(b)) return null;
    segment = first === second
      ? ' between ' + SURFACES[first] + 's ' + a + ' and ' + b
      : ' between ' + SURFACES[first] + ' ' + a + ' and ' + SURFACES[second] + ' ' + b;
    text = text.replace(between[0], '');
  }
  const abeam = / ABM STAND ([A-Z]?\d{1,3}[A-Z]?(?:(?:, | AND )(?:STAND )?[A-Z]?\d{1,3}[A-Z]?)*)(?= |$)/u.exec(text);
  if (abeam && !segment && /^(TWY|TXL) /u.test(text)) {
    const stands = abeam[1].replace(/STAND /gu, '').replace(/ AND /gu, ' and ');
    segment = ' abeam stand' + (stands.includes(' ') ? 's ' : ' ') + stands;
    text = text.replace(abeam[0], '');
  }
  const downgrade = /^((?:TWY|TXL) \w+) DOWNGRADED? TO CODE ([A-F])( DUE (?:TO )?WIP)?$/u.exec(text);
  if (downgrade) {
    const name = facilityName(downgrade[1]);
    return name && name + ' downgraded to Code ' + downgrade[2] + segment + (downgrade[3] ? ' for works' : '');
  }
  const statement = CONDITION.exec(text);
  if (!statement) return null;
  const [, subject, state, tail = ''] = statement;
  if (!Object.hasOwn(QUALIFIER, tail.trim())) return null;
  const name = facilityName(subject);
  return name && name + ' ' + STATUS[state] + segment + QUALIFIER[tail.trim()];
}

function noticeHeadline(description, amendment) {
  if (amendment?.[1] === 'C') return amendment[2] ? 'Cancels NOTAM ' + amendment[2] + '.' : 'NOTAM cancellation.';
  if (!description || description.length > 240) return null;
  const clauses = description.replace(/\s+/gu, ' ').replace(/\.$/u, '').split(/\. /u);
  if (clauses.length > 2) return null;
  const parts = clauses.map(headlineClause);
  if (parts.some(part => !part)) return null;
  if (parts[1]) parts[1] = parts[1].replace(/^[A-Z][a-z]/u, s => s.toLowerCase());
  return parts.join(' and ') + '.';
}

function droneLocation(text) {
  const area = text.split(/ BOUNDED BY | \(\d{6}[NS]/u)[0].replace(/^AREAS? /u, '')
    .replace(/ \(APRX [^()]+\)/gu, '').replace(/\.$/u, '');
  if (!area || area.length > 95 || /\d{6}[NS]/u.test(area)) return 'in the published areas';
  const direction = /^((?:NORTH|SOUTH|EAST|WEST) OF) (TWY|TXL|RWY) ([A-Z0-9]+)$/u.exec(area);
  if (direction) return direction[1].toLowerCase() + ' ' + SURFACES[direction[2]] + ' ' + direction[3];
  if (/^(?:NORTH|SOUTH|EAST|WEST) OF /u.test(area)) {
    return area.replace(/\b(?:NORTH|SOUTH|EAST|WEST|CENTRE|OF|RUNWAY|AND)\b/gu, word => word.toLowerCase());
  }
  return 'at ' + area.replace(/\b[A-Z]{2,}\b/gu, word => {
    if (/^(?:AT|THE|AND|OF)$/u.test(word)) return word.toLowerCase();
    if (/^(?:AD|TWY|TXL|RWY|ARP)$/u.test(word)) return word;
    return word[0] + word.slice(1).toLowerCase();
  });
}

// Longer bulletins need a subject line and visible qualifications. Never reduce a
// list to a closure of the entire named surface, or infer runway status from UAS conditions.
function bulletinDigest(description) {
  const list = /^THE FLW (?:TWY|TXL)(?: AND TXL)? CLSD DUE (?:TO )?WIP:?[ \t]*\n([\s\S]+)$/u.exec(description);
  if (list) {
    const rows = list[1].trim().replace(/\.$/u, '').split(/\n+/u).map(line => line.trim().replace(/\s+/gu, ' '));
    if (!rows.every(row => CLOSURE_ITEM.test(row))) return null;
    const kinds = [...new Set(rows.map(row => SURFACES[row.slice(0, 3)]))];
    const affected = rows.map(row => row.replace(' BTN ', ' between ').replace(' AND ', ' and ')
      .replace(/ (EAST|WEST|NORTH|SOUTH) OF /u, word => word.toLowerCase()));
    return {
      headline: rows.length + ' ' + kinds.join(' and ') + (rows.length > 1 ? ' closures' : ' closure') + ' for works.',
      detail: ['Affected', affected.join(' · ')],
    };
  }

  const text = description.replace(/\s+/gu, ' ');
  const uas = /^(?:VARIOUS )?(?:SMALL UNMANNED AIRCRAFT(?: \(DRONE\))?|UAS) OPS WILL TAKE PLACE AT (.+?) (?:THE OPS IS )?SUBJECT TO THE FLW CONDITIONS: (.+)$/u.exec(text);
  if (uas) {
    return {
      headline: 'Conditional drone operations planned ' + droneLocation(uas[1]) + '.',
      detail: ['Conditions', uas[2].replace(/ (?=\d+\))/gu, '\n')],
    };
  }

  // Keep the actual chart instructions beside the heading; a reference alone
  // does not say whether the procedure is available or which aircraft qualify.
  const transition = /^REF APPROACH TRANSITION CHART - RNAV TRANSITION TO ILS RWY *(\w+) ON .+?\. (.+)$/u.exec(text);
  if (transition && RUNWAY.test(transition[1])) {
    const eligibility = /^RNAV TRANSITION FOR ILS RWY *(\w+) AVBL FOR BOTH (RNP \d+) AND (RNAV \d+(?: *\([A-Z/]+\))?) CAPABLE ACFT\.(?: THIS NOTAM SUPPLEMENT .+)?$/u.exec(transition[2]);
    const headline = 'RNAV transition for ILS runway ' + transition[1];
    return {
      headline: eligibility && eligibility[1] === transition[1]
        ? headline + ' available to both ' + eligibility[2] + ' and ' + eligibility[3].replace(/ *\(/u, ' (') + ' capable aircraft.'
        : headline + ' — chart notice.',
      detail: ['Procedure', readable(transition[2])],
    };
  }
  const correction = /^REF AIP .+? IAC (RNP(?: [A-Z])?) RWY *(\w+)( \(AR\))? *\([^)]*\), (.+DISREGARD TYPO .+)$/u.exec(text);
  if (correction && RUNWAY.test(correction[2])) {
    return { headline: correction[1] + ' runway ' + correction[2] + (correction[3] ?? '') + ' chart note correction.',
      detail: ['Procedure', readable(correction[4])] };
  }
  const revised = /^REF AIP AD [\d.]+, DATE OF CERTIFICATION OF ([A-Z]{4}) IS REVISED TO (\d{1,2}) ([A-Z]+) (\d{4})\.?$/u.exec(text);
  if (revised) {
    const [, code, day, month, year] = revised;
    return { headline: code + ' certification date revised to ' + day + ' ' + month[0] + month.slice(1).toLowerCase() + ' ' + year + '.' };
  }
  return null;
}

const MONTHS = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ');
function utcTime(value) {
  if (!value) return null;
  if (value === 'PERM') return 'Permanent';
  if (value === 'UFN') return 'Until further notice';
  const compact = /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\s*Z)?(?:\s*(EST))?$/u.exec(value);
  if (compact) {
    const [, yy, month, day, hour, minute, estimate] = compact;
    return '20' + yy + '-' + month + '-' + day + ' ' + hour + ':' + minute + ' UTC' + (estimate ? ' (estimated)' : '');
  }
  const named = /^(\d{2})-([A-Z]{3})-(\d{2}) +(\d{2})(\d{2})(?:\s*Z)?(?:\s*(EST))?$/u.exec(value);
  if (!named) return value;
  const [, day, name, yy, hour, minute, estimate] = named;
  const month = MONTHS.indexOf(name) + 1;
  if (!month) return value;
  return '20' + yy + '-' + String(month).padStart(2, '0') + '-' + day + ' ' + hour + ':' + minute + ' UTC'
    + (estimate ? ' (estimated)' : '');
}

const ID = String.raw`(?:[A-Z]{1,2}\d{3,5}/\d{2}|\d{2}/\d{3,5})`;
const NOTICE = new RegExp('^\\(?\\*?(?:!?[A-Z0-9]{3,4}[ \\t]+)?(' + ID + ')(?=$|[\\s:*)])', 'u');
const AMENDMENT = new RegExp('^NOTAM([NRC])(?:\\s+(' + ID + '))?\\b\\s*', 'u');
const AIRPORT = /^\**\s*([A-Z]{4})\s*\/\s*(?:[A-Z0-9]{3}|N\/A|-{2,3})(?:\s|\*|$)/u;
const FIR = /^([A-Z]{4})\s+(?:.+\s+)?(?:FIR(?:\/UIR)?|UIR)$/u;
const DIVIDER = /^(?:[-=+*]{3,}|##)$/u;

function scopeOf(heading) {
  const title = heading.replace(/ *[-–] *DETAILED INFO$|:$/u, '');
  if (/^DEPARTURE(?: AIRPORT)?$/u.test(title)) return 'dep';
  if (/^(?:ARRIVAL|DESTINATION)(?: AIRPORT)?$/u.test(title)) return 'arr';
  if (/^(?:(?:DEPARTURE|DESTINATION|TAKEOFF|ENROUTE(?: FUEL)?|ETOPS) )?ALTERNATES?(?: AIRPORT(?:\(S\)|S)?)?$/u.test(title)) return 'altn';
  if (/^(?:EXTENDED AREA AROUND\b|AREA ENROUTE\b|FIR(?:\/UIR)?(?: NOTAMS?)?$|ENROUTE NOTAMS?$)/u.test(title)) return 'fir';
  return null;
}

function decodeNotice(entry, airports) {
  const { id, scope, location, subject, lines } = entry;
  const header = lines[0].trim();
  const tail = header.slice(header.indexOf(id) + id.length).trim();
  const validity = /^VALID:[ \t]*(.+)$/u.exec(tail)?.[1];
  const amendment = AMENDMENT.exec(tail);
  const compactWindow = /^\d{2}[A-Z]{3}\d{4}Z? *[-–—] *\d{2}[A-Z]{3}\d{4}Z?$/u.test(tail);
  const inlineBody = validity || compactWindow ? '' : tail.slice(amendment?.[0].length ?? 0);
  let body = [inlineBody, ...lines.slice(1)].join('\n').trim();
  if (header.startsWith('(') && body.endsWith(')')) body = body.slice(0, -1).trimEnd();
  const markers = [...body.matchAll(/(?<!\S)([QABCDEFG])\)[ \t]*/gu)];
  const fields = Object.fromEntries(markers.map((mark, index) => [
    mark[1], body.slice(mark.index + mark[0].length, markers[index + 1]?.index).trim(),
  ]));
  const [from, until] = validity?.split(/[ \t]+[-–—][ \t]+/u) ?? [];
  const icao = /^[A-Z]{4}\b/u.exec(fields.A ?? '')?.[0] || location;
  const prefix = body.slice(0, markers[0]?.index).trim();
  const description = fields.E || prefix;
  // A repeated or out-of-order marker can be a list item within E). Don't
  // silently lose a condition by treating the last fragment as the whole text.
  const ambiguous = (prefix && fields.E) || !/^Q?A?B?C?D?E?F?G?$/u.test(markers.map(mark => mark[1]).join(''));
  const summary = readable(ambiguous ? body : description || body);
  const action = amendment?.[1] === 'C' ? 'Cancels' : amendment?.[1] === 'R' ? 'Replaces' : null;
  const schedule = !fields.D && !ambiguous && /^DLY +(\d{4}-\d{4})[ \t]*\n\s*/u.exec(description);
  const content = ambiguous ? '' : schedule ? description.slice(schedule[0].length) : description;
  const headline = noticeHeadline(content, amendment);
  const digest = !headline && content ? bulletinDigest(content) : null;
  return {
    id, icao, scope: scope || (icao && airports.get(icao)) || 'other', subject, summary,
    headline: headline ?? digest?.headline ?? null,
    raw: lines.join('\n').trimEnd(),
    details: [
      ['Effective', utcTime(fields.B || (until && from))],
      ['Until', utcTime(fields.C || until)],
      ['Published validity', compactWindow ? tail : from && !until ? from : null],
      ['Schedule', schedule && (headline || digest) ? 'Daily ' + schedule[1] : readable(fields.D)],
      ['Lower limit', readable(fields.F)],
      ['Upper limit', readable(fields.G)],
      [action, action ? amendment[2] ?? 'See original text' : null],
      ...(digest?.detail ? [digest.detail] : []),
    ].filter(([, value]) => value),
  };
}

/** The report's own sections and identifiers determine location and validity. */
export function decodeNotamBriefing(plan) {
  if (!plan.notamBriefing) return [];
  const { origin, destination, alternate } = plan.flight;
  const airports = new Map([[alternate, 'altn'], ...(plan.alternates ?? []).map(item => [item.icao, 'altn']),
    [origin, 'dep'], [destination, 'arr']]);
  const lines = plan.notamBriefing.split('\n');
  const notices = [];
  let scope = null, location = null, subject = null, entry = null;
  const finish = () => {
    if (!entry) return;
    notices.push(decodeNotice(entry, airports));
    entry = null;
  };
  for (const [index, line] of lines.entries()) {
    const text = line.trim();
    if (OFP_END.test(text)) break;
    const role = scopeOf(text);
    const airport = AIRPORT.exec(text);
    const fir = /^-{3,}$/u.test(lines[index + 1]?.trim() ?? '') ? FIR.exec(text) : null;
    const category = /^\+{3,} +(.+?) +\+{3,}$/u.exec(text);
    const header = NOTICE.exec(text);
    if (role || airport || fir || category || header) finish();
    if (role) {
      scope = role; location = null; subject = null;
    } else if (airport || fir) {
      location = (airport || fir)[1];
      if (fir) scope = 'fir';
      subject = null;
    } else if (category) {
      subject = category[1].toLowerCase().replace(/^[a-z]/u, first => first.toUpperCase());
    } else if (header) {
      entry = { id: header[1], scope, location, subject, lines: [line] };
    } else if (entry && !DIVIDER.test(text)) {
      entry.lines.push(line);
    }
  }
  finish();
  return notices;
}
