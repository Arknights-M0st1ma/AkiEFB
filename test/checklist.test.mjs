import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  AIRCRAFT_CHECKLISTS,
  CHECKLIST_REMINDERS_STORAGE_KEY,
  ChecklistSessionState,
  DEFAULT_CHECKLIST_REMINDERS_ENABLED,
  OOOI_PREREQUISITE_PHASES,
  evaluateGatedOooiChecklistWarning,
  evaluateOooiChecklistWarning,
  getChecklistPack,
  isChecklistApplicableForFlight,
  listChecklistPacks,
  resolveChecklistFamily,
  shouldShowChecklistReminderNotice,
} from '../public/checklist-data.js';

const CJK_RE = /[\u4e00-\u9fff]/u;
const CREW_ROLE_RE = /\b(?:PF|PM|CM1|CM2|pilot flying|pilot monitoring)\b|\(Both\)/iu;

test('resolveChecklistFamily matches Airbus A330, A350, Boeing B777, and Embraer E-Jets variants and rejects unrelated types', () => {
  const a330Matching = [
    'A330', 'A332', 'A333', 'A338', 'A339', 'A33F',
    'A330-200', 'A330-300', 'A330-800', 'A330-900', 'A330-200F', 'A330-900neo',
    'Airbus A330-343', 'a333', ' 333 ', '330',
  ];
  for (const code of a330Matching) {
    const pack = resolveChecklistFamily(code);
    assert.ok(pack, `Expected ${code} to match A330 checklist pack`);
    assert.equal(pack.id, 'A330');
  }

  const a350Matching = [
    'A350', 'A359', 'A35K', 'A35F',
    'A350-900', 'A350-1000', 'A350-941', 'A350-1041', 'A350F',
    'Airbus A350-900', 'a359', ' 35K ', '350',
  ];
  for (const code of a350Matching) {
    const pack = resolveChecklistFamily(code);
    assert.ok(pack, `Expected ${code} to match A350 checklist pack`);
    assert.equal(pack.id, 'A350');
  }

  const b777Matching = [
    'B777', 'B772', 'B773', 'B77L', 'B77W', 'B77F', 'B778', 'B779', 'B77X',
    'B777-200', 'B777-200ER', 'B777-200LR', 'B777-300', 'B777-300ER', 'B777F',
    'Boeing 777-300ER', 'b77w', ' 77W ', '777',
  ];
  for (const code of b777Matching) {
    const pack = resolveChecklistFamily(code);
    assert.ok(pack, `Expected ${code} to match B777 checklist pack`);
    assert.equal(pack.id, 'B777');
  }

  const ejetsMatching = [
    'E170', 'E175', 'E75L', 'E75S', 'E190', 'E195', 'E290', 'E295',
    'ERJ170', 'ERJ175', 'ERJ190', 'ERJ195', 'ERJ-175', 'EMB-190',
    'Embraer 195', 'E190-100LR', 'E195-E2', 'e75l', ' E190 ',
  ];
  for (const code of ejetsMatching) {
    const pack = resolveChecklistFamily(code);
    assert.ok(pack, `Expected ${code} to match EJETS checklist pack`);
    assert.equal(pack.id, 'EJETS');
  }

  for (const other of ['A320', 'A321', 'B350', 'C350', 'B737', 'B738', 'B744', 'B763', 'B787', 'B789', 'E135', 'E145', 'ERJ145', 'E55P', 'C172', '', null, undefined]) {
    assert.equal(resolveChecklistFamily(other), null, `Expected ${String(other)} not to match any checklist`);
  }
});

