// Mark measured/derived simulator values without changing planned-value styling.
export function markXp(target,available) {
  const node=typeof target==='string'?document.getElementById(target):target;
  if(node)node.dataset.xp=String(Boolean(available));
}
export function simulatorLabel(snapshot, short=false) {
  return snapshot?.simulator==='msfs2024' ? (short?'MSFS':'MSFS 2024') : (short?'XP':'X-Plane');
}
