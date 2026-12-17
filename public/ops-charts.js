const finite = Number.isFinite;
export function landingGrade(rateFpm) {
  if (!finite(rateFpm)) return '';
  const magnitude = Math.abs(rateFpm);
  if (magnitude < 100) return 'smooth';
  if (magnitude < 200) return 'gold';
  if (magnitude < 300) return 'good';
  if (magnitude < 400) return 'warn';
  return 'hard';
}

const ticksX = [-15, -10, -5, 0, 5];
const axisNumber = value => String(value).replace('-', '−');

function channels(landing) {
  const series = (Array.isArray(landing?.series) ? landing.series : []).filter(point => finite(point.t) && point.t >= -15 && point.t <= 5);
  const values = (key, scale) => series.filter(point => finite(point[key]) &&
    (key !== 'input' || Math.abs(point.input) <= 1.01)).map(point => ({ t: point.t, value: point[key] * scale }));
  const pitch = values('pitch', 1);
  const input = values('input', 100);
  const rows = [
    ['Vertical speed (fpm)', values('vvi', 60 / .3048)],
    ['Height AGL (ft)', values('agl', 1 / .3048)],
    ['Pitch (°)', pitch],
    ['Load factor (g)', values('g', 1)],
  ];
  if (input.length > 1 && pitch.length < 2) rows[2] = ['Pitch input (%)', input];
  return rows.filter(([, data]) => data.length > 1).map(([label, data]) => [
    label, scaleTicks(data), data,
    data === pitch && input.length > 1 ? { label: 'Pitch input (%)', ticks: scaleTicks(input), values: input } : null,
  ]);
}

export const hasOpsTraces = landing => Boolean(landing && channels(landing).length);

/**
 * ICAO Annex 14 Table 5-1 aiming point & touchdown zone marking distances (meters past landing threshold)
 * based on Landing Distance Available (LDA).
 */
export function icaoRunwayMarkings(lengthM) {
  const lda = finite(lengthM) && lengthM > 0 ? lengthM : 3000;
  if (lda >= 2400) {
    return { aimingM: 400, aimingLenM: 55, tdz: [150, 300, 600, 750, 900].filter(d => d < lda) };
  }
  if (lda >= 1200) {
    return { aimingM: 300, aimingLenM: 45, tdz: [150, 450, 600, 750, 900].filter(d => d < lda) };
  }
  if (lda >= 800) {
    return { aimingM: 250, aimingLenM: 30, tdz: [150, 450].filter(d => d < lda) };
  }
  return { aimingM: 150, aimingLenM: 30, tdz: [] };
}

function scaleTicks(points) {
  const values = points.map(point => point.value);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const target = Math.max((high - low) / 4, .01);
  const power = 10 ** Math.floor(Math.log10(target));
  const step = [1, 2, 5, 10].find(candidate => candidate * power >= target) * power;
  const start = Math.floor(low / step) - (low === high ? 1 : 0);
  const end = Math.ceil(high / step) + (low === high ? 1 : 0);
  return Array.from({ length: end - start + 1 }, (_, i) => Number(((start + i) * step).toFixed(5)));
}

function strokeSeries(ctx, series, x, y) {
  ctx.beginPath();
  series.forEach((point, i) => {
    if (!i || point.t - series[i - 1].t > 1.5) ctx.moveTo(x(point.t), y(point.value));
    else ctx.lineTo(x(point.t), y(point.value));
  });
  ctx.stroke();
}

function nearbyValue(series, time) {
  const closest = series.reduce((best, point) =>
    Math.abs(point.t - time) < Math.abs(best.t - time) ? point : best);
  return Math.abs(closest.t - time) <= .35 ? Number(closest.value.toFixed(2)) : null;
}