test('A330 Appendix J checklist has all 10 chronological phases, 69 English items, dividers, and ECAM memo sub-checks', () => {
  const pack = getChecklistPack('A330');
  assert.equal(pack.id, 'A330');
  assert.ok(listChecklistPacks().length >= 1);
  assert.equal(AIRCRAFT_CHECKLISTS[0].id, 'A330');

  assert.deepEqual(
    pack.phases.map(p => p.id),
    [
      'before-start',
      'after-start',
      'before-takeoff',
      'departure-change',
      'after-takeoff-climb',
      'approach',
      'landing',
      'after-landing',
      'parking',
      'securing',
    ],
  );

  const ids = new Set();
  for (const phase of pack.phases) {
    assert.ok(phase.title && !CJK_RE.test(phase.title), `Phase title must be English: ${phase.title}`);
    if (phase.trigger) assert.equal(CJK_RE.test(phase.trigger), false);
    if (phase.reminder) assert.equal(CJK_RE.test(phase.reminder), false);
    assert.ok(phase.items.length > 0);
    for (const item of phase.items) {
      assert.ok(item.id && !ids.has(item.id), `Duplicate or missing item id: ${item.id}`);
      ids.add(item.id);
      assert.ok(item.challenge && !CJK_RE.test(item.challenge), `Item challenge must be English: ${item.id}`);
      assert.ok(item.response && !CJK_RE.test(item.response), `Item response must be English: ${item.id}`);
      assert.ok(item.note && !CJK_RE.test(item.note), `Item note must be English: ${item.id}`);
      assert.equal(CREW_ROLE_RE.test(item.response), false, `Response must not include crew roles: ${item.id} (${item.response})`);
      assert.equal(CREW_ROLE_RE.test(item.note), false, `Note must use imperative phrasing without PF/PM/CM attribution: ${item.id} (${item.note})`);
      assert.equal(item.autoDetect, undefined, `Checklist items must be strictly manual (no autoDetect): ${item.id}`);
      assert.equal(item.autoCheck, undefined, `Checklist items must be strictly manual (no autoCheck): ${item.id}`);
    }
  }
  assert.equal(ids.size, 69, 'Appendix J defines 69 normal checklist items across 10 phases');
  assert.equal(typeof ChecklistSessionState.prototype.applyTelemetry, 'undefined', 'ChecklistSessionState must not auto-complete items from telemetry');

  // Verify Below-the-Line dividers match Appendix J structure.
  const bs = pack.phases.find(p => p.id === 'before-start');
  assert.equal(bs.items.find(i => i.section === 'below-line')?.id, 'bs-ped');
  const bto = pack.phases.find(p => p.id === 'before-takeoff');
  assert.equal(bto.items.find(i => i.section === 'below-line')?.id, 'bto-rwy-sid');
  assert.equal(bto.items.find(i => i.id === 'bto-ecam-memo')?.subItems?.length, 6);
  const atc = pack.phases.find(p => p.id === 'after-takeoff-climb');
  assert.equal(atc.items.find(i => i.section === 'below-line')?.id, 'atc-baro-ref');
  const ldg = pack.phases.find(p => p.id === 'landing');
  assert.equal(ldg.items.find(i => i.id === 'ldg-ecam-memo')?.subItems?.length, 5);
});

test('ChecklistSessionState advances active highlight automatically, detects Checklist Complete, and supports toggle/reset/persistence', () => {
  const session = new ChecklistSessionState(getChecklistPack('A330'));
  assert.equal(session.activePhaseId, 'before-start');
  assert.equal(session.setActivePhase('after-start'), true);

  const afterStart = session.getPhase('after-start');
  assert.equal(afterStart.items.length, 4);
  assert.equal(session.phaseProgress('after-start').status, 'pending');
  assert.equal(session.nextActiveItemId('after-start'), afterStart.items[0].id);

  // Check item 0 -> auto-advances active highlight to item 1
  const r0 = session.toggleItem(afterStart.items[0].id);
  assert.equal(r0.completed, true);
  assert.equal(r0.nextItemId, afterStart.items[1].id);
  assert.equal(r0.phaseComplete, false);
  assert.equal(session.phaseProgress('after-start').status, 'in-progress');

  // Check item 2 out of order -> next active remains item 1 (first uncompleted)
  const r2 = session.toggleItem(afterStart.items[2].id);
  assert.equal(r2.completed, true);
  assert.equal(r2.nextItemId, afterStart.items[1].id);

  // Check item 1 -> next active jumps past already-completed item 2 to item 3
  const r1 = session.toggleItem(afterStart.items[1].id);
  assert.equal(r1.nextItemId, afterStart.items[3].id);

  // Check final item 3 -> Checklist Complete!
  const r3 = session.toggleItem(afterStart.items[3].id);
  assert.equal(r3.completed, true);
  assert.equal(r3.nextItemId, null);
  assert.equal(r3.phaseComplete, true);
  assert.equal(session.phaseProgress('after-start').status, 'completed');
  assert.equal(session.nextPhaseId('after-start'), 'before-takeoff');

  // Serialize & restore into a fresh session
  const snapshot = session.serialize();
  const restored = new ChecklistSessionState(getChecklistPack('A330'));
  assert.equal(restored.restore(snapshot), true);
  assert.equal(restored.activePhaseId, 'after-start');
  assert.equal(restored.phaseProgress('after-start').complete, true);

  // Toggling a completed item re-opens the phase and highlights that item
  const uncheck = restored.toggleItem(afterStart.items[1].id);
  assert.equal(uncheck.completed, false);
  assert.equal(uncheck.phaseComplete, false);
  assert.equal(uncheck.nextItemId, afterStart.items[1].id);

  // Resetting a single phase does not clear other phases
  restored.toggleItem('bs-cockpit-prep');
  restored.resetPhase('after-start');
  assert.equal(restored.phaseProgress('after-start').done, 0);
  assert.equal(restored.isCompleted('bs-cockpit-prep'), true);

  // Resetting all clears everything
  restored.resetAll();
  assert.equal(restored.overallProgress().itemsDone, 0);
});

