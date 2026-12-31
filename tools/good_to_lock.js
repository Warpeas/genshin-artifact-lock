/* tools/good_to_lock.js —— 离线圣遗物判定器（A 路线：规则包 + 背包扫描 → yas-lock 动作）
 *
 * 用法：
 *   node tools/good_to_lock.js <good.json> [--rules plan-rules.json] [--out-dir DIR]
 *                               [--min-rarity 5] [--unlock] [--dry-run]
 *
 * 输入：
 *   good.json      —— yas-lock / yas 扫描生成的 GOOD 格式背包快照（artifacts 数组）
 *   plan-rules.json —— 本工具网页「② 锁定方案 → 导出规则 JSON」生成
 *
 * 输出：
 *   lock.json      —— yas-lock V2 动作文件，放进 yas-lock 同目录后按 y 执行
 *   verdict.json   —— 逐件判定理由，供人工复核 / 移动端浮窗复用
 *
 * 红线：
 *   lock.json 的 index 是 good.json 中 artifacts 数组的【原始下标】。
 *   禁止先排序 / 过滤 / 编辑 good.json 再运行本工具，否则会锁错圣遗物。
 *   默认只输出 lock_indices（加锁），绝不主动解锁；--unlock 才会输出 unlock_indices。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const DATA_SRC = path.join(ROOT, 'src', 'data.js');

function usage() {
  console.log('用法：node tools/good_to_lock.js <good.json> [--rules plan-rules.json] [--out-dir DIR] [--min-rarity 5] [--unlock] [--dry-run]');
}

/* 参数解析 */
const argv = process.argv.slice(2);
let goodPath = null, rulesPath = null, outDir = null, minRarity = 5, allowUnlock = false, dryRun = false;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--help' || a === '-h') { usage(); process.exit(0); }
  else if (a === '--rules') rulesPath = argv[++i];
  else if (a === '--out-dir') outDir = argv[++i];
  else if (a === '--min-rarity') minRarity = Number(argv[++i]);
  else if (a === '--unlock') allowUnlock = true;
  else if (a === '--dry-run') dryRun = true;
  else if (!a.startsWith('-') && !goodPath) goodPath = a;
  else { console.error('未知参数：' + a); usage(); process.exit(2); }
}
if (!goodPath) { usage(); process.exit(2); }
goodPath = path.resolve(goodPath);
if (!rulesPath) rulesPath = path.join(path.dirname(goodPath), 'plan-rules.json');
rulesPath = path.resolve(rulesPath);
outDir = outDir ? path.resolve(outDir) : path.dirname(goodPath);
if (!Number.isInteger(minRarity) || minRarity < 1 || minRarity > 5) {
  console.error('--min-rarity 必须是 1-5 的整数'); process.exit(2);
}

/* vm 载入 data.js 取字典，不重复维护一份映射 */
const ctx = vm.createContext({});
vm.runInContext(fs.readFileSync(DATA_SRC, 'utf8') +
  '\n;__X={SET_EN,MAIN_STATS,SUB_STATS,SLOTS,APP_VERSION};', ctx);
const { SET_EN, MAIN_STATS, SUB_STATS, SLOTS, APP_VERSION } = ctx.__X;

function goodSetKeyOf(en) {
  return en.replace(/[^A-Za-z0-9\s'-]/g, '').split(/[\s'-]+/).filter(Boolean)
    .map(w => w[0].toUpperCase() + w.slice(1)).join('');
}
const STAT_NAME = Object.fromEntries(SUB_STATS.map(s => [s.id, s.name]));
const MAIN_NAME = Object.fromEntries(SLOTS.flatMap(sd => (MAIN_STATS[sd.id] || []).map(m => [m.id, m.name])));
const SLOT_NAME = Object.fromEntries(SLOTS.map(s => [s.id, s.name]));
const nm = id => STAT_NAME[id] || MAIN_NAME[id] || id;

let good, rules;
try {
  good = JSON.parse(fs.readFileSync(goodPath, 'utf8'));
  rules = JSON.parse(fs.readFileSync(rulesPath, 'utf8'));
} catch (e) {
  console.error('读取输入失败：' + e.message);
  process.exit(1);
}
if (!Array.isArray(good.artifacts)) {
  console.error('good.json 缺少 artifacts 数组'); process.exit(1);
}
if (rules.format !== 'GAL_RULES' || !rules.setPlans) {
  console.error('plan-rules.json 不是 GAL_RULES 格式，请先从网页重新导出'); process.exit(1);
}

