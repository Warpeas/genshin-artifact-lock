// Focused, dependency-free checks for automatic build clustering.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'src/app.js'), 'utf8');
const data = fs.readFileSync(path.join(root, 'src/data.js'), 'utf8');
const start = app.indexOf('/* 自动合并使用独立的需求视图');
const end = app.indexOf('/* ②-a 一组角色在某部位的主属性计票', start);
assert(start >= 0 && end > start, 'automatic merge functions must remain in one extractable block');

const dataCtx = vm.createContext({});
const builtIn = vm.runInContext(`${data}\n({ chars: buildDefaultCharacters(), setNames: SET_NAMES })`, dataCtx);
const ctx = vm.createContext({});
vm.runInContext(`
function statIdOf(x) {
  if (x == null) return '';
  return typeof x === 'object' ? (x.id != null ? x.id : (x.stat != null ? x.stat : '')) : x;
}
function roleSimilarity(a, b) {
  const weights = role => {
    const out = {};
    let prev = 1;
    (role.subList || []).forEach((item, index) => {
      if (index) prev = item.op === '=' ? prev : prev * 0.72;
      out[statIdOf(item)] = prev * (item.req ? 1.25 : 1) * (item.opt ? 0.4 : 1);
    });
    return out;
  };
  const left = weights(a), right = weights(b);
  const ids = new Set([...Object.keys(left), ...Object.keys(right)]);
  let dot = 0, leftNorm = 0, rightNorm = 0;
  ids.forEach(id => {
    const x = left[id] || 0, y = right[id] || 0;
    dot += x * y;
    leftNorm += x * x;
    rightNorm += y * y;
  });
  const norm = Math.sqrt(leftNorm) * Math.sqrt(rightNorm);
  return norm ? dot / norm : 0;
}
${app.slice(start, end)}
`, ctx);

const role = (name, items, source = 'heuristic') => ({
  name,
  subList: items.map(item => typeof item === 'string' ? {id: item, op: '>'} : item),
  req: [],
  subRuleSource: source,
});
const partitions = roles => Array.from(ctx.naturalClusters(roles), group => Array.from(group));
const canonical = groups => Array.from(groups, group => Array.from(group, item => item.name).sort().join(',')).sort();

const shortA = role('shortA', ['atkP', 'er']);
const shortB = role('shortB', ['er', 'atkP']);
assert.deepEqual(canonical(partitions([shortA, shortB])), ['shortA,shortB']);

const shortThreeA = role('shortThreeA', ['cr', 'cd', 'atkP']);
const shortThreeB = role('shortThreeB', ['atkP', 'cr', 'cd']);
assert.deepEqual(canonical(partitions([shortThreeA, shortThreeB])), ['shortThreeA,shortThreeB']);

const conditionalA = role('conditionalA', [
  'cr', 'cd', 'atkP', {id: 'hpP', op: '>', opt: true},
]);
const conditionalB = role('conditionalB', [
  'atkP', 'cr', 'cd', {id: 'hpP', op: '>', opt: true},
]);
assert.equal(ctx.mergeItemsOf(conditionalA).length, 4);
assert.equal(ctx.mergeHeadOf(conditionalA).has('hpP'), false);
assert.deepEqual(canonical(partitions([conditionalA, conditionalB])), ['conditionalA,conditionalB']);

const wrongShort = role('wrongShort', ['atkP', 'em']);
assert.deepEqual(canonical(partitions([shortA, wrongShort])), ['shortA', 'wrongShort']);

const sameHeadA = role('sameHeadA', ['cr', 'cd', 'atkP', 'er']);
const sameHeadB = role('sameHeadB', ['cr', 'cd', 'er', 'atkP']);
assert.deepEqual(canonical(partitions([sameHeadA, sameHeadB])), ['sameHeadA,sameHeadB']);

const shiftedHead = role('shiftedHead', ['atkP', 'er', 'cr', 'cd']);
assert.deepEqual(canonical(partitions([sameHeadA, shiftedHead])), ['sameHeadA', 'shiftedHead']);

const manualA = role('manualA', ['cr', 'cd', 'atkP'], 'manual');
const manualB = role('manualB', ['atkP', 'cr', 'cd'], 'manual');
assert.deepEqual(canonical(partitions([manualA, manualB])), ['manualA', 'manualB']);