test('evaluateOooiChecklistWarning maps OUT/OFF/ON/IN prerequisites and formats "<Phase> Checklist not complete"', () => {
  assert.deepEqual(Object.keys(OOOI_PREREQUISITE_PHASES), ['out', 'off', 'on', 'in']);
  const session = new ChecklistSessionState(getChecklistPack('A330'));

  const completePhase = phaseId => {
    const phase = session.getPhase(phaseId);
    for (const item of phase.items) {
      if (!session.isCompleted(item.id)) session.toggleItem(item.id);
    }
  };

  // OUT -> Before Start
  const outWarn = evaluateOooiChecklistWarning('out', session);
  assert.equal(outWarn.incomplete, true);
  assert.deepEqual(outWarn.messages, ['Before Start Checklist not complete']);
  completePhase('before-start');
  assert.equal(evaluateOooiChecklistWarning('out', session).incomplete, false);

  // OFF -> Before Takeoff
  const offWarn = evaluateOooiChecklistWarning('off', session);
  assert.equal(offWarn.incomplete, true);
  assert.deepEqual(offWarn.messages, ['Before Takeoff Checklist not complete']);
  completePhase('before-takeoff');
  assert.equal(evaluateOooiChecklistWarning('off', session).incomplete, false);

  // ON -> Approach & Landing
  const onWarnBoth = evaluateOooiChecklistWarning('on', session);
  assert.equal(onWarnBoth.incomplete, true);
  assert.deepEqual(onWarnBoth.messages, ['Approach Checklist not complete', 'Landing Checklist not complete']);
  completePhase('approach');
  assert.deepEqual(evaluateOooiChecklistWarning('on', session).messages, ['Landing Checklist not complete']);
  completePhase('landing');
  assert.equal(evaluateOooiChecklistWarning('on', session).incomplete, false);

  // IN -> After Landing
  const inWarn = evaluateOooiChecklistWarning('in', session);
  assert.equal(inWarn.incomplete, true);
  assert.deepEqual(inWarn.messages, ['After Landing Checklist not complete']);
  completePhase('after-landing');
  assert.equal(evaluateOooiChecklistWarning('in', session).incomplete, false);
});

