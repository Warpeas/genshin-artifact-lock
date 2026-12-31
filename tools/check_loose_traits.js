/* 散件停用状态特征串撞串率回归：node tools/check_loose_traits.js
 *
 * 背景：散件索引「启用 / 停用」状态的持久化键 = looseTraitKey(direction) + 同格撞串的 `#n` 后缀
 *   （由 looseTraitKeys(directions) 统一产出；前 2 条核心词条的 ID 串，无序）。
 *   键漂移 / 撞串会分别导致状态丢失 / 联动灰显，详细取舍见 docs/散件停用状态持久化口径演进.md。
 *
 * 本脚本用 vm 加载 src/{data,app}.js，按 loosePageGroups() 的全部散件格（通用主属性并集 /
 * 各部位特有主属性 / 花 / 羽固定主属性 × 含/不含备选）跑真实聚类，统计 7 种裸特征候选的撞串率，
 * 并验证生效键（looseTraitKeys，带 #n 后缀）恒为 0 撞串。
 * 每次数据更新（rebuild_data.py 回写 / 人工校准）后建议复跑；生效键非 0 撞串时 exit 1。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.dirname(__dirname);
const dataSrc = fs.readFileSync(path.join(ROOT, 'src', 'data.js'), 'utf8');
/* 跳过 init()：只要函数定义，不做 DOM 绑定 / 渲染 */
const appSrcRaw = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8');
const appSrc = appSrcRaw.replace(
  '(function init() {',
  '(function init() {\n  if (typeof __SKIP_INIT !== "undefined" && __SKIP_INIT) return;');

const noop = () => {};
const el = () => ({
  style: { setProperty: noop, removeProperty: noop },
  addEventListener: noop, removeEventListener: noop,
  classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
  appendChild: noop, removeChild: noop, setAttribute: noop, removeAttribute: noop,
  querySelector: () => null, querySelectorAll: () => [],
  getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }),
  children: [], childNodes: [], parentNode: null,
  textContent: '', innerHTML: '', value: '', checked: false, hidden: false, dataset: {},
});
const document = {
  documentElement: el(), body: el(), head: el(),
  createElement: el, createTextNode: () => el(),
  querySelector: () => null, querySelectorAll: () => [],
  getElementById: () => null, getElementsByClassName: () => [],
  addEventListener: noop, removeEventListener: noop,
};
const window = {
  addEventListener: noop, removeEventListener: noop,
  innerHeight: 900, innerWidth: 1400, devicePixelRatio: 1,
  matchMedia: () => ({ matches: false, addEventListener: noop, addListener: noop }),
  localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
  requestAnimationFrame: noop, cancelAnimationFrame: noop,
  getComputedStyle: () => ({ getPropertyValue: () => '' }),
  navigator: { language: 'zh-CN' },
};
const sandbox = {
  console, JSON, Object, Array, String, Number, Boolean, Math, Date, Set, Map, RegExp, Error,
  isNaN, parseInt, parseFloat, encodeURIComponent, decodeURIComponent,
  document, window,
  localStorage: window.localStorage,
  setTimeout: () => 0, clearTimeout: noop, setInterval: () => 0, clearInterval: noop,
  requestAnimationFrame: noop, cancelAnimationFrame: noop,
  navigator: window.navigator,
  location: { href: '', search: '', pathname: '/' },
  alert: noop, confirm: () => true, prompt: () => null,
};
sandbox.globalThis = sandbox;
sandbox.self = sandbox;
sandbox.__SKIP_INIT = true;
vm.createContext(sandbox);
vm.runInContext(dataSrc, sandbox, { filename: 'data.js' });
vm.runInContext(appSrc, sandbox, { filename: 'app.js' });

const probe = `
state = { characters: buildDefaultCharacters().map(c => ({ ...c, enabled: true })), looseMerge: {}, looseOff: {} };
globalThis.__api = { MAIN_STATS, looseBuildDirections, mainStatName, loosePageGroups, looseTraitKeys };
`;
vm.runInContext(probe, sandbox, { filename: 'probe.js' });
const A = sandbox.__api;

/* 特征候选（对渲染层 direction 对象计算，stats 已按人数/权重降序）
 *   traitSorted      = 裸特征串（looseTraitKey）：核心前 2，无序 —— 通用格 0 撞；花 / 羽固定主属性格 2 对撞串
 *   其余为口径演进过程中的对照候选，用于论证「为什么不能进一步放宽 / 收紧」 */