const bridgeA = role('bridgeA', [
  {id: 'cr', op: '>'}, {id: 'cd', op: '='}, {id: 'hpP', op: '>'}, {id: 'defP', op: '>'},
]);
const bridgeB = role('bridgeB', [
  {id: 'cr', op: '>'}, {id: 'cd', op: '='}, {id: 'atkP', op: '='}, {id: 'em', op: '>'},
]);
const bridgeC = role('bridgeC', [
  {id: 'cd', op: '>'}, {id: 'atkP', op: '='}, {id: 'hpP', op: '>'}, {id: 'defP', op: '>'},
]);
assert(ctx.mergePairCompatible(bridgeA, bridgeB));
assert(ctx.mergePairCompatible(bridgeB, bridgeC));
assert(!ctx.mergePairCompatible(bridgeA, bridgeC));
assert.deepEqual(canonical(partitions([bridgeA, bridgeB, bridgeC])), ['bridgeA,bridgeB', 'bridgeC']);

const sample = [shortA, shortB, sameHeadA, sameHeadB, shiftedHead, wrongShort];
assert.deepEqual(canonical(partitions(sample)), canonical(partitions(sample.slice().reverse())));
assert(app.includes("subRuleSource: (b.subRules && b.subRules.source) || 'unset'"));

let corpusGroupCount = 0;
builtIn.setNames.forEach(setName => {
  const roles = builtIn.chars.flatMap(character => {
    const matches = character.builds.filter(build => (build.sets || []).includes(setName));
    const build = matches.find(item => item.priority === 'main') || matches[0];
    if (!build) return [];
    return [{
      name: character.name,
      subList: build.subs || [],
      req: (build.subs || []).filter(item => item.req).map(item => item.id),
      subRuleSource: (build.subRules && build.subRules.source) || 'unset',
    }];
  });
  const groups = partitions(roles);
  corpusGroupCount += groups.length;
  groups.forEach(group => {
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        assert(ctx.mergePairCompatible(group[i], group[j]), `${setName}: incompatible pair in one cluster`);
      }
    }
  });
  assert.deepEqual(canonical(groups), canonical(partitions(roles.slice().reverse())), `${setName}: input order changed clusters`);
});

console.log(`PASS: focused merge cases plus ${builtIn.setNames.length} built-in sets; ${corpusGroupCount} clusters satisfy complete-link compatibility and input-order stability.`);

const production = vm.createContext({});
vm.runInContext(data, production);
vm.runInContext(`
function statIdOf(x) {
  if (x == null) return '';
  return typeof x === 'object' ? (x.id != null ? x.id : (x.stat != null ? x.stat : '')) : x;
}
`, production);
const productionStart = app.indexOf('const SUB_RANK_DECAY =');
const productionEnd = app.indexOf('/* 把若干候选方案手动合并成一套', productionStart);
const rolesStart = app.indexOf('function pickBuild(c, setName)');
const rolesEnd = app.indexOf('function buildPlanCandidates(charList, setName)', rolesStart);
const orderStart = app.indexOf('/* ---------- 候选展示顺序');
const orderEnd = app.indexOf('/* ============================================================', orderStart);
assert(productionStart >= 0 && productionEnd > productionStart);
assert(rolesStart >= 0 && rolesEnd > rolesStart);
assert(orderStart >= 0 && orderEnd > orderStart, 'candidate ordering block must remain extractable');
vm.runInContext(app.slice(productionStart, productionEnd), production);
vm.runInContext(app.slice(rolesStart, rolesEnd), production);
vm.runInContext(app.slice(orderStart, orderEnd), production);

const productionChars = vm.runInContext('buildDefaultCharacters()', production);
let planCount = 0;
let maxGroupSize = 0;
const largestGroups = [];
const auditIssues = [];
const relevantSlots = ['sands', 'goblet', 'circlet'];
const fixedSubstats = new Set(['hp', 'atk']);