test('A350 FCOM normal checklists (Classic & 2021 Enhanced) have English strictly-manual items, dividers, ECAM memos, and OOOI rules', () => {
  const classic = getChecklistPack('A350');
  assert.equal(classic.id, 'A350');
  assert.deepEqual(
    classic.phases.map(p => p.id),
    [
      'before-start',
      'after-start',
      'before-takeoff',
      'after-takeoff-climb',
      'approach',
      'landing',
      'after-landing',
      'parking',
      'securing',
    ],
  );

  const enh = getChecklistPack('A350-ENH');
  assert.equal(enh.id, 'A350-ENH');
  assert.deepEqual(
    enh.phases.map(p => p.id),
    [
      'cockpit-prep',
      'before-start',
      'after-start',
      'taxi',
      'line-up',
      'departure-change',
      'approach',
      'landing',
      'parking',
      'securing',
    ],
  );

  for (const [pack, expectedCount] of [[classic, 55], [enh, 34]]) {
    const ids = new Set();
    for (const phase of pack.phases) {
      assert.ok(phase.title && !CJK_RE.test(phase.title), `Phase title must be English: ${phase.title}`);
      for (const item of phase.items) {
        assert.ok(item.id && !ids.has(item.id), `Duplicate/missing id: ${item.id}`);
        ids.add(item.id);
        assert.ok(item.challenge && !CJK_RE.test(item.challenge), `English challenge: ${item.id}`);
        assert.ok(item.response && !CJK_RE.test(item.response), `English response: ${item.id}`);
        assert.ok(item.note && !CJK_RE.test(item.note), `English note: ${item.id}`);
        assert.equal(CREW_ROLE_RE.test(item.response), false, `No crew role in response: ${item.id}`);
        assert.equal(CREW_ROLE_RE.test(item.note), false, `No crew role in note: ${item.id}`);
        assert.equal(item.autoDetect, undefined, `Strictly manual: ${item.id}`);
        assert.equal(item.autoCheck, undefined, `Strictly manual: ${item.id}`);
      }
    }
    assert.equal(ids.size, expectedCount, `${pack.id} item count`);
  }

  // Verify A350 Classic Below-the-Line dividers & ECAM memos from CES A350 FCOM pages 6380-6386.
  assert.equal(classic.phases.find(p => p.id === 'before-start').items.find(i => i.section === 'below-line')?.id, 'a350-bs-doors');
  assert.equal(classic.phases.find(p => p.id === 'before-takeoff').items.find(i => i.section === 'below-line')?.id, 'a350-bto-rwy');
  assert.equal(classic.phases.find(p => p.id === 'after-takeoff-climb').items.find(i => i.section === 'below-line')?.id, 'a350-atc-baro-ref');
  assert.equal(classic.phases.find(p => p.id === 'before-takeoff').items.find(i => i.id === 'a350-bto-ecam-memo')?.subItems?.length, 6);
  assert.equal(classic.phases.find(p => p.id === 'landing').items.find(i => i.id === 'a350-ldg-ecam-memo')?.subItems?.length, 5);

  // Verify OOOI prerequisite warnings work cleanly for both A350 packs.
  const classicSession = new ChecklistSessionState(classic);
  assert.deepEqual(evaluateOooiChecklistWarning('out', classicSession).messages, ['Before Start Checklist not complete']);
  assert.deepEqual(evaluateOooiChecklistWarning('off', classicSession).messages, ['Before Takeoff Checklist not complete']);
  assert.deepEqual(evaluateOooiChecklistWarning('on', classicSession).messages, ['Approach Checklist not complete', 'Landing Checklist not complete']);
  assert.deepEqual(evaluateOooiChecklistWarning('in', classicSession).messages, ['After Landing Checklist not complete']);

  const enhSession = new ChecklistSessionState(enh);
  assert.deepEqual(evaluateOooiChecklistWarning('out', enhSession).messages, ['Cockpit Preparation Checklist not complete', 'Before Start Checklist not complete']);
  assert.deepEqual(evaluateOooiChecklistWarning('off', enhSession).messages, ['Taxi Checklist not complete', 'Line-Up Checklist not complete']);
  assert.deepEqual(evaluateOooiChecklistWarning('on', enhSession).messages, ['Approach Checklist not complete', 'Landing Checklist not complete']);
  assert.equal(evaluateOooiChecklistWarning('in', enhSession).incomplete, false);
});