const TRAITS = {
  /* 现行：core 前 2，无序 */
  traitSorted: d => {
    const core = d.stats.filter(s => s.count / d.members.length >= 0.7);
    return ((core.length ? core : d.stats).slice(0, 2).map(s => s.id).sort().join('+')) || '(none)';
  },
  /* v2026.12.31.2 的旧口径：core 前 2，保序（对照：排序翻转敏感点） */
  traitOrdered: d => {
    const core = d.stats.filter(s => s.count / d.members.length >= 0.7);
    return ((core.length ? core : d.stats).slice(0, 2).map(s => s.id).join('+')) || '(none)';
  },
  /* 放宽候选（被否）：不看 70% 核心线，直接前 2 —— 会撞「输出辅助 vs 纯治疗」语义对立组 */
  direct2: d => d.stats.slice(0, 2).map(s => s.id).join('+') || '(none)',
  /* 放宽候选（被否）：完全不看人数分布，全词条集 —— 撞成员零重叠的语义对立组 */
  plainAll: d => d.stats.map(s => s.id).sort().join(',') || '(none)',
  /* 收紧候选（被否）：core 全集无序 —— 信息量大但每条过线词条都是敏感点 */
  coreAll: d => {
    const core = d.stats.filter(s => s.count / d.members.length >= 0.7);
    return core.length ? core.map(s => s.id).sort().join(',') : '(none)';
  },
};

const jaccard = (a, b) => {
  const A = new Set(a), B = new Set(b);
  const inter = [...A].filter(x => B.has(x)).length;
  return inter / (A.size + B.size - inter);
};

/* 生效键（looseTraitKeys）= 裸特征串 + 同格撞串时的 #n 后缀；判据看它是否 0 撞 */
const KINDS = Object.keys(TRAITS).concat(['finalKey']);
const tally = {};
for (const kind of KINDS) tally[kind] = { dupScopes: 0, pairs: 0, worst: 0, samples: [] };

/* 全部散件格：通用主属性（并集）/ 各部位特有主属性 / 花 / 羽固定主属性 */
const scopeSpecs = [];
for (const group of A.loosePageGroups()) {
  for (const entry of group.entries) scopeSpecs.push({ group: group.key, entry });
}

const record = (kind, label, list) => {   // list: [{ key, names: string[] }]
  const byKey = new Map();
  list.forEach(it => {
    if (!byKey.has(it.key)) byKey.set(it.key, []);
    byKey.get(it.key).push(it.names);
  });
  const t = tally[kind];
  let scopeHit = false;
  for (const [, names] of byKey) {
    if (names.length < 2) continue;
    scopeHit = true;
    t.pairs += names.length * (names.length - 1) / 2;
    t.worst = Math.max(t.worst, names.length);
    for (let x = 0; x < names.length; x++) {
      for (let y = x + 1; y < names.length; y++) {
        if (t.samples.length < 5) t.samples.push({
          label,
          overlap: jaccard(names[x], names[y]).toFixed(2),
          a: names[x].join('|'), b: names[y].join('|'),
        });
      }
    }
  }
  if (scopeHit) t.dupScopes++;
};

let totalScopes = 0, totalDirs = 0;
for (const alt of [false, true]) {
  for (const { group, entry } of scopeSpecs) {
    const res = A.looseBuildDirections(entry.slots, entry.mainId, alt);
    if (!res.characterCount || !res.directions.length) continue;
    totalScopes++;
    totalDirs += res.directions.length;
    const label = `${group}/${entry.label}/${alt ? '含备选' : '主推'}`;
    const namesOf = d => d.members.map(m => m.name);
    for (const [kind, fn] of Object.entries(TRAITS)) {
      record(kind, label, res.directions.map(d => ({ key: fn(d), names: namesOf(d) })));
    }
    const finalKeys = A.looseTraitKeys(res.directions);
    record('finalKey', label, res.directions.map((d, i) => ({ key: finalKeys[i], names: namesOf(d) })));
  }
}

console.log(`范围总数: ${totalScopes}  方向组总数: ${totalDirs}`);
let fail = false;
for (const kind of KINDS) {
  const t = tally[kind];
  const tag = kind === 'finalKey'
    ? '  <- 生效键（looseTraitKeys，撞串带 #n 后缀）'
    : (kind === 'traitSorted' ? '  <- 裸特征串（花 / 羽固定主属性格有撞串，由 #n 后缀消歧）' : '');
  console.log(`[${kind}] 撞串范围: ${t.dupScopes}  撞串对: ${t.pairs}  最深同名组: ${t.worst}${tag}`);
  if (kind === 'finalKey' && t.pairs > 0) fail = true;
  t.samples.slice(0, 3).forEach(s => console.log(`  例: ${s.label}  重叠度=${s.overlap}\n    A: ${s.a}\n    B: ${s.b}`));
}
if (fail) {
  console.log('\n✗ 生效键出现撞串：同格内出现无法消歧的同名方向组，停用状态会联动（详见 docs/散件停用状态持久化口径演进.md §4）。');
  process.exitCode = 1;
} else {
  console.log('\n✓ 生效键零撞串（同格撞串已由 #n 后缀消歧）');
}