builtIn.setNames.forEach(setName => {
  console.log(`Auditing generated plans: ${setName}`);
  const charsForSet = productionChars.filter(character =>
    (character.builds || []).some(build => (build.sets || []).includes(setName)));
  const roles = production.toRoles(charsForSet, setName);
  const clusters = Array.from(production.naturalClusters(roles), group => Array.from(group));
  clusters.forEach(group => {
    const plan = production.planFromGroup(group);
    planCount++;
    maxGroupSize = Math.max(maxGroupSize, group.length);
    if (group.length >= 8) {
      const signatures = new Map();
      group.forEach(member => {
        const signature = (member.subList || []).map(item => `${item.id}${item.opt ? '?' : ''}`).join(',');
        signatures.set(signature, (signatures.get(signature) || 0) + 1);
      });
      const poolSupport = Object.fromEntries(plan.sub.pool.map(id => [
        id,
        group.filter(member => (member.subList || []).some(item => item.id === id)).length,
      ]));
      largestGroups.push({
        setName,
        size: group.length,
        signatures: [...signatures.entries()].sort((a, b) => b[1] - a[1]),
        pool: plan.sub.pool,
        poolSupport,
        minHit: plan.sub.minHit,
      });
    }

    group.forEach(member => {
      relevantSlots.forEach(slot => {
        const rank1 = member.mains[slot] && member.mains[slot][0];
        if (rank1 && !plan.mains[slot].includes(rank1.stat)) {
          auditIssues.push(`${setName}/${member.name}: ${slot} rank1 ${rank1.stat} missing`);
        }
      });

      (member.subList || []).slice(0, 5).forEach(item => {
        const id = item.id;
        if (id && !fixedSubstats.has(id) && !plan.sub.pool.includes(id)) {
          auditIssues.push(`${setName}/${member.name}: requested substat ${id} missing from pool`);
        }
      });

      (member.req || []).forEach(id => {
        if (!plan.sub.required.includes(id)) {
          auditIssues.push(`${setName}/${member.name}: required ${id} missing from required marks`);
        }
      });

      (member.subList || []).filter(item => item.opt).forEach(item => {
        if (item.id && !fixedSubstats.has(item.id) && !plan.sub.opt.includes(item.id)) {
          auditIssues.push(`${setName}/${member.name}: conditional ${item.id} missing from optional marks`);
        }
      });
    });

    if (plan.sub.minHit > plan.sub.pool.length || plan.sub.minHit > 4) {
      auditIssues.push(`${setName}/${group.map(item => item.name).join(',')}: invalid minHit ${plan.sub.minHit}`);
    }
  });
});

assert.deepEqual(auditIssues, [], auditIssues.slice(0, 20).join('\n'));
console.log(`PASS: production plan assembly; ${planCount} plans keep every member's main-stat rank1, requested pool entries, required marks, and conditional marks. Largest group: ${maxGroupSize}.`);
largestGroups.sort((a, b) => b.size - a.size || a.setName.localeCompare(b.setName));
if (largestGroups.length) console.log('Largest groups (top 10):', JSON.stringify(largestGroups.slice(0, 10)));

const celestial = production.toRoles(productionChars.filter(character =>
  (character.builds || []).some(build => (build.sets || []).includes('天之美赐'))), '天之美赐');
const celestialGroups = Array.from(production.naturalClusters(celestial), group => Array.from(group));
const nicolePruneGroup = celestialGroups.find(group =>
  group.some(member => member.name === '尼可') && group.some(member => member.name === '布伦妮'));
assert(nicolePruneGroup, 'Nicole and Prune should share the Celestial Gift plan');
console.log('PASS: 天之美赐 short-list case:', nicolePruneGroup.map(member => member.name).join('、'));

// 候选展示顺序：人数降序为主，同档按追加属性相似度做最近邻链；规则恒排最后。
const fakePlan = (key, size, subs) => ({
  kind: 'chars', key,
  chars: Array.from({ length: size }, (_, i) => `${key}-${i}`),
  _group: [{ name: key, subs, subList: [], req: [] }],
});
const planA = fakePlan('g:a', 3, { cr: 1, cd: 1 });
const planB = fakePlan('g:b', 2, { hpP: 1, er: 1 });
const planC = fakePlan('g:c', 1, { hpP: 0.9, er: 1 });   // 与 B 相似
const planD = fakePlan('g:d', 1, { cr: 1, cd: 0.9 });    // 与 A 相似
const rulePlan = { kind: 'rule', key: 'r:test', chars: [], _group: null };
const orderKeys = list => Array.from(production.orderPlanCandidates(list), plan => plan.key);
assert.deepEqual(orderKeys([planD, rulePlan, planB, planA, planC]), ['g:a', 'g:b', 'g:c', 'g:d', 'r:test']);
assert.deepEqual(orderKeys([planA, planB, planC, planD]), orderKeys([planD, planC, planB, planA]));
console.log('PASS: candidate ordering keeps size tiers, chains similar groups, and always appends rule plans.');