/* GOOD key → 项目 id（优先用规则包里的 dict，缺项由 data.js 推导） */
const idToGood = Object.assign({}, rules.dict && rules.dict.stats);
const goodToId = Object.fromEntries(Object.entries(idToGood).map(([id, key]) => [key, id]));
const nameToGood = Object.assign({},
  Object.fromEntries(SET_EN ? Object.entries(SET_EN).map(([zh, en]) => [zh, goodSetKeyOf(en)]) : []),
  (rules.dict && rules.dict.sets) || {});
const goodToName = Object.fromEntries(Object.entries(nameToGood).map(([zh, key]) => [key, zh]));

/* 单方案命中：主词条允许 + ★必需全中 + pool 命中数 ≥ minHit（opt 条件词条不计入） */
function matchCond(art, cond, ctxLabel) {
  const mains = cond.mains;
  if (mains && !Array.isArray(mains) && mains[art.slot] !== null && mains[art.slot] !== undefined) {
    const allowed = mains[art.slot];
    if (allowed.length && !allowed.includes(art.main)) return null;
  }
  const subSet = new Set(art.subs);
  const required = cond.sub ? (cond.sub.required || []) : (cond.required || []);
  const pool = cond.sub ? (cond.sub.pool || []) : (cond.pool || []);
  const minHit = cond.sub ? (cond.sub.minHit || 0) : (cond.minHit || 0);
  const missReq = required.filter(id => !subSet.has(id));
  if (missReq.length) return null;
  const hit = pool.filter(id => subSet.has(id));
  if (minHit > 0 && hit.length < minHit) return null;
  return {
    label: ctxLabel,
    subs: hit.map(nm).join('、') || '不限',
    minHit,
  };
}

/* 散件索引命中：主属性 + 部位匹配，且兼容核心（前 3 条）重合 ≥ 2 条 */
function matchLoose(art, direc) {
  const isFixed = direc.mainId === 'fixed' || direc.mainId === '花 / 羽';
  if (isFixed) {
    if (art.slot !== 'flower' && art.slot !== 'plume') return null;
  } else {
    if (art.main !== direc.mainId) return null;
    if (Array.isArray(direc.slots) && direc.slots.length && !direc.slots.includes(art.slot)) return null;
  }
  // 与 looseBuildDirections 同口径：主属性同名词条不可能同时出现在副词条，先剔除再比重合
  const core = (direc.core || []).slice(0, 3).filter(id => id !== art.main);
  if (!core.length) return null;
  const subSet = new Set(art.subs);
  const hit = core.filter(id => subSet.has(id));
  if (hit.length < Math.min(2, core.length)) return null;
  return {
    name: direc.name || core.map(nm).join(' + '),
    chars: (direc.chars || []).slice(0, 8),
    hit: hit.map(nm),
  };
}

const summary = { total: 0, belowMinRarity: 0, protect: 0, keep_set: 0, keep_rule: 0, loose_value: 0, dissolve: 0 };
const items = [];
const lockIndices = [], unlockIndices = [], validation = [];
const unmappedSets = new Set();