test('Boeing B777 FCOM Chapter NC checklist has all 10 phases, 45 English strictly-manual items, and OOOI rules', () => {
  const b777 = getChecklistPack('B777');
  assert.equal(b777.id, 'B777');
  assert.deepEqual(
    b777.phases.map(p => p.id),
    [
      'preflight',
      'before-start',
      'before-taxi',
      'before-takeoff',
      'after-takeoff',
      'descent',
      'approach',
      'landing',
      'shutdown',
      'secure',
    ],
  );
  assert.deepEqual(
    b777.phases.map(p => p.items.length),
    [5, 9, 7, 2, 2, 5, 1, 4, 6, 4],
  );

  const ids = new Set();
  for (const phase of b777.phases) {
    assert.ok(phase.title && !CJK_RE.test(phase.title), `English phase title: ${phase.title}`);
    for (const item of phase.items) {
      assert.ok(item.id && !ids.has(item.id), `Unique item id: ${item.id}`);
      ids.add(item.id);
      assert.ok(item.challenge && !CJK_RE.test(item.challenge), `English challenge: ${item.id}`);
      assert.ok(item.response && !CJK_RE.test(item.response), `English response: ${item.id}`);
      assert.ok(item.note && !CJK_RE.test(item.note), `English note: ${item.id}`);
      assert.equal(CREW_ROLE_RE.test(item.response), false, `No crew role in response: ${item.id}`);
      assert.equal(CREW_ROLE_RE.test(item.note), false, `No crew role in note: ${item.id}`);
      assert.equal(item.autoDetect, undefined, `Strictly manual: ${item.id}`);
      assert.equal(item.autoCheck, undefined, `Strictly manual: ${item.id}`);
    }
  }
  assert.equal(ids.size, 45, 'B777 Chapter NC defines 45 normal checklist items across 10 phases');

  // Verify OOOI prerequisite checks for B777
  const session = new ChecklistSessionState(b777);
  assert.deepEqual(evaluateOooiChecklistWarning('out', session).messages, ['Preflight Checklist not complete', 'Before Start Checklist not complete']);
  assert.deepEqual(evaluateOooiChecklistWarning('off', session).messages, ['Before Taxi Checklist not complete', 'Before Takeoff Checklist not complete']);
  assert.deepEqual(evaluateOooiChecklistWarning('on', session).messages, ['Approach Checklist not complete', 'Landing Checklist not complete']);
  assert.deepEqual(evaluateOooiChecklistWarning('in', session).messages, ['Shutdown Checklist not complete']);

  // Completing Shutdown clears IN warning
  for (const item of b777.phases.find(p => p.id === 'shutdown').items) session.toggleItem(item.id);
  assert.equal(evaluateOooiChecklistWarning('in', session).incomplete, false);
});

test('Embraer E-Jets checklist has all 9 phases, 61 English strictly-manual items, and OOOI rules', () => {
  const ejets = getChecklistPack('EJETS');
  assert.equal(ejets.id, 'EJETS');
  assert.ok(listChecklistPacks().some(p => p.id === 'EJETS'), 'EJETS must be registered in listChecklistPacks()');
  assert.deepEqual(
    ejets.phases.map(p => p.id),
    [
      'safety-power-on',
      'before-start',
      'after-start-before-taxi',
      'before-takeoff',
      'after-takeoff-climb',
      'descent-approach',
      'before-landing',
      'after-landing',
      'parking-securing',
    ],
  );
  assert.deepEqual(
    ejets.phases.map(p => p.items.length),
    [9, 9, 7, 6, 5, 5, 6, 6, 8],
  );

  const ids = new Set();
  for (const phase of ejets.phases) {
    assert.ok(phase.title && !CJK_RE.test(phase.title), `English phase title: ${phase.title}`);
    for (const item of phase.items) {
      assert.ok(item.id && !ids.has(item.id), `Unique item id: ${item.id}`);
      ids.add(item.id);
      assert.ok(item.challenge && !CJK_RE.test(item.challenge), `English challenge: ${item.id}`);
      assert.ok(item.response && !CJK_RE.test(item.response), `English response: ${item.id}`);
      assert.ok(item.note && !CJK_RE.test(item.note), `English note: ${item.id}`);
      assert.equal(CREW_ROLE_RE.test(item.response), false, `No crew role in response: ${item.id}`);
      assert.equal(CREW_ROLE_RE.test(item.note), false, `No crew role in note: ${item.id}`);
      assert.equal(item.autoDetect, undefined, `Strictly manual: ${item.id}`);
      assert.equal(item.autoCheck, undefined, `Strictly manual: ${item.id}`);
    }
  }
  assert.equal(ids.size, 61, 'E-Jets normal checklist defines 61 items across 9 phases');

  // Verify OOOI prerequisite checks for Embraer E-Jets
  const session = new ChecklistSessionState(ejets);
  const completePhase = phaseId => {
    for (const item of ejets.phases.find(p => p.id === phaseId).items) {
      if (!session.isCompleted(item.id)) session.toggleItem(item.id);
    }
  };

  assert.deepEqual(evaluateOooiChecklistWarning('out', session).messages, ['Before Start Checklist not complete']);
  completePhase('before-start');
  assert.equal(evaluateOooiChecklistWarning('out', session).incomplete, false);

  assert.deepEqual(evaluateOooiChecklistWarning('off', session).messages, ['Before Takeoff Checklist not complete']);
  completePhase('before-takeoff');
  assert.equal(evaluateOooiChecklistWarning('off', session).incomplete, false);

  assert.deepEqual(evaluateOooiChecklistWarning('on', session).messages, ['Before Landing Checklist not complete']);
  completePhase('before-landing');
  assert.equal(evaluateOooiChecklistWarning('on', session).incomplete, false);

  assert.deepEqual(evaluateOooiChecklistWarning('in', session).messages, ['Parking & Securing Checklist not complete']);
  completePhase('parking-securing');
  assert.equal(evaluateOooiChecklistWarning('in', session).incomplete, false);

  // Verify Auto-Match & manual override for E-Jets OFPs
  const autoSession = new ChecklistSessionState(getChecklistPack('A330'));
  autoSession.syncPlanAircraft('E75L', { isNewFlight: true });
  assert.equal(autoSession.pack.id, 'EJETS');
  assert.equal(autoSession.manualPackOverride, false);
  autoSession.selectManualPack(getChecklistPack('B777'));
  assert.equal(autoSession.syncPlanAircraft('E75L', { isNewFlight: false }).overridden, true);
  assert.equal(autoSession.pack.id, 'B777');
  autoSession.resetToAutoMatch('E295');
  assert.equal(autoSession.manualPackOverride, false);
  assert.equal(autoSession.pack.id, 'EJETS');
});