let orderSets = 0;
builtIn.setNames.forEach(setName => {
  const charsForSet = productionChars.filter(character =>
    (character.builds || []).some(build => (build.sets || []).includes(setName)));
  if (!charsForSet.length) return;
  const planRoles = production.toRoles(charsForSet, setName);
  const plans = Array.from(production.naturalClusters(planRoles), group => production.planFromGroup(group));
  if (plans.length < 2) return;
  const ordered = Array.from(production.orderPlanCandidates(plans));
  orderSets++;
  assert.deepEqual(ordered.map(plan => plan.key).sort(), plans.map(plan => plan.key).sort(), `${setName}: ordering changed candidates`);
  for (let i = 1; i < ordered.length; i++) {
    assert(ordered[i].chars.length <= ordered[i - 1].chars.length,
      `${setName}: plan size increased after sorting (${ordered.map(plan => plan.chars.length).join(',')})`);
  }
  assert.deepEqual(ordered.map(plan => plan.key), orderKeys(plans.slice().reverse()), `${setName}: ordering depends on input order`);
});
console.log(`PASS: candidate ordering is size-monotonic and input-order stable across ${orderSets} multi-group sets.`);

const looseStart = app.indexOf('function looseScopeKey(');
const looseEnd = app.indexOf('function looseDirectionName(', looseStart);
assert(looseStart >= 0 && looseEnd > looseStart);
vm.runInContext(app.slice(looseStart, looseEnd), production);

const build = (subs, priority = 'main') => ({
  main: { sands: [{ stat: 'atkP' }, { stat: 'er' }], goblet: [], circlet: [] },
  subs, priority,
});
const firstBuild = build([
  { id: 'cr', op: '>' }, { id: 'atkP', op: '>', req: true },
  { id: 'cd', op: '=' }, { id: 'er', op: '>', opt: true },
]);
const secondBuild = build([
  { id: 'cr', op: '>' }, { id: 'cd', op: '>' }, { id: 'er', op: '>', opt: true },
]);
const emptyBuild = build([{ id: 'atkP', op: '>', req: true }], 'alt');
production.state = { characters: [
  { name: 'A', enabled: true, builds: [firstBuild, emptyBuild] },
  { name: 'B', enabled: true, builds: [secondBuild] },
] };
const loose = production.looseBuildDirections('sands', 'atkP', false);
assert.equal(loose.characterCount, 2);
assert.equal(loose.directions.length, 1, 'filtering must happen before clustering');
const direction = loose.directions[0];
assert.equal(direction.members.length, 2);
assert(!direction.stats.some(stat => stat.id === 'atkP'));
assert.equal(direction.stats.find(stat => stat.id === 'er').conditional, 2);
const firstRole = direction.roles.find(item => item.name === 'A');
assert.equal(firstRole.subList.find(item => item.id === 'cd').op, '>',
  'removing a lower-ranked item must not make its successor equal to the previous rank');
assert.equal(firstRole.build, firstBuild, 'build details must retain the original recommendation');
assert.equal(firstBuild.subs[2].op, '=', 'filtering must not mutate saved build data');
assert.equal(firstBuild.subs[1].req, true);

const withAlt = production.looseBuildDirections('sands', 'atkP', true);
assert.equal(withAlt.directions.length, 2);
assert(withAlt.directions.some(item => item.stats.length === 0 && item.members[0].name === 'A'),
  'a build with only the conflicting substat remains visible without substat preferences');
const otherMain = production.looseBuildDirections('sands', 'er', false);
assert(otherMain.directions.some(item => item.stats.some(stat => stat.id === 'atkP')),
  'a substat remains available when it does not match the selected main stat');
assert(otherMain.directions.every(item => !item.stats.some(stat => stat.id === 'er')));
console.log('PASS: off-piece substats exclude the selected main stat before clustering without changing builds.');