good.artifacts.forEach((a, index) => {
  const setName = goodToName[a.setKey] || a.setKey || '(未知套装)';
  if (!goodToName[a.setKey] && a.setKey) unmappedSets.add(a.setKey);
  const art = {
    index,
    setName,
    slot: a.slotKey || '',
    main: goodToId[a.mainStatKey] || a.mainStatKey || '',
    subs: (a.substats || []).map(s => goodToId[s.key]).filter(Boolean),
    lock: !!a.lock,
    location: a.location || '',
    rarity: a.rarity == null ? 5 : Number(a.rarity),
  };
  summary.total++;

  if (art.rarity < minRarity) {
    summary.belowMinRarity++;
    items.push({ index, set: setName, slot: art.slot, main: nm(art.main),
      subs: art.subs.map(nm), lock: art.lock, verdict: 'ignore', reasons: ['低于 --min-rarity 阈值'] });
    return;
  }

  const reasons = [];
  let verdict = 'dissolve';

  if (art.lock || art.location) {
    verdict = 'protect';
    reasons.push(art.lock ? '已锁定（保护既有决定）' : '已装备（保护在用的圣遗物）');
    if (art.lock) validation.push({ index, locked: true });
  } else {
    const setEntry = rules.setPlans[setName];
    if (setEntry) {
      for (const p of setEntry.plans || []) {
        const m = matchCond(art, p, p.label || p.id);
        if (m) {
          verdict = 'keep_set';
          reasons.push(`命中套装锁定方案「${setName}」：${m.label}（命中 ${m.subs}，至少 ${m.minHit} 条）`);
          break;
        }
      }
    }
    if (verdict === 'dissolve') {
      for (const r of rules.looseRules || []) {
        const rSlot = Array.isArray(r.slot) ? r.slot : (r.slot ? [r.slot] : null);
        if (rSlot && !rSlot.includes(art.slot)) continue;
        if (Array.isArray(r.mains) && r.mains.length && !r.mains.includes(art.main)) continue;
        const m = matchCond(art, r, r.name);
        if (m) {
          verdict = 'keep_rule';
          reasons.push(`命中散件 / 过渡保留规则「${r.name}」（命中 ${m.subs}，至少 ${m.minHit} 条）`);
          break;
        }
      }
    }
    if (verdict === 'dissolve') {
      for (const d of rules.looseIndex || []) {
        const m = matchLoose(art, d);
        if (m) {
          verdict = 'loose_value';
          reasons.push(`散件有需求类型「${m.name}」（重合 ${m.hit.join('、')}）` +
            (m.chars.length ? `，适用：${m.chars.join('、')}` : ''));
          break;
        }
      }
    }
    if (verdict === 'dissolve') {
      reasons.push('未命中套装方案、保留规则与散件需求类型');
    }
  }

  summary[verdict]++;
  items.push({
    index, set: setName, slot: SLOT_NAME[art.slot] || art.slot, main: nm(art.main),
    subs: art.subs.map(nm), lock: art.lock, location: art.location, verdict, reasons,
  });

  if (verdict === 'keep_set' || verdict === 'keep_rule' || verdict === 'loose_value') {
    lockIndices.push(index);
  } else if (verdict === 'dissolve' && art.lock && allowUnlock) {
    unlockIndices.push(index);
  }
});

const lockDoc = {
  version: 2,
  flip_indices: [],
  lock_indices: lockIndices,
  unlock_indices: unlockIndices,
  validation,
};

if (!dryRun) {
  fs.writeFileSync(path.join(outDir, 'lock.json'), JSON.stringify(lockDoc, null, 2), 'utf8');
  fs.writeFileSync(path.join(outDir, 'verdict.json'), JSON.stringify({
    generatedAt: new Date().toISOString(),
    goodFile: path.basename(goodPath),
    rulesFile: path.basename(rulesPath),
    rulesVersion: rules.appVersion || APP_VERSION,
    minRarity,
    allowUnlock,
    summary,
    items,
  }, null, 2), 'utf8');
}

console.log(`判定完成：${summary.total} 件 | 保护 ${summary.protect} | 套装方案保留 ${summary.keep_set} | 保留规则 ${summary.keep_rule} | 散件价值 ${summary.loose_value} | 可分解 ${summary.dissolve} | 忽略(<${minRarity}星) ${summary.belowMinRarity}`);
console.log(`动作：lock ${lockIndices.length} / unlock ${unlockIndices.length} / validation ${validation.length}${allowUnlock ? '' : '（未开 --unlock，不会主动解锁）'}`);
if (unmappedSets.size) {
  console.log('⚠️ 以下 GOOD setKey 未在规则包中映射，相关圣遗物不会被套装方案命中：' + [...unmappedSets].join('、'));
}
console.log('⚠️ lock.json 的 index 依赖 good.json 原始顺序；运行 yas-lock 前不要排序或改动 good.json。');
if (!dryRun) console.log(`输出：${path.join(outDir, 'lock.json')}、${path.join(outDir, 'verdict.json')}`);