test('ChecklistSessionState supports flight plan auto-match, persistent manual override, and Auto-Match reset', () => {
  const session = new ChecklistSessionState(getChecklistPack('A330'));

  // 1. Loading a new B77W flight auto-matches B777
  session.syncPlanAircraft('B77W', { isNewFlight: true });
  assert.equal(session.pack.id, 'B777');
  assert.equal(session.manualPackOverride, false);

  // 2. User manually switches to A350-ENH and checks an item
  session.selectManualPack(getChecklistPack('A350-ENH'));
  assert.equal(session.pack.id, 'A350-ENH');
  assert.equal(session.manualPackOverride, true);
  session.toggleItem('a350e-cp-gear-pins');
  assert.equal(session.isCompleted('a350e-cp-gear-pins'), true);

  // 3. Same-flight OFP/telemetry refresh MUST NOT overwrite manual selection or clear progress
  const res = session.syncPlanAircraft('B77W', { isNewFlight: false });
  assert.equal(res.overridden, true);
  assert.equal(session.pack.id, 'A350-ENH');
  assert.equal(session.isCompleted('a350e-cp-gear-pins'), true);

  // 4. Serialize & restore onto a freshly auto-matched B777 session preserves manual override & items
  const saved = session.serialize();
  assert.equal(saved.manualPackOverride, true);
  const restored = new ChecklistSessionState(getChecklistPack('B777'));
  assert.equal(restored.restore(saved), true);
  assert.equal(restored.pack.id, 'A350-ENH');
  assert.equal(restored.manualPackOverride, true);
  assert.equal(restored.isCompleted('a350e-cp-gear-pins'), true);

  // 5. Clicking Auto-Match clears manual override and switches back to B777
  restored.resetToAutoMatch('B77W');
  assert.equal(restored.manualPackOverride, false);
  assert.equal(restored.pack.id, 'B777');

  // 6. Loading a brand-new flight clears manual override and auto-matches the new aircraft
  restored.selectManualPack(getChecklistPack('A350'));
  assert.equal(restored.manualPackOverride, true);
  restored.syncPlanAircraft('A333', { isNewFlight: true });
  assert.equal(restored.manualPackOverride, false);
  assert.equal(restored.pack.id, 'A330');
});

