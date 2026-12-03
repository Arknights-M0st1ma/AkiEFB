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
  const description = fields.E || body.slice(0, markers[0]?.index).trim();
  const summary = readable(description || body);
  const action = amendment?.[1] === 'C' ? 'Cancels' : amendment?.[1] === 'R' ? 'Replaces' : null;
  return {
    id, icao, scope: scope || (icao && airports.get(icao)) || 'other', subject, summary,
    raw: lines.join('\n').trimEnd(),
    details: [
      ['Effective', utcTime(fields.B || (until && from))],
      ['Until', utcTime(fields.C || until)],
      ['Published validity', compactWindow ? tail : from && !until ? from : null],
      ['Schedule', readable(fields.D)],
      ['Lower limit', readable(fields.F)],
      ['Upper limit', readable(fields.G)],
      [action, action ? amendment[2] ?? 'See original text' : null],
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