const one = build([{ id: 'cr', op: '>' }]);
const two = build([{ id: 'er', op: '>', req: true }]);
const three = build([{ id: 'em', op: '>', opt: true }]);
production.state = { characters: [
  { name: 'A', enabled: true, builds: [one, two] },
  { name: 'B', enabled: true, builds: [two] },
  { name: 'C', enabled: true, builds: [three] },
], looseMerge: {} };
const scope = production.looseScopeKey('sands', 'atkP', true);
const original = production.looseBuildDirections('sands', 'atkP', true).directions;
assert.equal(original.length, 3);
production.state.looseMerge[scope] = [[original[0].key, original[1].key]];
const firstMerge = production.looseBuildDirections('sands', 'atkP', true).directions;
assert.equal(firstMerge.length, 2);
const merged = firstMerge.find(item => item.baseKeys);
const remaining = firstMerge.find(item => !item.baseKeys);
production.state.looseMerge[scope] = [[...merged.baseKeys, remaining.key]];
const allMerged = production.looseBuildDirections('sands', 'atkP', true).directions;
assert.equal(allMerged.length, 1);
assert.equal(allMerged[0].members.length, 3, 'a character with multiple builds counts once');
assert.equal(allMerged[0].stats.find(stat => stat.id === 'er').required, 2);
assert.equal(allMerged[0].stats.find(stat => stat.id === 'em').conditional, 1);
assert.equal(production.looseBuildDirections('sands', 'atkP', false).directions.length, 3,
  'merge settings must be isolated by alternate-build setting');
production.state.characters[2].enabled = false;
assert.equal(production.looseBuildDirections('sands', 'atkP', true).directions.length, 2,
  'stale merges must not partially apply');
production.state.characters[2].enabled = true;
production.state.looseMerge[scope] = [];
assert.equal(production.looseBuildDirections('sands', 'atkP', true).directions.length, 3);
console.log('PASS: off-piece merges combine and split groups, deduplicate members, and ignore stale or differently scoped merges.');

// 散件索引 3 条基准（放宽版）：前 3 条普通追加属性作核心，3 条里重合 2 条即兼容。
const headThreeA = { ...role('headThreeA', ['cr', 'cd', 'atkP', 'er']), subs: { cr: 1, cd: 1, atkP: 0.72, er: 0.72 } };
const headThreeB = { ...role('headThreeB', [{id: 'cr', op: '>'}, {id: 'cd', op: '='}, {id: 'em', op: '>'}, {id: 'er', op: '>' }]), subs: { cr: 1, cd: 1, em: 0.72, er: 0.72 } };
assert.deepEqual(canonical(partitions([headThreeA, headThreeB])), ['headThreeA,headThreeB']);
assert.equal(canonical(Array.from(production.naturalClusters([headThreeA, headThreeB], 3), group => Array.from(group)))[0], 'headThreeA,headThreeB',
  'relaxed baseline 3 merges cores that share 2 of their first 3 ordinary substats');
const headOneA = { ...role('headOneA', ['cr', 'cd', 'atkP', 'er']), subs: { cr: 1, cd: 1, atkP: 0.72, er: 0.72 } };
const headOneB = { ...role('headOneB', ['cr', 'em', 'hpP', 'er']), subs: { cr: 1, em: 1, hpP: 0.72, er: 0.72 } };
assert.equal(Array.from(production.naturalClusters([headOneA, headOneB], 3), group => Array.from(group).map(r => r.name).join(',')).sort().join('|'), 'headOneA|headOneB',
  'baseline 3 still rejects cores that share only 1 of their first 3 ordinary substats');

// 2 条基准（锁定方案页）保持原样：前 2 条全重合才并。
const splitA = build([{ id: 'cr', op: '>' }, { id: 'cd', op: '=' }, { id: 'atkP', op: '>' }, { id: 'er', op: '>' }]);
const splitB = build([{ id: 'cr', op: '>' }, { id: 'cd', op: '=' }, { id: 'em', op: '>' }, { id: 'er', op: '>' }]);
production.state = { characters: [
  { name: 'A', enabled: true, builds: [splitA] },
  { name: 'B', enabled: true, builds: [splitB] },
], looseMerge: {} };
assert.equal(production.looseBuildDirections('sands', 'atkP', true).directions.length, 1,
  'relaxed baseline 3 merges cores sharing cr+cd');