test('Checklist reminder gate defaults OFF, suppresses unmatched aircraft, and requires both toggle ON and applicable checklist', () => {
  assert.equal(DEFAULT_CHECKLIST_REMINDERS_ENABLED, false);
  assert.equal(CHECKLIST_REMINDERS_STORAGE_KEY, 'akiefb-checklist-reminders');

  // 1. Matched aircraft (E190) with reminders OFF (default) -> suppressed on all OOOI events.
  const ejetsSession = new ChecklistSessionState(getChecklistPack('A330'));
  ejetsSession.syncPlanAircraft('E190', { isNewFlight: true });
  assert.equal(ejetsSession.pack.id, 'EJETS');
  assert.equal(isChecklistApplicableForFlight('E190', ejetsSession), true);
  for (const ev of ['out', 'off', 'on', 'in']) {
    const resDefault = evaluateGatedOooiChecklistWarning(ev, ejetsSession, { aircraft: 'E190' });
    assert.equal(resDefault.incomplete, false, `Default OFF must suppress ${ev}`);
    const resOff = evaluateGatedOooiChecklistWarning(ev, ejetsSession, { aircraft: 'E190', remindersEnabled: false });
    assert.equal(resOff.incomplete, false, `Explicit OFF must suppress ${ev}`);
  }

  // 2. Matched aircraft (E190) with reminders ON -> fires E-Jets prerequisite warnings.
  assert.deepEqual(
    evaluateGatedOooiChecklistWarning('out', ejetsSession, { aircraft: 'E190', remindersEnabled: true }).messages,
    ['Before Start Checklist not complete'],
  );
  assert.deepEqual(
    evaluateGatedOooiChecklistWarning('off', ejetsSession, { aircraft: 'E190', remindersEnabled: true }).messages,
    ['Before Takeoff Checklist not complete'],
  );

  // 3. Unmatched/unsupported aircraft (B738, A320, B789, null) even with reminders ON -> suppressed,
  //    never falling back to default A330 pack!
  for (const unsupported of ['B738', 'A320', 'B789', 'C172', '', null]) {
    const unmatchedSession = new ChecklistSessionState(getChecklistPack('A330'));
    unmatchedSession.syncPlanAircraft(unsupported, { isNewFlight: true });
    assert.equal(unmatchedSession.pack.id, 'A330'); // default display pack only
    assert.equal(unmatchedSession.manualPackOverride, false);
    assert.equal(isChecklistApplicableForFlight(unsupported, unmatchedSession), false);
    for (const ev of ['out', 'off', 'on', 'in']) {
      const warn = evaluateGatedOooiChecklistWarning(ev, unmatchedSession, {
        aircraft: unsupported,
        remindersEnabled: true,
      });
      assert.equal(warn.incomplete, false, `Unsupported aircraft ${String(unsupported)} must suppress ${ev}`);
    }
  }

  // 4. Unmatched aircraft (B738) where pilot explicitly manually chooses a checklist + reminders ON -> fires!
  const manualSession = new ChecklistSessionState(getChecklistPack('A330'));
  manualSession.syncPlanAircraft('B738', { isNewFlight: true });
  manualSession.selectManualPack(getChecklistPack('B777'));
  assert.equal(isChecklistApplicableForFlight('B738', manualSession), true);
  assert.deepEqual(
    evaluateGatedOooiChecklistWarning('in', manualSession, { aircraft: 'B738', remindersEnabled: true }).messages,
    ['Shutdown Checklist not complete'],
  );
  // Still suppressed if reminders are OFF even with manual pack override.
  assert.equal(
    evaluateGatedOooiChecklistWarning('in', manualSession, { aircraft: 'B738', remindersEnabled: false }).incomplete,
    false,
  );
});

test('CHECKLIST reminders-off notice logic and Settings/dialog markup match defaults', () => {
  assert.equal(shouldShowChecklistReminderNotice({ remindersEnabled: false, noticeDismissed: false }), true);
  assert.equal(shouldShowChecklistReminderNotice({ remindersEnabled: false, noticeDismissed: true }), false);
  assert.equal(shouldShowChecklistReminderNotice({ remindersEnabled: true, noticeDismissed: false }), false);
  assert.equal(shouldShowChecklistReminderNotice({ remindersEnabled: true, noticeDismissed: true }), false);

  const html = readFileSync(fileURLToPath(new URL('../public/index.html', import.meta.url)), 'utf8');
  const toggleMatch = html.match(/<input\s+id="settings-checklist-reminders"[^>]*>/u);
  assert.ok(toggleMatch, 'Settings must include #settings-checklist-reminders toggle');
  assert.equal(/\bchecked\b/u.test(toggleMatch[0]), false, '#settings-checklist-reminders must default to unchecked (OFF)');
  assert.ok(html.includes('id="checklist-reminder-dialog"'), 'index.html must include #checklist-reminder-dialog');
  assert.ok(html.includes('id="checklist-reminder-open-settings"'), 'dialog must include Open Settings action');
  assert.ok(html.includes('id="checklist-reminder-enable"'), 'dialog must include Turn On action');
  assert.ok(html.includes('id="checklist-reminder-dismiss"'), 'dialog must include Dismiss action');
});
