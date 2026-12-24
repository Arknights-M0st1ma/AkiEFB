import { TILE, mapRotation } from './map-projection.js';

const svgNs = 'http://www.w3.org/2000/svg';
const detailZoom = 6;
const tileCount = 8;
const tileSize = TILE / tileCount;

function svgNode(tag, attributes) {
  const node = document.createElementNS(svgNs, tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  return node;
}

export function createChartBasemap(base) {
  const tiles = new Map();
  const geography = svgNode('g', {});
  base.replaceChildren(geography);
  let frame, displayed;

  function overview(left, width) {
    const first = Math.floor(left / TILE), last = Math.floor((left + width) / TILE);
    const key = `overview:${first}:${last}`;
    if (displayed === key) return;
    displayed = key;
    base.dataset.detail = 'overview';
    // Reference only the geometry. External SVG styles on #world can fall
    // back to its own palette instead of inheriting the chart's night colors.
    geography.replaceChildren(...['land', 'lakes'].flatMap(layer =>
      Array.from({ length: last - first + 1 }, (_, i) => svgNode('use', {
        href: `/otp-basemap.svg#${layer}`, class: `chart-base-${layer}`, x: (first + i) * TILE,
      }))));
  }

  async function loadTile(key, entry) {
    try {
      const response = await fetch(`/chart-basemap/ne-10m/${key}.json`);
      if (!response.ok) throw new Error('Detailed tile unavailable');
      const data = await response.json();
      if (typeof data.land !== 'string' || typeof data.lakes !== 'string') throw new Error('Invalid detailed tile');
      entry.data = data;
      render();
    } catch {
      entry.retryAt = Date.now() + 15_000;
    } finally {
      entry.loading = false;
    }
  }

  function detailed(left, top, width, height) {
    const firstCol = Math.floor(left / tileSize), lastCol = Math.ceil((left + width) / tileSize) - 1;
    const firstRow = Math.max(0, Math.floor(top / tileSize));
    const lastRow = Math.min(tileCount - 1, Math.ceil((top + height) / tileSize) - 1);
    const key = `detail:${firstCol}:${lastCol}:${firstRow}:${lastRow}`;
    if (displayed === key) return true;
    const visible = [];
    for (let row = firstRow; row <= lastRow; row++) {
      for (let col = firstCol; col <= lastCol; col++) {
        const wrapped = ((col % tileCount) + tileCount) % tileCount;
        const id = `${wrapped}-${row}`;
        if (!tiles.has(id)) tiles.set(id, {});
        const entry = tiles.get(id);
        if (!entry.data && !entry.loading && !(entry.retryAt > Date.now())) {
          entry.loading = true;
          loadTile(id, entry);
        }
        visible.push({ data: entry.data, offset: (col - wrapped) * tileSize });
      }
    }
    if (visible.some(tile => !tile.data)) return false;
    // Paint every land tile before the lakes, including at tile overlaps.
    const paths = ['land', 'lakes'].flatMap(layer => visible.flatMap(({ data, offset }) => data[layer] ? [
      svgNode('path', { d: data[layer], class: `chart-base-${layer}`, 'fill-rule': 'evenodd', transform: `translate(${offset},0)` }),
    ] : []));
    displayed = key;
    base.dataset.detail = 'detail';
    geography.replaceChildren(...paths);
    return true;
  }

  function render() {
    const { left, top, width, height, zoom } = frame;
    if (zoom < detailZoom || !detailed(left, top, width, height)) overview(left, width);
  }
  return (left, top, width, height, zoom, bearing = 0) => {
    // Keep the SVG scale fixed. Only tile selection needs the larger footprint.
    const cx = left + width / 2, cy = top + height / 2;
    const extent = mapRotation(bearing).extent(width, height);
    frame = { left: cx - extent.width / 2, top: cy - extent.height / 2, ...extent, zoom };
    base.setAttribute('viewBox', `${left} ${top} ${width} ${height}`);
    geography.setAttribute('transform', `rotate(${-bearing} ${cx} ${cy})`);
    render();
  };
}
