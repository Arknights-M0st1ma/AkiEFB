// Normal checklist packs for desktop simulation. See docs/checklists.md for sources and scope.
// Keep the saved keys independent of display text, translations and row order.
export function item(id, challenge, response, note, options = {}) {
  return { id, challenge, response, note, ...options };
}

export function phase(id, title, trigger, items, options = {}) {
  return { id, title, trigger, items, ...options };
}

export function checklist({ id, family, source, variants, phases, oooiPrerequisites }) {
  // Closely related airframes share some checks, but never share saved completion IDs.
  const prefix = id.toLowerCase();
  return Object.freeze({
    id, family, familyGroup: id, label: family, source,
    variants: Object.freeze(variants),
    oooiPrerequisites: Object.freeze(oooiPrerequisites),
    phases: Object.freeze(phases.map(section => ({
      ...section,
      items: section.items.map(row => ({ ...row, id: prefix + '-' + section.id + '-' + row.id })),
    }))),
  });
}