// 2 条基准（前置词条不同）会拆；放宽的 3 条基准看前 3 条，重合 2 条就并。
const looseA = build([{ id: 'cr', op: '>' }, { id: 'cd', op: '>' }, { id: 'hpP', op: '>' }, { id: 'defP', op: '>' }]);
const looseB = build([{ id: 'cd', op: '>' }, { id: 'hpP', op: '>' }, { id: 'em', op: '>' }]);
production.state = { characters: [
  { name: 'A', enabled: true, builds: [looseA] },
  { name: 'B', enabled: true, builds: [looseB] },
], looseMerge: {} };
assert.equal(production.looseBuildDirections('sands', 'atkP', true, { base: 2 }).directions.length, 2);
assert.equal(production.looseBuildDirections('sands', 'atkP', true).directions.length, 1,
  'off-piece index defaults to the relaxed 3-substat baseline; plan merging still keeps 2');
console.log('PASS: relaxed 3-substat off-piece baseline (2 of 3 shared) while plan merging keeps 2.');

const profileStart = app.indexOf('function looseBuildSubsOf(');
const profileEnd = app.indexOf('function renderLooseDirection(', profileStart);
assert(profileStart >= 0 && profileEnd > profileStart, 'off-piece build grouping block must remain extractable');
const profileBlock = app.slice(profileStart, profileEnd);
assert(!profileBlock.includes('buildSetsLabel'), 'off-piece build cards must not show set names');
vm.runInContext(profileBlock, production);
production.esc = s => String(s == null ? '' : s);
const mkBuild = (sets, sands, subs) => ({
  sets, priority: 'main',
  main: { sands, goblet: [], circlet: [] },
  subs: subs.map(item => ({ req: false, opt: false, op: '>', ...item })),
});
const dilucMain = [{ stat: 'atkP', rank: 1 }, { stat: 'em', rank: 2 }];
const dilucSubs = [
  { id: 'cr', op: '>' }, { id: 'cd', op: '=' }, { id: 'atkP', op: '>' }, { id: 'em', op: '>' },
];
const groupedBuilds = production.looseBuildGroups([
  { build: mkBuild(['炽烈的炎之魔女'], dilucMain, dilucSubs), buildIndex: 0, mainRank: 1 },
  { build: mkBuild(['长夜之誓'], dilucMain.map(x => ({ ...x })), dilucSubs.map(x => ({ ...x }))), buildIndex: 1, mainRank: 1 },
  { build: mkBuild(['战狂'], dilucMain, dilucSubs.map(x => (x.id === 'cd' ? { ...x, op: '>' } : x))), buildIndex: 2, mainRank: 1 },
  { build: mkBuild(['其他套装'], dilucMain.slice().reverse(), dilucSubs.slice().reverse()), buildIndex: 3, mainRank: 1 },
  { build: mkBuild(['另一套冠'], [{ stat: 'atkP', rank: 2 }], dilucSubs), buildIndex: 4, mainRank: 2 },
  { build: mkBuild(['带必需'], dilucMain, dilucSubs.map(x => (x.id === 'atkP' ? { ...x, req: true } : x))), buildIndex: 5, mainRank: 1 },
]);
assert.equal(groupedBuilds.length, 2, 'only sub-stat demand (incl. marks) splits cards; sets / mains / order are ignored');
assert.equal(groupedBuilds[0].roles.length, 5);
assert.equal(groupedBuilds[1].roles.length, 1);
assert.equal(JSON.stringify(groupedBuilds.map(group => group.roles[0].buildIndex)), '[0,5]');
const cardsHtml = groupedBuilds.map((group, i) => production.looseBuildHtml(group, i));
assert(cardsHtml[0].includes('配装 1') && cardsHtml[1].includes('配装 2'), 'merged cards are numbered');
assert(!cardsHtml.join('').includes('loose-build-main'), 'cards only show sub-stat demand, no main stats');
assert(!cardsHtml.join('').includes('炽烈的炎之魔女') && !cardsHtml.join('').includes('战狂'), 'set names are not rendered');
assert(cardsHtml[1].includes('★攻击力%'), 'marks still render');
assert(!cardsHtml[0].includes('备选'), 'mixed primary/secondary cards must not carry the alt tag');
assert(cardsHtml[0].includes('追加属性：'), 'card label prints the full 追加属性 wording');