export function drawOpsTraces(canvas, landing) {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!landing || !width || !height) return;
  const rows = channels(landing);
  if (!rows.length) return;
  const contacts = landing.contacts.filter(contact => contact.offsetSec <= 5).slice(0, 2)
    .map(({ offsetSec: time }, index) => ({ time, align: index ? "left" : "right", offset: index ? 8 : -8,
      ink: index ? "--plot-event" : "--plot-line" }));
  const density = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * density);
  canvas.height = Math.round(height * density);
  const ctx = canvas.getContext('2d');
  ctx.scale(density,density);
  const style = getComputedStyle(canvas);
  const color = name => style.getPropertyValue(name).trim();
  const left = 47;
  const right = width - 30;
  const rowHeight = (height - 37) / rows.length;
  const x = t => left + (t + 15) / 20 * (right - left);
  const line = (x1,y1,x2,y2) => { ctx.beginPath(); ctx.moveTo(x1,y1); ctx.lineTo(x2,y2); ctx.stroke(); };
  for (const [index,[label,ticks,values,input]] of rows.entries()) {
    const top = 21 + index * rowHeight;
    const bottom = top + rowHeight - 33;
    const low = ticks[0];
    const high = ticks.at(-1);
    const y = value => bottom - (value - low) / (high - low) * (bottom - top);
    const abovePoint = pointY => pointY < top + 18 ? pointY + 16 : pointY - 8;
    ctx.fillStyle = color('--brand-text');
    ctx.font = '600 13px Segoe UI';
    ctx.textAlign = 'left';
    ctx.fillText(label,left,top - 9);
    ctx.strokeStyle = color('--plot-grid');
    for (const tick of ticks) line(left,y(tick),right,y(tick));
    for (const tick of ticksX) line(x(tick),top,x(tick),bottom);
    ctx.strokeStyle = color('--plot-axis');
    line(left,top,left,bottom);
    line(left,bottom,right,bottom);
    ctx.font = '11px Arial, sans-serif';
    ctx.fillStyle = color('--plot-axis');
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const tick of ticks) {
      line(left - 4,y(tick),left,y(tick));
      ctx.fillText(axisNumber(tick),left - 8,y(tick));
    }
    ctx.textBaseline = 'alphabetic';
    ctx.setLineDash([5,4]);
    if (contacts[0]) line(x(contacts[0].time),top,x(contacts[0].time),bottom);
    ctx.strokeStyle = color('--plot-event');
    ctx.setLineDash([1,4]);
    if (contacts[1]) line(x(contacts[1].time),top,x(contacts[1].time),bottom);
    ctx.setLineDash([]);
    if (input) {
      const lowInput = input.ticks[0];
      const inputRange = input.ticks.at(-1) - lowInput;
      const inputY = value => bottom - (value - lowInput) / inputRange * (bottom - top);
      ctx.strokeStyle = color('--plot-input');
      ctx.fillStyle = color('--plot-input');
      ctx.font = '600 13px Segoe UI';
      ctx.textAlign = 'right';
      ctx.fillText(input.label,right,top - 9);
      ctx.font = '11px Arial, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      line(right,top,right,bottom);
      for (const tick of input.ticks) {
        line(right,inputY(tick),right + 4,inputY(tick));
        ctx.fillText(axisNumber(tick),right + 8,inputY(tick));
      }
      ctx.textBaseline = 'alphabetic';
      ctx.lineWidth = 1.8;
      ctx.setLineDash([7,3]);
      strokeSeries(ctx, input.values, x, inputY);
      ctx.setLineDash([]);
      ctx.font = '600 12px Arial, sans-serif';
      for (const {time,align,offset} of contacts) {
        const value = nearbyValue(input.values, time);
        if (value == null) continue;
        const pointY = inputY(value);
        const labelX = x(time) + offset;
        const pitch = nearbyValue(values, time);
        const above = abovePoint(pointY);
        const labelY = pitch != null && Math.abs(above - abovePoint(y(pitch))) < 14
          ? pointY + (above > pointY ? -5 : 16) : above;
        ctx.fillRect(x(time) - 2,pointY - 2,4,4);
        ctx.textAlign = align;
        ctx.lineWidth = 3;
        ctx.strokeStyle = color('--brand-surface');
        ctx.strokeText(axisNumber(value) + '%',labelX,labelY);
        ctx.fillText(axisNumber(value) + '%',labelX,labelY);
      }
    }
    ctx.strokeStyle = color('--plot-line');
    ctx.lineWidth = 2.2;
    strokeSeries(ctx, values, x, y);
    ctx.font = '600 12px Arial, sans-serif';
    for (const {time,align,offset,ink} of contacts) {
      const value = nearbyValue(values, time);
      if (value == null) continue;
      const labelX = x(time) + offset;
      const pointY = y(value);
      const labelY = abovePoint(pointY);
      ctx.strokeStyle = color(ink);
      ctx.fillStyle = color('--brand-surface');
      ctx.lineWidth = 1.2;
      ctx.save();
      ctx.translate(x(time),pointY);
      if (time === 0) {
        ctx.beginPath();
        ctx.arc(0,0,3,0,Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.rotate(Math.PI / 4);
        ctx.fillRect(-2.4,-2.4,4.8,4.8);
        ctx.strokeRect(-2.4,-2.4,4.8,4.8);
      }
      ctx.restore();
      ctx.textAlign = align;
      ctx.lineWidth = 3;
      ctx.strokeStyle = color('--brand-surface');
      const reading = axisNumber(value) + (input ? '°' : '');
      ctx.strokeText(reading,labelX,labelY);
      ctx.fillStyle = color(ink);
      ctx.fillText(reading,labelX,labelY);
    }
    ctx.lineWidth = 1;
  }
  ctx.textAlign = 'center';
  ctx.font = '11px Arial, sans-serif';
  ctx.fillStyle = color('--plot-axis');
  for (const tick of ticksX) ctx.fillText(axisNumber(tick),x(tick),height - 23);
  ctx.fillText('Time from first contact (s)',(left + right) / 2,height - 3);
}