const altCard = production.looseBuildGroups([
  { build: mkBuild(['A'], dilucMain, dilucSubs), buildIndex: 0, mainRank: 2 },
  { build: mkBuild(['B'], dilucMain, dilucSubs), buildIndex: 1, mainRank: 3 },
]);
assert.equal(altCard.length, 1);
const altHtml = production.looseBuildHtml(altCard[0], 0);
assert(altHtml.includes('备选'), 'a card whose main stat is only a secondary choice carries the alt tag');
console.log('PASS: off-piece popup shows only sub-stat demand per main stat, numbers cards, and tags alt main stats.');

// 稳定化：贪心「先并谁」不再决定成员归属（理之冠·治疗加成，未计入备选，放宽的 3 条基准）。
const healChars = vm.runInContext('buildDefaultCharacters()', production).map(c => ({ ...c, enabled: true }));
production.state = { characters: healChars, looseMerge: {} };
const healDirs = production.looseBuildDirections('circlet', 'heal', false);
assert.equal(healDirs.directions.length, 4, 'heal circlet settles into 4 directions after stabilization');
const healSets = healDirs.directions.map(d => d.members.map(p => p.name).sort()).map(m => m.join(',')).sort();
const healBig = healDirs.directions.find(d => d.members.some(p => p.name === '瑶瑶'));
assert.equal(healBig.members.length, 10, '瑶瑶 joins the 10-member hp+er group instead of staying with 早柚');
const healAtk = healDirs.directions.find(d => d.members.some(p => p.name === '早柚'));
assert.equal(healAtk.members.length, 5, '早柚 joins the 5-member er+atk group');
assert(healAtk.members.some(p => p.name === '七七'));
assert.equal(healSets.length, new Set(healSets).size);
production.state = { characters: healChars.slice().reverse(), looseMerge: {} };
const healRev = production.looseBuildDirections('circlet', 'heal', false).directions
  .map(d => d.members.map(p => p.name).sort().join(',')).sort();
assert.deepEqual(healRev, healSets, 'stabilized clustering is independent of input order');
console.log('PASS: off-piece clustering stabilizes merge-order artifacts (瑶瑶 → 生命+充能, 早柚 → 充能+攻击).');

// 全量散件范围（3 部位 × 各主属性 × 含/不含备选）核对：稳定化后结果与输入顺序无关、每组仍是完整链接。
const allChars = vm.runInContext('buildDefaultCharacters()', production).map(c => ({ ...c, enabled: true }));
const scopeSig = chars => {
  production.state = { characters: chars, looseMerge: {} };
  const out = {};
  for (const slot of ['sands', 'goblet', 'circlet']) for (const main of vm.runInContext(`MAIN_STATS['${slot}'].map(x => x.id)`, production)) {
    for (const alt of [false, true]) {
      const d = production.looseBuildDirections(slot, main, alt);
      if (!d.characterCount) continue;
      out[`${slot}/${main}/${alt}`] = d.directions.map(x => x.members.map(p => p.name).sort().join(',')).sort().join(' || ');
    }
  }
  return out;
};
const sigForward = scopeSig(allChars);
const sigBackward = scopeSig(allChars.slice().reverse());
assert.deepEqual(Object.keys(sigForward).sort(), Object.keys(sigBackward).sort());
let scopeDiffs = 0;
Object.keys(sigForward).forEach(k => { if (sigForward[k] !== sigBackward[k]) scopeDiffs++; });
assert.equal(scopeDiffs, 0, 'every off-piece scope must be independent of input order after stabilization');
production.state = { characters: allChars, looseMerge: {} };
let badPairs = 0, checkedPairs = 0;
for (const slot of ['sands', 'goblet', 'circlet']) for (const main of vm.runInContext(`MAIN_STATS['${slot}'].map(x => x.id)`, production)) {
  for (const alt of [false, true]) {
    const d = production.looseBuildDirections(slot, main, alt);
    for (const dir of d.directions) {
      const withSubs = dir.roles.filter(r => r.subList.length);
      for (let i = 0; i < withSubs.length; i++) for (let j = i + 1; j < withSubs.length; j++) {
        checkedPairs++;
        if (!production.mergePairCompatible(withSubs[i], withSubs[j], 3)) badPairs++;
      }
    }
  }
}
assert.equal(badPairs, 0, `stabilized off-piece clusters must stay complete-link (checked ${checkedPairs} pairs)`);
console.log(`PASS: all ${Object.keys(sigForward).length} off-piece scopes are input-order independent and complete-link after stabilization (${checkedPairs} pairs).`);
