/* ============================================================
 * 原神圣遗物锁定方案生成器 —— 逻辑层
 * ============================================================ */
'use strict';

const STORE_KEY = 'genshin_artifact_lock_v1';

/* 权重常量 */
const W_PRIORITY   = { main: 1.0, alt: 0.55 };   // 主推 / 备选配装
const W_SET_COUNT  = { 1: 1.0, 2: 0.8 };         // 4件套 / 2+2
const W_PICK       = 2;                          // 2+2 需要从候选池里任选两套

/* ============================================================
 * 配装形态（build 的 sets = 候选池）
 *   · 单套                → 4 件套（need 缺省 4）
 *   · 多套                → 二件套散搭 2+2：从池里任选两套（各穿 2 件，不重复同一套）
 *   · 显式 need: 4        → 四件套「池内任选其中一套」穿满 4 件
 * 选择权归用户，工具只把「池内每套」的该套装词条需求都落到锁定方案里。
 * ============================================================ */
function buildPool(b) { return ((b && b.sets) || []).filter(Boolean); }
function buildNeed(b) {
  const p = buildPool(b);
  if (!p.length) return 4;
  if (b && (b.need === 2 || b.need === 4)) return b.need;   // 数据显式标注优先
  return p.length >= 2 ? 2 : 4;
}
// 从候选池里要挑几套：2+2 挑 2 套，四件套二选一挑 1 套
function buildPickCount(b) { return buildNeed(b) === 2 ? W_PICK : 1; }
// 每套分摊权重：候选越多、单套越「非必选」，按 池宽 / 所需套数 折减
function buildSetWeight(b) {
  const p = buildPool(b);
  const n = p.length;
  if (!n) return 0;
  return (W_SET_COUNT[buildNeed(b)] || 1) * (Math.min(buildPickCount(b), n) / n);
}
// 展示：单套「A」；正好够挑「A + B」；候选多于所需「A / B / C（任选2套）」
/* ⚠️ 「（任选N套）」是 JS 拼接出来的动态文案，不在 applyI18n 的 data-en 覆盖范围，
 *    必须走 t() 才能在英文态翻译（词典键= 完整串）。*/
function buildSetsLabel(b, short) {
  const p = buildPool(b).map(short ? setShortName : setName);
  if (!p.length) return '';
  const k = buildPickCount(b);
  if (p.length <= k) return p.join(' + ');
  return p.join(' / ') + (k === W_PICK ? t('（任选2套）') : t('（任选1套）'));
}
/* 角色卡套装名（HTML）：多套任选名里的「 / 」用不换行空格绑在前一个名字之后 ——
 * 断行点只留在斜杠之后，避免窄屏折行时斜杠落到行首（破形）。
 * 「 + 」（2+2 组合）不绑：与内置行为一致，且「+」不属于中文行首禁则的标点；
 * 长多套名走 .nfull 的 overflow-wrap:anywhere，绑了也拦不住（实测反而把「+」顶到行首）。
 * 与 styles.css 的 .cc-bp ④ 是一条规则，改一边务必改另一边。 */
function cardSetNameHtml(s) {
  return esc(s).replace(/ \/ /g, '&nbsp;/ ');
}
/* 某套装在锁定方案里的【件数需求】备注（导出清单 / CSV 用）：
 * 件数跟在【套装（圣遗物）名之后】分两栏 —— 「4 件套：…　｜　2 件套：…」，
 * 与方案卡片里的分栏（.gp-boardrow / pieceBoardHTML）同措辞；没有 2 件套需求角色时只写 4 件套一栏。
 * 件数需求是【套装级】信息，所以整段附在套装标题后；【角色名标签里不再写件数】。
 * 传了 bucket（该套装的方案桶）就直接查桶，保证与页面 / 方案文本口径完全一致。 */
function setFormNote(name, bucket = null) {
  let cols;
  if (bucket) {
    cols = pieceColsOf(bucket, (state.characters || []).filter(c => c.enabled).map(c => c.name));
  } else {
    /* 没有桶时按配装池现场推导：单套配装 = 4 件套；need = 2 的候选池 = 2 件套 */
    const rows = [];
    (state.characters || []).forEach(c => {
      if (!c.enabled) return;
      (c.builds || []).forEach(b => {
        if (!buildPool(b).includes(name)) return;
        rows.push({ name: c.name, k: buildNeed(b) === 2 ? 'two' : 'four' });
      });
    });
    cols = pieceColsSplit(rows);
  }
  const txt = pieceColsText(cols);
  return txt ? '（' + txt + '）' : '';
}
const TIER_KEEP    = 0.8;                        // ≥ 视为必留
const TIER_TRANS   = 0.4;                        // ≥ 视为过渡
const KEEP_MAX     = 4;

/* 可互换主要属性组：同一角色在这些词条里只需 1 件（掉到哪个用哪个） */
const SWAP_GROUPS = {
  circlet: [{ a: 'cr', b: 'cd' }],
};

let state = null;
let pendingMigrate = null;   // load() 若从旧存档回填了数据，init 里据此回写本地存储
let pendingLegacyBkey = false; // load() 读到前 bkey 时代的老存档：才需要用套装组合兜底补 bkey
const SUB_EPOCH = 2;         // 追加属性预设重要度版本；递增即把精炼后的预设同步给旧存档
const META_EPOCH = 1;        // 国度 / 定位版本；递增即把修正后的归属同步给旧存档（只做一次，之后用户改的不动）
const CANON_EPOCH = 1;       // 内容指纹(canonBuild)格式版本；递增即按新格式重锚 fcanon，避免旧锚点与新格式不兼容导致「自动跟随出厂」失效
const SET_ORDER_EPOCH = 1;   // 内置套装顺序对齐图鉴版本；递增即把老存档里错位的内置套装一次性按 SETS 图鉴位次重排（只做一次，之后用户手调的顺序不动）
let ui = {
  elem: 'all', region: 'all', role: 'all',
  search: '', onlyEnabled: false,
  planSet: 'all', planSlot: 'all', buildIdx: 0,
};
/* 当前是否有任一筛选条件生效（用于「批量」作用域提示与筛选计数显示） */
function charsFiltering() {
  return !!(ui.search.trim() || ui.elem !== 'all' || ui.region !== 'all' ||
            ui.role !== 'all' || ui.onlyEnabled);
}

/* 把「追加属性 / 主要属性」项统一归一为 id 字符串：
 *   对象 {id} / {stat} / {id,w} → 取 id 或 stat；其余原样返回。
 *   防止旧存档 / 异常数据把对象当 id 传入，渲染出 [object Object]。 */
function statIdOf(x) {
  if (x == null) return '';
  if (typeof x === 'object') return x.id != null ? x.id : (x.stat != null ? x.stat : '');
  return x;
}
let editing = null;      // 正在编辑的角色副本
let editingIsNew = false;

/* ============================================================
 * 出厂（内置）数据缓存与「是否改动过」判定
 * ------------------------------------------------------------
 * 出厂缓存只算一次（112 个角色深拷贝不便宜），且**取用方必须自己深拷贝**，
 * 绝不能直接把缓存里的对象挂到 state 上，否则改的就是缓存。
 * ============================================================ */
let _defaultCharsCache = null;
function defaultCharacters() {
  if (!_defaultCharsCache) _defaultCharsCache = buildDefaultCharacters();
  return _defaultCharsCache;
}
/* 原始数据（可写）：调用方拿到的是副本，改它不会影响缓存 */
function freshDefaultCharacters() {
  return defaultCharacters().map(c => JSON.parse(JSON.stringify(c)));
}
/* 按出厂名取（出厂名唯一，实测 112 个无重复） */
function defaultCharByName(name) {
  if (!name) return null;
  return defaultCharacters().find(c => c.name === name) || null;
}

/* 一个角色的出厂版本：优先用 skey（改名后仍准），否则退回当前名字 */
function factoryCharOf(c) {
  if (!c || c.custom) return null;
  return defaultCharByName(c.skey || c.name);
}

/* 配装组「内容」指纹：固定字段顺序的数组，规避 key 顺序差异
 * 排除 rank（由下标派生，改内容必然改下标，重复计入没意义）、bkey（标识而非内容）
 * 以及 priority（主推单独判定 —— 只改主推不该让「整组还原」按钮冒出来）。
 * 另排除 roles：定位已改为「由套装派生」，不再参与内容比较 —— 否则定位词表的
 * 增删会凭空让所有老存档标成「已修改」、也会让「整组还原」漏配出厂组。 */
function canonBuild(b) {
  if (!b) return '[]';
  const mains = ['sands', 'goblet', 'circlet'].map(slot =>
    ((b.main && b.main[slot]) || []).map(m => [statIdOf(m && m.stat), m && m.op === '=' ? '=' : '>']));
  const subs = (b.subs || []).map(s => {
    const id = typeof s === 'object' ? (s.id != null ? s.id : s.stat) : s;
    const req = (s && s.req) ? '1' : '0';
    const op = (s && s.op === '=') ? '=' : '>';
    const opt = (s && s.opt) ? '1' : '0';
    const note = (s && s.opt && s.optNote) ? String(s.optNote) : '';
    return [id, req, op, opt, note];
  });
  return JSON.stringify({
    sets: (b.sets || []).filter(Boolean),
    // 注意：形态标注 need 不进指纹 —— 它只是「候选池怎么用」的说明，
    // 进指纹会让老存档（无 need）对上新数据（有 need）时误报「已修改」。
    mains, subs,
  });
}
/* 草稿脏检查指纹：内容 + 主推 + 形态。
 * need 不在 canonBuild 里（老存档兼容），但用户改了它也必须触发「未保存的修改」。 */
function canonBuildPrio(b) {
  const need = b && (b.need === 2 || b.need === 4) ? b.need : null;
  return JSON.stringify([canonBuild(b), b && b.priority === 'alt' ? 'alt' : 'main', need]);
}
/* 角色基础信息指纹：名称 / 归属 / 定位 / 备注 / 来源（不含配装与启用状态） */
function charMetaCanon(c) {
  return JSON.stringify({
    name: c.name, element: c.element, region: c.region,
    roles: (c.roles || []).slice(),
    note: c.note || '', src: (c.src || []).map(s => [s.url, s.title || '']),
  });
}

/* 出厂配装组「内容 canon → 该组」的索引。
 * 只在「老存档缺 bkey 且套装组合有歧义」时用（罕见路径），所以不缓存 ——
 * 缓存会让出厂数据一旦变动就留下陈旧索引。 */
function factoryCanon(d) {
  const m = new Map();
  (d.builds || []).forEach(b => { if (b.bkey) m.set(canonBuild(b), b); });
  return m;
}

/* 老存档迁移专用：按套装组合 / 内容兜底猜测身份。
 * 只在 backfillBkeys() 和 canon epoch 迁移里用；判定「已修改 / 整组还原 / 自动跟随」
 * 一律走下面的严格版，避免用户新增的配装组因为套装组合相同被误认成内置组。 */
function factoryBuildLoose(c, b) {
  const d = factoryCharOf(c);
  if (!d) return null;
  if (b && b.bkey) {
    const hit = (d.builds || []).find(x => x.bkey === b.bkey);
    return hit || null;
  }
  if (!b) return null;
  const sig = (b.sets || []).filter(Boolean).join('+');
  if (sig) {
    const hits = (d.builds || []).filter(x => (x.sets || []).filter(Boolean).join('+') === sig);
    if (hits.length === 1) return hits[0];
  }
  // 再退一步：按内容精确匹配（内容仍是出厂原样时才能命中）
  return factoryCanon(d).get(canonBuild(b)) || null;
}
/* 某一组配装对应的出厂版本：只认 bkey。
 * 没有 bkey 或 bkey 已不在当前出厂数据里 → 视为自定义组（null）。
 * 不再用套装组合猜身份：那会把用户自己新增的组误判成内置组。 */
function factoryBuildOf(c, b) {
  if (!b || b.own || !b.bkey) return null;
  const d = factoryCharOf(c);
  if (!d) return null;
  return (d.builds || []).find(x => x.bkey === b.bkey) || null;
}
/* need（2+2 / 四件套任选）不在 canonBuild 里 —— 老存档没有这个字段，
 * 放进指纹会把「内置数据升级」误报成「用户改过」。这里只在存档自己写了值时才比较：
 * 当前为 null（老存档 / 未标注）→ 不参与；否则与出厂值比较。
 * 这样用户手动改形态会被标为「已修改」，老存档对上新数据也不会凭空冒徽标。 */
function needModified(b, f) {
  const cur = b && (b.need === 2 || b.need === 4) ? b.need : null;
  if (cur == null) return false;
  const fac = f && (f.need === 2 || f.need === 4) ? f.need : null;
  return cur !== fac;
}
function buildContentDiff(f, b) {
  return canonBuild(f) !== canonBuild(b) || needModified(b, f);
}
/* 这一组的「内容」是否和出厂不一样（无出厂对应 → 自定义组，不算「已修改」）
 * 只看套装 + 词条 + 形态，主推单独由 priorityModified 判定 */
function buildModified(c, b) {
  const f = factoryBuildOf(c, b);
  if (!f) return false;
  return buildContentDiff(f, b);
}
/* 删除出厂配装组时留一个墓碑：之后角色卡才能区分「用户删了一组」和
 * 「仓库新加了一组」——后者不该把没动过的角色标成已修改。 */
function markRemovedBuild(c, b) {
  if (!c || !b || b.own || !b.bkey) return;
  const d = factoryCharOf(c);
  if (!d || !(d.builds || []).some(x => x.bkey === b.bkey)) return;
  const list = Array.isArray(c.removedBkeys) ? c.removedBkeys : (c.removedBkeys = []);
  if (!list.includes(b.bkey)) list.push(b.bkey);
}
/* 配装内容是否与出厂不同：按 bkey 配对，不按下标 —— 交换顺序不算改动；
 * 删除组由 removedBkeys 记录；出厂新增、用户从没拥有过的组不参与比较。
 * 无 bkey（自定义组）/ bkey 已不在出厂 → 视为与内置不同。 */
function buildsContentModified(c) {
  const d = factoryCharOf(c);
  if (!d) return false;
  const fac = new Map((d.builds || []).filter(b => b.bkey).map(b => [b.bkey, b]));
  const present = new Set();
  for (const b of (c.builds || [])) {
    if (b.own || !b.bkey || !fac.has(b.bkey)) return true;
    present.add(b.bkey);
    if (buildContentDiff(fac.get(b.bkey), b)) return true;
  }
  return (c.removedBkeys || []).some(k => fac.has(k) && !present.has(k));
}
/* 角色内「主推排布」是否和出厂不一样（谁主推、谁备选）。
 * 按 bkey 认组，不按下标 —— 自定义组 / 单纯换顺序都不该弹出「重置顺序」。 */
function priorityModified(c) {
  const d = factoryCharOf(c);
  if (!d || !d.builds || !d.builds.length) return false;
  const fac = new Map((d.builds || []).filter(b => b.bkey).map(b => [b.bkey, b]));
  return (c.builds || []).some(b => {
    const f = b && !b.own && b.bkey ? fac.get(b.bkey) : null;
    return !!f && (b.priority === 'main') !== (f.priority === 'main');
  });
}
/* 只还原主推排布（不动任何内容）：出厂主推那组设回 main，其余（含自定义组）alt */
function restorePriority(c) {
  const d = factoryCharOf(c);
  if (!d || !d.builds || !d.builds.length) return false;
  let hasMain = false;
  (c.builds || []).forEach(b => {
    const f = factoryBuildOf(c, b);
    const wantMain = !!(f && f.priority === 'main');
    b.priority = wantMain ? 'main' : 'alt';
    if (wantMain) hasMain = true;
  });
  // 出厂主推组被删 / 当前只有自定义组时，保证仍然有且仅有一个主推
  if (!hasMain) c.builds[0].priority = 'main';
  let seen = false;
  c.builds.forEach(b => {
    if (b.priority === 'main') { if (seen) b.priority = 'alt'; else seen = true; }
  });
  return true;
}
/* 整个角色是否和出厂不一样（含主推排布）。用于判断「还原内置」是否可用。 */
function charModified(c) {
  const d = factoryCharOf(c);
  if (!d) return false;
  return charMetaCanon(c) !== charMetaCanon(d) ||
    buildsContentModified(c) || priorityModified(c);
}
/* 角色内「内容」是否和出厂不一样（只比名称/归属/定位/备注/来源/配装内容，
 * 主推排布单独算）。用于角色卡「已修改」徽标：只反映词条内容改动，
 * 不把「只改了主推顺序」误标成已修改（顺序改动在角色卡上不提示，编辑界面才有「重置顺序」）。 */
function charContentModified(c) {
  const d = factoryCharOf(c);
  if (!d) return false;
  return charMetaCanon(c) !== charMetaCanon(d) || buildsContentModified(c);
}
/* 有没有值得还原的东西：用户改过，或者出厂里有这一角色还没用上的配装组 */
function charCanRestore(c) {
  const d = factoryCharOf(c);
  if (!d) return false;
  if (charModified(c)) return true;
  const used = new Set((c.builds || []).map(b => b.bkey).filter(Boolean));
  return (d.builds || []).some(b => b.bkey && !used.has(b.bkey));
}
/* 出厂里、当前角色没有用到的配装组（「从预置添加」的下拉项） */
function factoryPresetOptions(c) {
  const d = factoryCharOf(c);
  if (!d) return [];
  const used = new Set((c.builds || []).map(b => b.bkey).filter(Boolean));
  return (d.builds || []).filter(b => b.bkey && !used.has(b.bkey));
}
/* 出厂配装组的可用副本：深拷贝 + 过一遍归一化（出厂 main 项不带 op 等字段，
 * 不归一化的话还原出来的组与「全新安装」的存档长不一致） */
function factoryBuildCopy(f, c) {
  if (!f) return null;
  const b = normalizeBuild(JSON.parse(JSON.stringify(f)), c || {});
  b.bkey = f.bkey;
  delete b.own;               // 出厂副本恢复内置身份
  b.fcanon = canonBuild(b);   // 记下锚点：之后内容一旦被改，就不再自动跟随出厂
  return b;
}

/* 整组还原：套装 + 词条 + 主推全部回到出厂原样，再修正「有且仅有一个主推」 */
function restoreBuild(c, i) {
  const b = c.builds[i];
  const f = factoryBuildOf(c, b);
  if (!f) return false;
  const copy = factoryBuildCopy(f, c);
  copy.priority = f.priority === 'main' ? 'main' : 'alt';
  c.builds[i] = copy;
  // 主推唯一：优先保留这一组的主推身份，否则取下标最小的
  let mainIdx = c.builds.findIndex(x => x.priority === 'main');
  if (mainIdx < 0) mainIdx = 0;
  c.builds.forEach((x, j) => { x.priority = j === mainIdx ? 'main' : 'alt'; });
  return true;
}
/* 整角色还原：名字 / 元素 / 国度 / 定位 / 备注 / 来源 / 全部配装，再补回 skey */
function restoreChar(c) {
  const d = factoryCharOf(c);
  if (!d) return false;
  const skey = c.skey || d.name;
  const keepEnabled = c.enabled;
  const copy = JSON.parse(JSON.stringify(d));
  copy.builds = (d.builds || []).map(b => factoryBuildCopy(b, copy));
  copy.skey = skey;
  copy.enabled = keepEnabled;
  Object.keys(c).forEach(k => { delete c[k]; });
  Object.assign(c, copy);
  return true;
}

/* 后台（仓库）更新内置数据后，让「用户没动过」的配装组自动跟上新版出厂。
 * 判定：内容指纹 == 上次同步时的指纹（fcanon）→ 用户确实没改过 → 用新出厂覆盖。
 * 主推是用户偏好，即使内容跟随也保留不动（主推归「还原主推」管）。
 * 老存档没有 fcanon 时，若内容恰好等于出厂就补上锚点，从这一版开始具备跟随能力。 */
function syncFactoryUpdates() {
  let n = 0;
  state.characters.forEach(c => {
    if (c.custom) return;
    (c.builds || []).forEach(b => {
      const f = factoryBuildOf(c, b);
      if (!f) return;
      const cur = canonBuild(b), fac = canonBuild(f);
      if (b.fcanon == null) { if (cur === fac) b.fcanon = cur; return; }
      if (cur !== b.fcanon) return;      // 用户改过 → 一律不动
      if (cur === fac) return;           // 已经是最新出厂
      const copy = factoryBuildCopy(f, c);
      const manualRules = b.subRules && b.subRules.source === 'manual' ? b.subRules : null;
      b.sets = copy.sets; b.main = copy.main; b.subs = copy.subs;
      b.subRules = manualRules || copy.subRules;
      b.fcanon = canonBuild(b);
      n++;
    });
  });
  return n;
}

/* 修复 bkey 漂移：bkey 是「角色名#序号」，仓库在配装列表中间插入 / 重排一组后，
 * 老存档的 #n 会指向另一组。fcanon 记录的是上次同步时的出厂内容，用它反查
 * 当前出厂组最可靠：能唯一命中就重绑，避免「已修改 / 整组还原 / 自动跟随」拿错基线。
 * 只在唯一命中时改；出厂内容也变过的组无法判断，保持原样。 */
function repairBkeysByFcanon() {
  let n = 0;
  state.characters.forEach(c => {
    if (c.custom) return;
    const d = factoryCharOf(c);
    if (!d) return;
    const list = d.builds || [];
    const byKey = new Map(list.filter(b => b.bkey).map(b => [b.bkey, b]));
    const builds = c.builds || [];
    // 先算出「按内容锚点应该指向哪一组」，再整套应用 ——
    // 逐组立刻改会撞上「目标 bkey 还被另一组占着」的换位场景。
    const desired = builds.map(b => {
      if (b.own) return '';                              // 自建组不认领出厂身份
      if (!b.bkey && !b.fcanon) return b.bkey || '';
      const cur = b.bkey ? byKey.get(b.bkey) : null;
      if (cur && canonBuild(cur) === b.fcanon) return b.bkey;   // 身份和内容都对得上
      const hits = b.fcanon ? list.filter(x => x.bkey && canonBuild(x) === b.fcanon) : [];
      return hits.length === 1 ? hits[0].bkey : (b.bkey || '');
    });
    // 目标身份必须互不重复，否则宁可不改，避免两组认成同一出厂组
    const seen = new Set();
    let dup = false;
    desired.forEach(k => {
      if (!k) return;
      if (seen.has(k)) dup = true; else seen.add(k);
    });
    if (dup) return;
    builds.forEach((b, i) => {
      if (desired[i] && b.bkey !== desired[i]) { b.bkey = desired[i]; n++; }
    });
  });
  return n;
}

/* 前 bkey 时代的老存档兜底：给缺 bkey 的出厂组补上指纹。
 * 只写 bkey、不要求内容相同 —— 否则「改过内容 → 还原这一组」就没落点了。
 * 匹配不上（多义 / 空套装）的不写，降级为自定义组。
 * ⚠️ 只在 pendingLegacyBkey 为真时运行：bkey 时代之后的存档里，
 * 仍缺 bkey 的组是用户自建组，不能再按套装组合去猜（会把自定义误判成内置）。 */
function backfillBkeys() {
  if (!pendingLegacyBkey) return 0;
  let n = 0;
  state.characters.forEach(c => {
    if (c.custom) return;
    (c.builds || []).forEach(b => {
      if (b.bkey || b.own) return;
      const f = factoryBuildLoose(c, b);
      if (f) { b.bkey = f.bkey; n++; }
    });
  });
  return n;
}

/* ============================================================
 * 存储
 * ============================================================ */
/* 把旧存档与内置默认对齐，解决「旧版本存档覆盖了带 src 的新默认数据，
   导致卡片/编辑抽屉看不到攻略链接」的问题：
   1) 若某内置角色的存档里没有来源、但内置默认有，则回填来源链接；
   2) 把内置默认里、存档没有的新角色补进来（按名字去重）。
   回填仅在首次迁移时执行（用 _srcMigrated 标记），不覆盖用户之后手动清空/自定义。 */
function migrateFromDefaults(o) {
  const defs = defaultCharacters();
  const byName = {};
  defs.forEach(d => { byName[d.name] = d; });
  // 存档是否已经历过 bkey 时代（backfill 曾在每次加载时跑过）。
  // 之后的存档里仍缺 bkey 的组 = 当时就没能认领出厂身份，应视为自建组；
  // 有 fcanon 的组留给 repairBkeysByFcanon 按内容锚点认领。
  // ⚠️ _canonEpoch 和 bkey 由同一版本引入，这里拿它当代理标记；
  //    若以后单独 bump CANON_EPOCH，要改成独立的 _bkeyEpoch，否则会重跑兜底补写。
  const hadCanonEpoch = o._canonEpoch === CANON_EPOCH;
  pendingLegacyBkey = !hadCanonEpoch;
  if (!o._srcMigrated) {
    (o.characters || []).forEach(c => {
      if (c.custom) return;
      const d = byName[c.name];
      if (!d) return;
      const savedSrc = normSrcList(c.src);
      if (!savedSrc.length && Array.isArray(d.src) && d.src.length) {
        c.src = d.src.slice();
      }
    });
    o._srcMigrated = true;
  }
  // 同步精炼后的追加属性预设重要度（epoch 防循环）：仅刷新「词条集合未改」的内置角色，
  // 不覆盖用户自定义增删过的词条；双暴等真正同等重要的词条在此标为 '=' 同权
  const subBy = {};
  RAW_CHARS.forEach(([name, , sp]) => { subBy[name] = sp; });
  if (o._subEpoch !== SUB_EPOCH) {
    (o.characters || []).forEach(c => {
      if (c.custom) return;
      const sp = subBy[c.name];
      if (!sp || !SUB_PRESETS[sp]) return;
      const preset = toSubs(SUB_PRESETS[sp]);
      const presetIds = preset.map(s => s.id).sort().join(',');
      (c.builds || []).forEach(b => {
        const hasExplicitRules = b.subRules &&
          (b.subRules.source === 'manual' || b.subRules.source === 'heuristic');
        if (hasExplicitRules) return;
        if (!Array.isArray(b.subs) || !b.subs.length) { b.subs = JSON.parse(JSON.stringify(preset)); return; }
        const curIds = b.subs.map(s => s.id).sort().join(',');
        if (curIds === presetIds) b.subs = JSON.parse(JSON.stringify(preset));  // 集合未改→刷新排序/算子
      });
    });
    o._subEpoch = SUB_EPOCH;
  }
  // 国度 / 定位在旧版里可能填错了（如烟绯被归到蒙德、绫人被归到璃月）：
  // 升级到新版时把出厂角色的归属一次性同步过来，避免老存档一直带着错误数据、
  // 还被误判成「已修改」。只同步一次，之后用户自己改的归属不再覆盖。
  if (o._metaEpoch !== META_EPOCH) {
    (o.characters || []).forEach(c => {
      if (c.custom) return;
      const d = byName[c.name];
      if (!d) return;
      c.region = d.region;
      c.roles = d.roles.slice();
    });
    o._metaEpoch = META_EPOCH;
  }
  /* 内容指纹格式升级：canonBuild 现在把「条件词条(opt) + 理由(optNote)」也纳入指纹，
   * 旧存档里的 fcanon 锚点仍是旧格式（缺这两个字段），与新 canonBuild 永远不相等，
   * 会让 syncFactoryUpdates 把所有「用户没动过」的组误判成「用户改过」→ 永远不再自动跟随出厂。
   * 这里按新格式重锚：仅对「当前内容仍等于出厂」的组重设 fcanon（= 新出厂指纹），恢复自动跟随；
   * 用户真改过的组保持旧锚点不动 —— 仍被判定为「用户改过」，符合「不覆盖用户改动」的语义。
   * 幂等：只在首次（_canonEpoch 不匹配）执行一次。 */
  if (o._canonEpoch !== CANON_EPOCH) {
    (o.characters || []).forEach(c => {
      if (c.custom) return;
      (c.builds || []).forEach(b => {
        const f = factoryBuildLoose(c, b);
        if (!f) return;
        const cur = canonBuild(b), fac = canonBuild(f);
        if (cur === fac) b.fcanon = fac;   // 未改动 → 用新格式锚定，恢复自动跟随
      });
    });
    o._canonEpoch = CANON_EPOCH;
  }
  // bkey 时代之后仍缺 bkey、且没有内容锚点的组：标记为自建组，避免以后
  // 每次加载都被 backfill 按套装组合重新认领，把用户自己的配装误判成内置组。
  if (hadCanonEpoch) {
    (o.characters || []).forEach(c => {
      if (c.custom) return;
      (c.builds || []).forEach(b => { if (!b.bkey && !b.own && !b.fcanon) b.own = true; });
    });
  }
  // 套装改名 / 订正（图鉴核对后内置库改了名，老存档的引用要跟着换）：
  // 只改内置套装与其引用，天然幂等 —— 改完之后旧名已不存在，再跑一次也不会重复。
  if (typeof SET_RENAME === 'object') {
    const rn = n => (SET_RENAME[n] || n);
    (o.sets || []).forEach(s => { s.name = rn(s.name); });
    // 同一个新名可能既来自旧存档、又被自动补全，去重（保留第一条）
    if (Array.isArray(o.sets)) {
      const seen = new Set();
      o.sets = o.sets.filter(s => (seen.has(s.name) ? false : (seen.add(s.name), true)));
    }
    (o.characters || []).forEach(c => {
      (c.builds || []).forEach(b => {
        if (Array.isArray(b.sets)) b.sets = b.sets.map(rn);
      });
    });
    if (o.planCfg && typeof o.planCfg === 'object') {
      Object.keys(o.planCfg).forEach(k => {
        if (SET_RENAME[k]) { o.planCfg[SET_RENAME[k]] = o.planCfg[k]; delete o.planCfg[k]; }
      });
    }
  }
  /* 内置套装顺序对齐图鉴（一次性）：老存档里新版本加入的内置套装是追加在末尾的，
   * 方案页「图鉴」排序跟着错位。按 SETS 的图鉴位次把内置套装重排回原槽位，
   * 自定义套装的位置不动；之后用户在套装管理里手调的顺序不再覆盖。 */
  if (o._setOrderEpoch !== SET_ORDER_EPOCH) {
    if (Array.isArray(o.sets) && o.sets.length) {
      const slots = [];
      const builtins = [];
      o.sets.forEach((s, i) => {
        if (s && s.builtin) { slots.push(i); builtins.push(s); }
      });
      builtins.sort((a, b) => setCatalogRank(a) - setCatalogRank(b));
      slots.forEach((idx, k) => { o.sets[idx] = builtins[k]; });
    }
    o._setOrderEpoch = SET_ORDER_EPOCH;
  }
  // 补齐存档缺失的内置新角色（天然幂等：已存在则不重复添加）
  defs.forEach(d => {
    if (!o.characters.some(c => c.name === d.name)) {
      o.characters.push(JSON.parse(JSON.stringify(d)));
    }
  });
  return o;
}

function load() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const o = JSON.parse(raw);
      if (o && Array.isArray(o.characters) && o.characters.length) {
        const migrated = migrateFromDefaults(o);
        pendingMigrate = migrated;   // 让 init 在渲染后回写，把迁移固化到本地存储
        return normalize(migrated);
      }
    }
  } catch (e) { console.warn('读取本地数据失败', e); }
  // 全新出厂：直接把 epoch 打上。否则存档里没有 _subEpoch，
  // 下次加载会被当成「旧存档」触发预设刷新，把用户只调了顺序的改动冲掉
  return normalize({ characters: freshDefaultCharacters(), sets: defaultSets(), planCfg: {},
                     _subEpoch: SUB_EPOCH, _metaEpoch: META_EPOCH, _srcMigrated: true,
                     _setOrderEpoch: SET_ORDER_EPOCH });
}

/* 默认套装列表（内置套装 + 空自定义列表）。
 * pos2 / pos4 是该套 2 / 4 件套效果对应的「大类」，pos2kw / pos4kw 是对应的「关键词」，
 * 两者合成配装定位（见 deriveBuildTags）。 */
function defaultSets() {
  return SETS.map(s => ({
    skey: s.name, name: s.name, bonus: s.bonus, bonus4: s.bonus4 || '',
    pos2: (s.pos2 || []).slice(), pos2kw: (s.pos2kw || []).slice(),
    pos4: (s.pos4 || []).slice(), pos4kw: (s.pos4kw || []).slice(),
    builtin: true, hidden: false,
  }));
}
/* 图鉴位次：内置套装在 SETS 里的声明顺序（= 米游社观测枢圣遗物图鉴顺序，新版本在最前）。
 * 自定义套装不在 SETS 里 → Infinity（排在内置之后）。 */
const SET_CATALOG_RANK = new Map(SETS.map((s, i) => [s.name, i]));
function setCatalogRank(s) {
  const i = SET_CATALOG_RANK.get(s && (s.skey || s.name));
  return i === undefined ? Infinity : i;
}
/* 补进缺失的内置套装时按图鉴位次插回原位（不能 push 到末尾，否则方案页「图鉴」顺序错位）：
 * 插在第一个图鉴位次更靠后的内置套装之前；没有就排在最后一个内置套装之后。 */
function insertBuiltinByCatalog(list, rec) {
  const rank = setCatalogRank(rec);
  let pos = -1;
  for (let i = 0; i < list.length; i++) {
    if (list[i].builtin && setCatalogRank(list[i]) > rank) { pos = i; break; }
  }
  if (pos < 0) {
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].builtin) { pos = i + 1; break; }
    }
    if (pos < 0) pos = list.length;
  }
  list.splice(pos, 0, rec);
}

function sameJson(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
function userBackup() {
  const customCharacters = [];
  const characterOverrides = [];
  const characterPrefs = [];
  state.characters.forEach(c => {
    const key = c.skey || c.id;
    characterPrefs.push({ key, enabled: !!c.enabled });
    if (c.custom) {
      customCharacters.push(JSON.parse(JSON.stringify(c)));
      return;
    }
    const factory = factoryCharOf(c);
    if (!factory) return;
    const patch = {};
    ['name', 'element', 'region', 'roles', 'note', 'src', 'builds', 'removedBkeys'].forEach(k => {
      if (!sameJson(c[k], factory[k])) patch[k] = JSON.parse(JSON.stringify(c[k]));
    });
    if (Object.keys(patch).length) characterOverrides.push({ key, patch });
  });
  const customSets = state.sets.filter(s => !s.builtin).map(s => JSON.parse(JSON.stringify(s)));
  const setOverrides = state.sets.filter(s => s.builtin && s.skey).map(s => {
    const factory = SETS.find(x => x.name === s.skey);
    if (!factory) return null;
    const patch = {};
    ['name', 'bonus', 'bonus4', 'hidden', 'pos2', 'pos2kw', 'pos4', 'pos4kw'].forEach(k => {
      const baseline = k === 'hidden' ? false : (factory[k] || '');
      if (!sameJson(s[k], baseline)) patch[k] = JSON.parse(JSON.stringify(s[k]));
    });
    return Object.keys(patch).length ? { key: s.skey, patch } : null;
  }).filter(Boolean);
  return {
    format: 'genshin-artifact-lock-user-data', version: 1,
    customCharacters, characterOverrides, characterPrefs,
    customSets, setOverrides,
    setShort: state.setShort || { zh: {}, en: {} },
    planCfg: state.planCfg || {},
    looseMerge: state.looseMerge || {},
    looseOff: state.looseOff || {},
    keepRules: {
      enabled: (state.keepRules && state.keepRules.enabled) || [],
      custom: (state.keepRules && state.keepRules.custom) || [],
      overrides: (state.keepRules && state.keepRules.overrides) || {},
    },
    lang: state.lang, sortPref: state.sortPref,
  };
}
function restoreUserBackup(data) {
  if (!data || data.format !== 'genshin-artifact-lock-user-data') throw new Error('不是用户数据备份');
  (data.characterOverrides || []).forEach(item => {
    const c = state.characters.find(x => (x.skey || x.id) === item.key);
    if (c && item.patch) Object.assign(c, JSON.parse(JSON.stringify(item.patch)));
  });
  (data.customCharacters || []).forEach(raw => {
    const copy = JSON.parse(JSON.stringify(raw));
    copy.custom = true;
    const i = state.characters.findIndex(c => c.id === copy.id || (c.custom && c.name === copy.name));
    if (i >= 0) state.characters[i] = copy; else state.characters.push(copy);
  });
  (data.setOverrides || []).forEach(item => {
    const s = state.sets.find(x => x.builtin && x.skey === item.key);
    if (s && item.patch) Object.assign(s, JSON.parse(JSON.stringify(item.patch)));
  });
  state.setShort = normalizeSetShort(data.setShort);
  syncSetShorts();
  (data.customSets || []).forEach(raw => {
    const copy = JSON.parse(JSON.stringify(raw));
    copy.builtin = false;
    const i = state.sets.findIndex(s => !s.builtin && s.name === copy.name);
    if (i >= 0) state.sets[i] = copy; else state.sets.push(copy);
  });
  if (Array.isArray(data.characterPrefs)) data.characterPrefs.forEach(p => {
    const c = state.characters.find(x => (x.skey || x.id) === p.key);
    if (!c) return;
    c.enabled = !!p.enabled;
  });
  state.planCfg = data.planCfg || {};
  state.looseMerge = data.looseMerge || {};
  state.looseOff = normalizeLooseOff(data.looseOff || {});
  state.keepRules = normalizeKeepRules(data.keepRules || {});
  state.lang = normalizeLang(data.lang);
  state.sortPref = normalizeSortPref(data.sortPref);
  state = normalize(state);
}

/* ---------- 列表排序：排序依据 + 正序 / 倒序 ----------
 * 两档排序依据（只有套装列表有）：
 *   catalog   图鉴顺序 = 套装库顺序，也就是米游社图鉴的排列，稳定不跳动
 *   recommend 推荐顺序 = 用的人多的排前面（会随勾选的角色变化）
 * 正序 / 倒序：把排好的结果整个反过来。
 * key：char = 角色配置页卡片（只有正倒序），plan = 锁定方案页套装 */
const SORT_KEYS = ['char', 'plan'];
const SORT_BY_KEYS = ['plan'];                    // 有「排序依据」两档的列表
const SORT_BY_NAME = { catalog: '图鉴顺序', recommend: '推荐顺序' };
const SORT_BY_LABEL = { catalog: '图鉴', recommend: '推荐' };   // 分段按钮用短名
const SORT_BY_KEYS_SORTED = ['catalog', 'recommend'];
const SORT_NOTE = {
  catalog: '排序顺序来自米游社图鉴',
  recommend: '按使用人数排序：用得多的在前',
};
function normalizeSortPref(raw) {
  const out = {};
  SORT_KEYS.forEach(k => { out[k] = (raw && raw[k] === 'desc') ? 'desc' : 'asc'; });
  SORT_BY_KEYS.forEach(k => {
    out[k + 'By'] = (raw && raw[k + 'By'] === 'recommend') ? 'recommend' : 'catalog';
  });
  return out;
}

/* 用户改过的套装简称：{ zh: {套装名: 简称}, en: {套装名: 简称} }（只留非空字符串） */
function normalizeSetShort(raw) {
  const out = { zh: {}, en: {} };
  ['zh', 'en'].forEach(lang => {
    const src = (raw && typeof raw === 'object' && raw[lang] && typeof raw[lang] === 'object') ? raw[lang] : null;
    if (!src) return;
    Object.keys(src).forEach(k => {
      const v = (src[k] == null ? '' : String(src[k])).trim();
      if (k && v) out[lang][k] = v;
    });
  });
  return out;
}
/* 把用户层简称覆盖同步给 data.js（取值函数只读那边的内存变量） */
function syncSetShorts() {
  if (typeof setShortOverrides === 'function') setShortOverrides(state && state.setShort);
}
/* 某套装在当前数据语言下的用户简称覆盖（无覆盖返回 ''） */
function shortOverrideOf(name) {
  const slot = (state && state.setShort && state.setShort[langOf('data')]) || {};
  return slot[name] || '';
}
/* 写入 / 还原某一套装的简称：空值或等于系统自带 → 删掉覆盖（保持跟随系统） */
function setSetShort(idx, val) {
  const s = state.sets[idx];
  if (!s) return;
  const lang = langOf('data');
  const name = s.name;
  const v = (val || '').trim();
  if (!state.setShort) state.setShort = { zh: {}, en: {} };
  if (!state.setShort[lang]) state.setShort[lang] = {};
  const slot = state.setShort[lang];
  const follow = !v || v === setShortDefault(name);
  if (follow) delete slot[name]; else slot[name] = v;
  syncSetShorts();
  save();
  renderPlan(); renderSets();
  toast(follow ? t('已跟随系统自带简称') : t('简称已保存：') + name + ' → ' + v);
}

/* ============================================================
 * 语言：显示语言（界面文案）与数据语言（角色 / 套装 / 属性）各自独立
 * ------------------------------------------------------------
 * 两套开关存在 state.lang = { ui: 'zh'|'en', data: 'zh'|'en' }。
 * 切换后：把开关同步给 data.js 的取值函数，再扫一遍 DOM 把已渲染的文案换掉。
 * 界面文案不必逐个包函数 —— applyI18n() 统一按词典替换文本节点与
 * placeholder / title 属性；没收录的条目自然保留中文，不会翻出半吊子英文。
 * 导出 / 复制的文本（游戏内是中文界面）保持中文，不受数据语言影响。
 * ============================================================ */
function normalizeLang(raw) {
  const o = (raw && typeof raw === 'object') ? raw : {};
  return { ui: o.ui === 'en' ? 'en' : 'zh', data: o.data === 'en' ? 'en' : 'zh' };
}
function langOf(kind) { return (state && state.lang && state.lang[kind]) || 'zh'; }
/* 把 state.lang 同步给 data.js（取值函数与词典都看那边的全局变量） */
function pushLang() {
  setUiLang(langOf('ui'));
  setDataLang(langOf('data'));
  syncSetShorts();
}
/* 当前生效的词典（界面文案优先于数据名） */
const I18N_ATTRS = ['placeholder', 'title', 'aria-label'];
/* 原文缓存：切回中文时靠它还原（节点是 WeakMap 键，随节点回收自动释放） */
const _i18nOrigText = new WeakMap();
const _i18nOrigAttr = new WeakMap();
const _i18nOrigHtml = new WeakMap();   // data-en 整段替换用的原文缓存
/* 把一段原文按词典翻译（保留首尾空白，只替换 trim 后的主体） */
function trText(zh, map) {
  const s = String(zh).trim();
  if (!s) return zh;
  const hit = map[s];
  if (hit != null) return String(zh).replace(s, hit);
  /* 词典装不下的带数字句式（如「+1备选」「筛出 22 / 124 个」）走正则兜底 */
  if (typeof trByRules === 'function') {
    const r = trByRules(zh);
    if (r != null) return r;
  }
  return zh;
}
/* 扫一遍 DOM 应用当前语言。root 缺省为整个 body。 */
function applyI18n(root) {
  const map = currentDict();
  const on = Object.keys(map).length > 0;
  const r = root || document.body;
  if (!r) return;
  /* 0) 整段替换：长说明文字被 <b> 切成好几个文本节点，逐句匹配不上，
   *    所以这类元素直接给一份英文版（data-en 内联 / data-en-key 引用 I18N_HTML）。 */
  const blocks = [];
  if (r.nodeType === 1 && r.matches && r.matches('[data-en],[data-en-key]')) blocks.push(r);
  (r.querySelectorAll ? r.querySelectorAll('[data-en],[data-en-key]') : []).forEach(el => blocks.push(el));
  blocks.forEach(el => {
    const key = el.getAttribute('data-en-key');
    const en = key ? (typeof I18N_HTML !== 'undefined' ? I18N_HTML[key] : null)
                   : el.getAttribute('data-en');
    if (!en) return;
    let cache = _i18nOrigHtml.get(el);
    if (cache === undefined) { cache = el.innerHTML; _i18nOrigHtml.set(el, cache); }
    /* 用状态标记判断是否要换，不能比较 innerHTML —— 浏览器会把赋值结果规范化，
     * 读回来永远和写入的字符串不完全一样，每次都会被判成「有变化」而反复重写，
     * 进而不断触发 MutationObserver，直接把页面卡死。 */
    const want = (on && isUiEn()) ? 'en' : 'zh';
    if (el.getAttribute('data-i18n-state') === want) return;
    el.setAttribute('data-i18n-state', want);
    el.innerHTML = (want === 'en') ? en : cache;
  });
  // 1) 文本节点
  const walker = document.createTreeWalker(r, NodeFilter.SHOW_TEXT, null);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  nodes.forEach(n => {
    const cached = _i18nOrigText.get(n);
    const zh = (cached === undefined ? n.nodeValue : cached);
    if (cached === undefined) _i18nOrigText.set(n, zh);
    const next = on ? trText(zh, map) : zh;
    if (n.nodeValue !== next) n.nodeValue = next;
  });
  // 2) 属性（placeholder / title / aria-label）
  const attrTargets = [];
  if (r.nodeType === 1 && r.hasAttribute && I18N_ATTRS.some(a => r.hasAttribute(a))) attrTargets.push(r);
  (r.querySelectorAll ? r.querySelectorAll('[placeholder],[title],[aria-label]') : []).forEach(el => attrTargets.push(el));
  attrTargets.forEach(el => {
    let cache = _i18nOrigAttr.get(el);
    if (!cache) { cache = {}; _i18nOrigAttr.set(el, cache); }
    I18N_ATTRS.forEach(a => {
      if (!el.hasAttribute(a)) return;
      if (cache[a] === undefined) cache[a] = el.getAttribute(a);
      const next = on ? trText(cache[a], map) : cache[a];
      if (el.getAttribute(a) !== next) el.setAttribute(a, next);
    });
  });
}
/* applyI18n 会整段替换带 data-en 的元素（含其中的 <b id> 计数），
 * 所以翻译之后要把这些动态计数再填一遍，否则会显示成模板里的 0 */
function refreshStatCounts() {
  const cc = $('#statCharCount'); if (cc) cc.textContent = state.characters.length;
  const sc = $('#statSetCount'); if (sc) sc.textContent = state.sets.filter(s => !s.hidden).length;
}
/* 动态内容（浮窗 / 重渲染的列表）自动跟随当前语言：
 * 只处理「新增节点」，忽略自己改写文本 / 属性引起的回调，避免来回触发死循环。 */
let _i18nQueue = [];
let _i18nPending = false;
function startI18nObserver() {
  if (typeof MutationObserver === 'undefined') return;
  const flush = () => {
    const targets = new Set(_i18nQueue);
    _i18nQueue = [];
    targets.forEach(t => { if (t && t.isConnected !== false) applyI18n(t); });
    // applyI18n 自身改 DOM 又会排进来；上面跑完一轮后队列若非空就再排一次，
    // 直到没有新变化为止（applyI18n 幂等，所以这个循环会自然收敛）
    _i18nPending = _i18nQueue.length > 0;
    if (_i18nPending) Promise.resolve().then(flush);
  };
  const obs = new MutationObserver(list => {
    let hit = false;
    list.forEach(m => {
      if (m.type !== 'childList' || !m.addedNodes || !m.addedNodes.length) return;
      hit = true;
      _i18nQueue.push(m.target);
    });
    if (!hit || _i18nPending) return;
    _i18nPending = true;
    Promise.resolve().then(flush);
  });
  obs.observe(document.body, { childList: true, subtree: true });
}

/* 切换语言：同步开关 → 重渲染 → 扫 DOM → 存盘 */
function refreshLanguage() {
  pushLang();
  save();
  renderChars(); renderPlan(); renderSubs(); renderSets(); renderKeepRules();
  renderDataChangelog();
  document.documentElement.lang = (langOf('ui') === 'en' ? 'en' : 'zh-CN');
  applyI18n();
  refreshStatCounts();
}
function setLang(kind, v) {
  if (kind !== 'ui' && kind !== 'data') return;
  const next = (v === 'en' ? 'en' : 'zh');
  if (langOf(kind) === next) return;
  state.lang = normalizeLang(Object.assign({}, state.lang, { [kind]: next }));
  refreshLanguage();
  // 单个语言按钮一次切两边（ui+data），连着调两次时只在最后弹一次提示
  if (kind === 'ui' && langOf('data') !== next) return;
  toast(t(kind === 'ui' || langOf('data') === next
    ? (next === 'en' ? '已切换为 English' : '已切换为中文')
    : (next === 'en' ? '数据语言已切换为 English' : '数据语言已切换为中文')));
}
function setLanguagePair(next) {
  next = next === 'en' ? 'en' : 'zh';
  if (langOf('ui') === next && langOf('data') === next) return;
  state.lang = { ui: next, data: next };
  refreshLanguage();
  toast(t(next === 'en' ? '已切换为 English' : '已切换为中文'));
}
/* 顶栏单个语言按钮，外观「中 / EN」两段：当前语言段高亮，点一下切到另一种 */
function syncLangBtn() {
  const btn = $('#btnLang');
  if (!btn) return;
  const cur = langOf('ui');
  const zh = btn.querySelector('.lang-seg[data-seg="zh"]');
  const en = btn.querySelector('.lang-seg[data-seg="en"]');
  if (zh) zh.classList.toggle('active', cur === 'zh');
  if (en) en.classList.toggle('active', cur === 'en');
  btn.setAttribute('title', t(cur === 'en'
    ? '界面与数据名当前为 English，点击切回中文'
    : '界面与数据名当前为中文，点击切到 English'));
  btn.setAttribute('aria-label', t(cur === 'en' ? '切换语言（当前 English）' : '切换语言（当前中文）'));
}
function isDesc(key) { return !!(state && state.sortPref && state.sortPref[key] === 'desc'); }
function sortBy(key) { return (state && state.sortPref && state.sortPref[key + 'By']) || 'catalog'; }
function setSortBy(key, by) {
  if (!SORT_BY_KEYS.includes(key)) return;
  if (by !== 'recommend') by = 'catalog';
  if (sortBy(key) === by) return;
  state.sortPref[key + 'By'] = by;
  save();
  if (key === 'plan') renderPlan();
  toast('套装已切换为「' + SORT_BY_NAME[by] + '」· ' + SORT_NOTE[by]);
}
function toggleSort(key) {
  if (!SORT_KEYS.includes(key)) return;
  state.sortPref[key] = isDesc(key) ? 'asc' : 'desc';
  save();
  if (key === 'char') renderChars();
  if (key === 'plan') renderPlan();
  toast((key === 'char' ? '角色' : '套装') + '已切换为' + (isDesc(key) ? '倒序' : '正序') +
        '（' + SORT_NOTE[sortBy(key)] + '）');
}
/* 统一的排序控件：可选「排序依据」两档 + 「正序 / 倒序」按钮 + 说明
 * withBy = true 时显示「图鉴 / 推荐」分段切换（角色列表没有这一档） */
function sortBtnHtml(key, withBy) {
  const desc = isDesc(key);
  const by = withBy ? sortBy(key) : 'catalog';
  const note = SORT_NOTE[by];
  let byHtml = '';
  if (withBy) {
    byHtml = `<span class="seg sort-by" data-sortby="${key}">` +
      SORT_BY_KEYS_SORTED.map(v =>
        `<button type="button" class="seg-btn${by === v ? ' active' : ''}" data-by="${v}"` +
        ` title="${SORT_NOTE[v]}">${SORT_BY_LABEL[v]}</button>`).join('') +
      '</span>';
  }
  return byHtml +
    `<button type="button" class="btn sm sort-btn" data-sort="${key}"` +
    ` title="${note}：当前为${desc ? '倒序' : '正序'}，点击切换为${desc ? '正序' : '倒序'}">` +
    `${desc ? '↑ 倒序' : '↓ 正序'}</button>` +
    `<span class="sort-note">${note}</span>`;
}
/* 按「内置库顺序」排好，再按偏好决定要不要反过来 */
function applySort(arr, key, cmp) {
  const out = arr.slice().sort(cmp);
  return isDesc(key) ? out.reverse() : out;
}
/* 套装在套装库里的序号（图鉴顺序用） */
function setOrderMap() {
  const m = new Map();
  state.sets.forEach((s, i) => m.set(s.name, i));
  return m;
}
/* ② 方案页：blocks 形如 [套装名, { users: Map }] */
function cmpPlanSets() {
  const by = sortBy('plan');
  if (by === 'recommend') {
    return (a, b) => (b[1].users.size - a[1].users.size) || a[0].localeCompare(b[0], 'zh');
  }
  const idx = setOrderMap();
  return (a, b) => (idx.has(a[0]) ? idx.get(a[0]) : 1e9) - (idx.has(b[0]) ? idx.get(b[0]) : 1e9) ||
                   a[0].localeCompare(b[0], 'zh');
}
/* planCfg 归一化：{ 套装名: { merge: [[key...]], hide: [key...], minHit: { key: 1-4 } } }
 *   只保留结构合法的条目；成员不足 2 个的 merge 组视为无效（已无意义）
 *   注：minHit 自「命中条数只读」改造后已不再写入，这里保留归一化只是为了兼容旧存档字段。 */
function normalizePlanCfg(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  Object.entries(raw).forEach(([setName, cfg]) => {
    if (!cfg || typeof cfg !== 'object') return;
    const merge = (Array.isArray(cfg.merge) ? cfg.merge : [])
      .map(g => (Array.isArray(g) ? g.filter(k => typeof k === 'string') : []))
      .filter(g => g.length >= 2);
    const hide = (Array.isArray(cfg.hide) ? cfg.hide : []).filter(k => typeof k === 'string');
    // 命中条数覆盖：{ 方案 key: N }，只留 1–4 的整数
    const minHit = {};
    if (cfg.minHit && typeof cfg.minHit === 'object') {
      Object.entries(cfg.minHit).forEach(([k, v]) => {
        const n = Math.round(Number(v));
        if (Number.isFinite(n) && n >= 1 && n <= SUB_MIN_HIT_MAX) minHit[k] = n;
      });
    }
    // 已并入某组的候选，不要再单独躺在 hide 里
    const mergedFlat = new Set(merge.flat());
    out[setName] = {
      merge,
      hide: hide.filter(k => !mergedFlat.has(k)),
      minHit,
    };
  });
  return out;
}

function normalizeLooseMerge(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  Object.entries(raw).forEach(([scope, groups]) => {
    if (!Array.isArray(groups)) return;
    const valid = groups.map(group => Array.isArray(group)
      ? [...new Set(group.filter(key => typeof key === 'string' && key))]
      : []).filter(group => group.length >= 2);
    if (valid.length) out[scope] = valid;
  });
  return out;
}

/* 散件索引方向组的「启用」状态：{ scope: [未启用的方向组特征串...] }，与 looseMerge 同 scope。
 *   只影响显示（未勾选的组灰显、只留标题行），不参与聚类计算；组在范围里找不到对应特征串时自动回落为启用。
 *   v2026.12.31.2 起特征串 = 方向聚合属性（looseTraitKey），组成员增删不影响；旧版存过 clusterKey 快照串（以 [ 开头的 JSON），
 *   在这里一次性清洗掉——它们匹配不上任何特征串，留着只是死数据 */
function normalizeLooseOff(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  Object.entries(raw).forEach(([scope, keys]) => {
    if (!Array.isArray(keys)) return;
    const valid = [...new Set(keys.filter(key =>
      typeof key === 'string' && key && key[0] !== '[' && key[0] !== '{'))];
    if (valid.length) out[scope] = valid;
  });
  return out;
}

/* 方向组的持久化特征串：前 2 条核心词条（≥70% 组内人数）的词条 ID 串，无序（排序后拼接），
 *   与页面组名同源、不随界面语言变、也不依赖词条的权重排序——两条核心词条人数接近时的
 *   权重微调 / 名次互换不会改变特征串。
 *   2026-12-31 全量实测（127 角色 / 48 范围 / 175 组）：无序版 0 撞串；
 *   「直接取前 2 不看核心线」会撞 4 对（生命值% 下输出辅助 vs 纯治疗这类语义对立组）——
 *   70% 线滤掉次核心词条后反而提供区分度，不能放宽；
 *   「全词条集」撞 14 对且成员零重叠，更不能用。
 *   残留敏感点只剩 core 长度跳变（词条支持度跨越 70% 线时串长变化 → 回落启用，可勾回恢复）；
 *   若未来数据出现同特征组：停用状态联动显示（低频，勾回即恢复） */
function looseTraitKey(direction) {
  const core = direction.stats.filter(s => s.count / direction.members.length >= 0.7);
  return ((core.length ? core : direction.stats).slice(0, 2).map(s => s.id).sort().join('+')) || '(none)';
}

/* 同一格内多组撞同一个特征串时，按组序补 `#1 / #2` 后缀消歧（只在撞串时加后缀，没撞的格一个字符不变）。
 *   花 / 羽固定主属性格（全部配装、无主属性）是第一个出现撞串的范围：两组都是「元素精通 + 元素充能效率」
 *   核心（14 人 / 4 人）、两组都是「暴击率 + 元素充能效率」核心（3 人 / 2 人）。不加后缀时停用 4 人组
 *   会把 14 人组一起灰掉（联动误伤）。
 *   组序 = looseBuildDirections 的确定性排序（人数 → 词条权重 → 键），所以后缀可复现；
 *   副作用：同串两组的人数次序互换时后缀互换，停用状态落到另一组（可勾回，属可恢复降级）。 */
function looseTraitKeys(directions) {
  const base = directions.map(d => looseTraitKey(d));
  const total = new Map();
  base.forEach(k => total.set(k, (total.get(k) || 0) + 1));
  const seen = new Map();
  return base.map(k => {
    if (total.get(k) === 1) return k;
    const n = (seen.get(k) || 0) + 1;
    seen.set(k, n);
    return k + '#' + n;
  });
}

/* 某个「部位 × 主属性」范围下未启用的方向组 key 集合 */
function looseOffSet(scope) {
  return new Set(((state.looseOff || {})[scope]) || []);
}

/* 切换方向组启用状态：off=true 为不启用（key = looseTraitKey 特征串，撞串时带 #n 后缀）。全启用时清掉该 scope 的键，别留空数组 */
function looseToggleOff(scope, key, off) {
  const all = { ...(state.looseOff || {}) };
  const set = new Set(all[scope] || []);
  if (off) set.add(key); else set.delete(key);
  if (set.size) all[scope] = [...set]; else delete all[scope];
  state.looseOff = all;
}

/* 散件索引 2026.12.31 改版：通用主属性（攻% 生% 防% 精通）原本按部位各占一格（scope = [sands|goblet|circlet, 主属性, alt]），
 * 改版后三部位并成一格（scope = [common, 主属性, alt]）。旧存档里这三份旧键已无对应格，读取 / 导入时一次性清掉；
 * 各部位特有主属性的旧键（如 [sands, er, alt]）原样保留 → 已保存的合并 / 停用状态不丢。 */
function pruneLegacyLooseScopes(o) {
  const common = looseCommonMainIds();
  const isLegacy = scope => {
    let k = null;
    try { k = JSON.parse(scope); } catch (e) { return false; }
    return Array.isArray(k) && LOOSE_COMMON_SLOTS.includes(k[0]) && common.includes(k[1]);
  };
  ['looseMerge', 'looseOff'].forEach(field => {
    const src = o[field];
    if (!src || typeof src !== 'object') return;
    const out = {};
    Object.keys(src).forEach(scope => { if (!isLegacy(scope)) out[scope] = src[scope]; });
    o[field] = out;
  });
}

/* 取某套装的 planCfg（不存在则返回空结构，调用方可安全读写后存回） */
function planCfgOf(setName) {
  if (!state.planCfg) state.planCfg = {};
  if (!state.planCfg[setName]) state.planCfg[setName] = { merge: [], hide: [], minHit: {} };
  const c = state.planCfg[setName];
  if (!Array.isArray(c.merge)) c.merge = [];
  if (!Array.isArray(c.hide)) c.hide = [];
  if (!c.minHit || typeof c.minHit !== 'object') c.minHit = {};
  return c;
}

/* 定位标签数组归一化：只留非空字符串，去掉重复（顺序保留，展示端会再按词表排序） */
function normRoleTags(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  v.forEach(r => {
    if (typeof r !== 'string') return;
    const s = r.trim();
    if (s && !out.includes(s)) out.push(s);
  });
  return out;
}
/* 套装对象 → 用于派生的 pos2 / pos2kw / pos4 / pos4kw（大类 + 关键词两层）。
 * 存档里有就用存档的（用户在「套装管理」里的改动优先）；
 * 缺字段（旧存档 / 更早版本的自定义套装）按内置 SETS 同 skey 回填，回填不到给空数组。 */
function setPosTags(s) {
  const f = SETS.find(x => x.name === ((s && (s.skey || s.name)) || ''));
  const pick = (k) => Array.isArray(s && s[k]) ? normRoleTags(s[k]) : normRoleTags(f && f[k]);
  return {
    pos2: pick('pos2'), pos2kw: pick('pos2kw'),
    pos4: pick('pos4'), pos4kw: pick('pos4kw'),
  };
}
/* 出厂定位（= 系统内置）：图鉴 SETS 里该套装的 pos2 / pos2kw / pos4 / pos4kw，
 * 按「大类 + 关键词」分好层。锚点是 skey（出厂名，套装改名后不变）；
 * 自定义套装不在 SETS 里 → null（没有可还原的目标，界面不给重置入口）。 */
function factoryPosOf(s) {
  const f = SETS.find(x => x.name === ((s && (s.skey || s.name)) || ''));
  if (!f) return null;
  const p2 = splitPosLayers(f.pos2, f.pos2kw);
  const p4 = splitPosLayers(f.pos4, f.pos4kw);
  return { pos2: p2.cats, pos2kw: p2.kws, pos4: p4.cats, pos4kw: p4.kws };
}
/* 某一件套（part = 2 / 4）的定位是否已被用户改过（与系统内置不一致）：驱动「已改」徽标与重置按钮可用态 */
function posPartDirty(s, part) {
  const f = factoryPosOf(s);
  if (!f) return false;
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  const ck = part === 4 ? 'pos4' : 'pos2';
  const kk = part === 4 ? 'pos4kw' : 'pos2kw';
  return !(same(normRoleTags(s[ck]), f[ck]) && same(normRoleTags(s[kk]), f[kk]));
}

function normalize(o) {
  // ---- 套装列表：旧存档只有 customSets，需要合并进统一列表 ----
  const legacyCustom = Array.isArray(o.customSets) ? o.customSets : [];
  if (!Array.isArray(o.sets) || !o.sets.length) {
    o.sets = defaultSets();
  }
  o.sets = o.sets.filter(s => s && s.name).map(s => {
    const pos = setPosTags(s);   // 旧存档缺定位字段 → 按内置同 skey 回填（用户改过的名字 / 顺序 / 隐藏原样保留）
    return {
      skey: typeof s.skey === 'string' ? s.skey : (s.builtin ? s.name : ''),
      name: s.name,
      bonus: s.bonus || '',
      bonus4: s.bonus4 || '',
      pos2: pos.pos2,
      pos2kw: pos.pos2kw,
      pos4: pos.pos4,
      pos4kw: pos.pos4kw,
      builtin: !!s.builtin,
      hidden: !!s.hidden,
    };
  });
  // 内置套装：缺失则补回；已存在但缺 4 件套描述 / 定位标签则从图鉴补齐
  SETS.forEach(s => {
    const ex = o.sets.find(x => x.name === s.name);
    if (ex) {
      if (ex.builtin && !ex.bonus4) ex.bonus4 = s.bonus4 || '';
      // 旧存档：pos2/pos4 存的是「大类」，pos2kw/pos4kw 存「关键词」；缺失时按图鉴补
      ['pos2', 'pos2kw', 'pos4', 'pos4kw'].forEach(k => {
        if (ex.builtin && !(ex[k] || []).length && (s[k] || []).length) ex[k] = s[k].slice();
      });
    } else {
      insertBuiltinByCatalog(o.sets, {
        skey: s.name, name: s.name, bonus: s.bonus, bonus4: s.bonus4 || '',
        pos2: (s.pos2 || []).slice(), pos2kw: (s.pos2kw || []).slice(),
        pos4: (s.pos4 || []).slice(), pos4kw: (s.pos4kw || []).slice(),
        builtin: true, hidden: false,
      });
    }
  });
  // 旧存档的自定义套装
  legacyCustom.forEach(s => {
    if (s && s.name && !o.sets.some(x => x.name === s.name)) {
      o.sets.push({
        skey: '', name: s.name, bonus: s.bonus || '', bonus4: s.bonus4 || '',
        pos2: normRoleTags(s.pos2), pos2kw: normRoleTags(s.pos2kw),
        pos4: normRoleTags(s.pos4), pos4kw: normRoleTags(s.pos4kw),
        builtin: false, hidden: false,
      });
    }
  });
  delete o.customSets;

  // 定位两层口径统一：大类层只留 输出 / 辅助 / 生存 / 功能 这 4 项。
  // 被写进大类层的「增伤 / 剧变反应」等关键词（旧版本点选池把关键词一起并进了大类池）
  // 在这里一次性归位到同一件套的关键词层，用户已选的值一个不丢（规则见 data.js splitPosLayers）。
  o.sets.forEach(s => {
    const p2 = splitPosLayers(s.pos2, s.pos2kw);
    const p4 = splitPosLayers(s.pos4, s.pos4kw);
    s.pos2 = p2.cats; s.pos2kw = p2.kws;
    s.pos4 = p4.cats; s.pos4kw = p4.kws;
  });

  // 卡片展示哪一组 = 恒等于「主推」那一组（由 b.priority 派生），不再单独持久化展示偏好
  delete o.buildView;

  // 语言：ui = 界面文案，data = 角色 / 套装 / 属性等数据内容，两者独立
  o.lang = normalizeLang(o.lang);
  // 用户改过的套装简称（只存与系统自带不同的那些），空即跟随系统
  o.setShort = normalizeSetShort(o.setShort);
  // 各列表的正序 / 倒序偏好（排序顺序本身来自米游社图鉴，这里只记要不要反过来）
  o.sortPref = normalizeSortPref(o.sortPref);
  // 用户对候选方案的手动整理结果：{ 套装名: { merge: [[key,key,...]], hide: [key] } }
  //   merge = 若干个「并入同一套」的候选组合；hide = 弃用的候选（不采纳，也不参与导出）
  o.planCfg = normalizePlanCfg(o.planCfg);
  o.looseMerge = normalizeLooseMerge(o.looseMerge);
  o.looseOff = normalizeLooseOff(o.looseOff);
  pruneLegacyLooseScopes(o);   // 通用主属性改并集后，各部位旧格（沙/杯/冠 × 攻%生%防%精通）的合并 / 停用键作废
  delete o.planAssign;   // 旧字段（组指纹 → 槽位下标），已被 3 槽位限制一同废弃
  // 散件 / 过渡 保留规则：enabled = 启用的规则 id 列表，custom = 用户自定义规则
  o.keepRules = normalizeKeepRules(o.keepRules);
  o.characters = o.characters.map(c => {
    const builds = (Array.isArray(c.builds) && c.builds.length)
      ? c.builds.map(b => normalizeBuild(b, c))
      : [{ sets: [], priority: 'main' }].map(b => normalizeBuild(b, c));
    const present = new Set(builds.map(b => b.bkey).filter(Boolean));
    const removedBkeys = [...new Set((Array.isArray(c.removedBkeys) ? c.removedBkeys : [])
      .filter(k => typeof k === 'string' && k))].filter(k => !present.has(k));
    return {
      id: c.id || ('c_' + Math.random().toString(36).slice(2)),
      name: c.name || '未命名',
      skey: typeof c.skey === 'string' ? c.skey : '',   // 出厂角色名：改名后保持不变，是「还能还原」的唯一锚点
      element: ELEMENTS[c.element] ? c.element : 'pyro',
      region: REGION_NAME[c.region] ? c.region : 'other',
      roles: (Array.isArray(c.roles) && c.roles.length)
        ? c.roles.filter(r => ROLE_NAME[r]) : ['maindps'],
      enabled: !!c.enabled,
      note: c.note || '',
      src: normSrcList(c.src),
      custom: !!c.custom,
      builds,
      ...(removedBkeys.length ? { removedBkeys } : {}),
    };
  });
  return o;
}

/* 配装组归一化：把主/追加属性需求从角色级迁移到配装组级
 *   旧结构：角色一个 subs（数值权重对象）+ 一个 main
 *   新结构：每组配装各自带 main + subs（有序数组 + 必选标记）
 */
function normalizeBuild(b, c) {
  const out = {
    sets: Array.isArray(b.sets) ? [...new Set(b.sets.filter(Boolean))] : [],   // 池内去重：2+2 不支持重复套
    // 形态标注：显式 4 = 池内任选一套穿满 4 件；显式 2 / 空 = 多套即「任选两套散搭（2+2）」
    need: (b.need === 2 || b.need === 4) ? b.need : null,
    bkey: typeof b.bkey === 'string' ? b.bkey : '',   // 出厂指纹（「角色名#序号」），用来判断这一组是否还是内置原样
    // fcanon = 上次与出厂同步时的内容指纹；内容还等于它 → 说明用户没动过，可以自动跟随出厂更新
    fcanon: (b.fcanon == null ? null : String(b.fcanon)),
    priority: b.priority === 'alt' ? 'alt' : 'main',
    subRules: normalizeSubRules(b.subRules),
    // 功能定位：**遗留字段，仅保留读写兼容**。定位已改为由所选套装派生（deriveBuildRoles），
    // 不再参与任何展示与编辑；旧存档里的值原样留着，避免回滚版本时丢数据。
    roles: Array.isArray(b.roles) ? b.roles.filter(s => typeof s === 'string' && s) : [],
  };
  if (b.own) out.own = true;   // 用户自建组：不参与出厂身份匹配，也不会被 backfill 认领
  // 主要属性：优先用组内的，缺失则回落到角色级旧数据
  const srcMain = b.main || c.main;
  out.main = {
    sands:   normalizeMains(srcMain && srcMain.sands, 'sands'),
    goblet:  normalizeMains(srcMain && srcMain.goblet, 'goblet'),
    circlet: normalizeMains(srcMain && srcMain.circlet, 'circlet'),
  };
  // 追加属性：优先用组内的，缺失则把角色级旧权重转成「排序 + 必选」
  out.subs = normalizeSubs(b.subs || c.subs);
  return out;
}

function normalizeMains(list, slot) {
  const valid = new Set((MAIN_STATS[slot] || []).map(s => s.id));
  const arr = (Array.isArray(list) ? list : [])
    .map(m => (typeof m === 'string' ? { stat: m } : m))
    .filter(m => m && valid.has(m.stat));
  arr.forEach((m, i) => { m.rank = i + 1; m.op = (m.op === '=' || m.op === '>') ? m.op : '>'; });
  return arr;
}

/* 追加属性归一化：
 *   新：[{ id, req, op, opt }] 有序数组（opt = 条件词条，见 data.js subIdsToSubs）
 *   旧：{ cr: 1, cd: 0.7... } 数值权重对象 → 按值降序排序，≥0.9 视为必选
 */
function normalizeSubs(subs) {
  const valid = new Set(SUB_STATS.map(s => s.id));
  if (Array.isArray(subs)) {
    const seen = new Set();
    return subs
      .map(s => (typeof s === 'string' ? { id: s } : s))
      .filter(s => s && valid.has(s.id) && !seen.has(s.id) && seen.add(s.id))
      .map(s => ({
        id: s.id, req: !!s.req, opt: !!s.opt,
        optNote: (typeof s.optNote === 'string') ? s.optNote : '',
        op: (s.op === '=' || s.op === '>') ? s.op : '>',
      }));
  }
  if (subs && typeof subs === 'object') {
    return Object.entries(subs)
      .filter(([id, v]) => valid.has(id) && +v >= 0.1)
      .sort((a, b) => b[1] - a[1])
      .map(([id, v]) => ({ id, req: +v >= 0.9, op: '>' }));
  }
  return toSubs(SUB_PRESETS.crit);
}

/* 散件 / 过渡 保留规则归一化：兼容旧存档（无此字段时按内置默认启用）
 *   enabled   —— 启用的规则 id 列表
 *   custom    —— 用户自建的规则
 *   overrides —— 对【内置】规则的修改覆盖：{ 内置id: { 被改的字段 } }，删掉即恢复默认
 */
function normalizeKeepRules(raw) {
  const r = (raw && typeof raw === 'object') ? raw : {};
  const validSlot = id => !!MAIN_STATS[id];
  const validSub = id => SUB_STATS.some(s => s.id === id);
  const builtinIds = new Set(KEEP_RULES.map(x => x.id));

  /* 可编辑字段白名单校验（内置覆盖与自定义规则共用）
   *   slot 变更后，主要属性要按【新部位】重新过滤，避免留下无效项 */
  const cleanFields = (x, slot) => ({
    name: (typeof x.name === 'string' && x.name.trim()) ? x.name.trim() : '',
    desc: (typeof x.desc === 'string') ? x.desc : '',
    slot,
    mains: (Array.isArray(x.mains) ? x.mains : []).filter(m => (MAIN_STATS[slot] || []).some(s => s.id === m)),
    required: (Array.isArray(x.required) ? x.required : []).filter(validSub),
    pool: (Array.isArray(x.pool) ? x.pool : []).filter(validSub),
  });

  const overrides = {};
  if (r.overrides && typeof r.overrides === 'object') {
    KEEP_RULES.forEach(b => {
      const ov = r.overrides[b.id];
      if (!ov || typeof ov !== 'object') return;
      const slot = validSlot(ov.slot) ? ov.slot : b.slot;
      const f = cleanFields(ov, slot);
      // 只存「真的被改过」的字段，恢复默认时整体删掉即可
      const patch = {};
      ['name', 'desc', 'slot', 'mains', 'required', 'pool'].forEach(k => {
        if (JSON.stringify(f[k]) !== JSON.stringify(b[k])) patch[k] = f[k];
      });
      if (Object.keys(patch).length) overrides[b.id] = patch;
    });
  }

  return {
    enabled: Array.isArray(r.enabled)
      ? r.enabled.filter(x => typeof x === 'string')
      : [],
    custom: (Array.isArray(r.custom) ? r.custom : [])
      .filter(x => x && x.id && validSlot(x.slot) && !builtinIds.has(String(x.id)))
      .map(x => ({
        id: String(x.id),
        builtin: false,
        ...cleanFields(x, x.slot),
        name: (typeof x.name === 'string' && x.name.trim()) ? x.name.trim() : '自定义规则',
      })),
    overrides,
    // 模块整体收起（只是不显示，enabled 里的规则照常生成候选方案）
    collapsed: !!r.collapsed,
  };
}

/* 「散件 / 过渡 保留规则」模块的收起 / 展开：只影响显示，不影响是否启用 */
function applyKrFold() {
  const on = !!(state && state.keepRules && state.keepRules.collapsed);
  const body = $('#krBody');
  if (body) body.classList.toggle('hidden', on);
  const btn = $('#krFold');
  if (btn) {
    btn.textContent = on ? '▸' : '▾';
    btn.setAttribute('aria-expanded', on ? 'false' : 'true');
    btn.title = on ? '展开这一模块' : '收起这一模块（只是不显示，启用的规则照常生效）';
  }
  const card = $('#krCard');
  if (card) card.classList.toggle('folded', on);
}
function setKrCollapsed(on) {
  if (!state || !state.keepRules) return;
  state.keepRules.collapsed = !!on;
  applyKrFold();
  save();
}

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(state));
      flash('已保存到本机');
    } catch (e) { toast('保存失败：' + e.message); }
  }, 300);
}

/* ============================================================
 * 通用
 * ============================================================ */
const $  = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, m =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));

/* 从链接取主机名做可点击跳转标签（去掉 www. 前缀） */
function srcHost(u) {
  try { return new URL(u).host.replace(/^www\./, ''); } catch (e) { return '链接'; }
}
/* 链接无标题时，按域名给出可识别的来源平台名（不编造具体作者） */
function srcPlatformName(u) {
  const h = (u || '').toLowerCase();
  if (h.includes('miyoushe.com') || h.includes('bbs.mihoyo.com')) return '米游社';
  if (h.includes('bilibili.com') || h.includes('b23.tv')) return 'B站';
  if (h.includes('game8')) return 'Game8';
  if (h.includes('keqingmains')) return 'KQM';
  if (h.includes('yuanshen') || h.includes('genshin')) return '原神WIKI';
  return srcHost(u) || '链接';
}

/* 来源行的标注：来源名 + 是否「真数据源」
 *   观测枢词条（baike.mihoyo.com / obc/content）= 配装数据**实际取自这里** → 「米游社wiki」+ 数据源
 *   其余（作者攻略 / 缺标题）= 延伸阅读，**非数据源** → 显示作者名或平台名 + 攻略
 * 记牢：只有词条「推荐装备」表格是数据源，作者攻略图从不读取（见项目 MEMORY）。 */
function srcMeta(it) {
  const u = (it && it.url ? String(it.url) : '').toLowerCase();
  const t = (it && it.title ? String(it.title) : '').trim();
  const isWiki = /观测枢|wiki/i.test(t) || u.includes('baike.mihoyo.com') ||
    u.includes('hoyowiki') || u.includes('obc/content');
  if (isWiki) return { label: '米游社wiki', kind: 'data' };
  if (t) return { label: t, kind: 'guide' };
  return { label: srcPlatformName(it && it.url), kind: 'guide' };
}

let toastTimer = null;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2200);
}
let flashTimer = null;
function flash(msg) {
  const el = $('#saveHint');
  if (!el) return;
  el.textContent = msg;
  applyI18n(el);   // 立即按当前语言翻译（如「已保存到本机」→ EN），避免闪烁中文
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => {
    el.textContent = '数据保存在本机浏览器';
    applyI18n(el);
  }, 1800);
}

/* 套装列表以 state.sets 为准（可在「⑤ 套装管理」里增删排序），未隐藏的按顺序返回 */
function allSets() {
  return state.sets.filter(s => !s.hidden).map(s => s.name);
}
/* 套装稀有度：内置 SETS 里四星套显式写 rarity: 4，缺省即五星（自定义套装同样按五星算）。
 *   用 skey（内置原名）查，这样套装被改名后星级依然跟得住。 */
let _setRarityMap = null;
function setRarityOf(name) {
  if (!_setRarityMap) {
    _setRarityMap = {};
    SETS.forEach(s => { if (s.rarity) _setRarityMap[s.name] = s.rarity; });
  }
  const s = state.sets.find(x => x.name === name);
  const key = (s && s.skey) ? s.skey : name;
  return _setRarityMap[key] === 4 ? 4 : 5;
}
function allSetBonus() {
  const o = {};
  state.sets.forEach(s => { o[s.name] = s.bonus || ''; });
  return o;
}
function allSetBonus4() {
  const o = {};
  state.sets.forEach(s => { o[s.name] = s.bonus4 || ''; });
  return o;
}
function briefSetBonus4(text, max) {
  const raw = String(text || '').trim();
  if (!raw) return '';
  max = max || 100;
  if (raw.length <= max) return raw;
  const parts = raw.split(/[；;。]/).map(x => x.trim()).filter(Boolean);
  const key = /提升|提高|增加|获得|降低|伤害|暴击|治疗|护盾|抗性|回复/;
  const picked = parts.filter(x => key.test(x));
  const source = picked.length ? picked : parts;
  let out = '';
  for (const part of source) {
    const next = out ? out + '；' + part : part;
    if (next.length > max) break;
    out = next;
  }
  if (!out) out = raw.slice(0, max);
  return out.length < raw.length ? out.replace(/[；;。]$/, '') + '…' : out;
}
/* 内置套装名集合（用于判断能否硬删除） */
function isBuiltinSet(name) {
  const s = state.sets.find(x => x.name === name);
  return !!(s && s.builtin);
}

/* ============================================================
 * 追加属性「排序 + 必选」模型
 *   一份追加属性需求 = 有序数组 [{ id, req }]，越靠前越想要，req=true 表示 ★必须
 *   名次权重用于「相似度 / 评分 / 排序」等需要数值的场合（界面上不暴露给用户的内部量）
 * ============================================================ */
const SUB_RANK_DECAY = 0.72;  // 名次权重衰减：第 1 名 1.0，之后 ×0.72
const SUB_POOL_TOP   = 5;     // 每人最多贡献 N 条追加属性；合并后的池宽 = 并集本身，不再收口
const SUB_REQ_MAX    = 4;     // ★必需条数上限：★只是「标记语义」，一组人合起来最多标 4 条
const OPT_W         = 0.4;   // 条件词条（◇）折扣系数：进算法但优先度低，永不进 ★

/* 重要度链：把「= / >」算子展开成每条词条的权重
 *   第 1 条最顶（权重 1.0）；其后每条：
 *     op === '='  → 与上一条【同重要】（权重不衰减，沿用上一条）
 *     op === '>' 或缺失 → 比上一条【更低】（× SUB_RANK_DECAY）
 *   这样「顺序 / 排序」由显式的相邻比较算子表达，而不是隐含的位置序号。
 *   旧存档没有 op 字段时一律视为 '>'，行为等价于改造前的 0.72^i 衰减。
 */
function opWeights(list, decay) {
  const d = (decay == null) ? SUB_RANK_DECAY : decay;
  const out = [];
  let prev = 1;
  (list || []).forEach((s, i) => {
    if (i === 0) prev = 1;
    else prev = (s.op === '=') ? prev : prev * d;
    out.push(prev);
  });
  return out;
}

/* 有序追加属性 → { id: 权重 }，★必选额外加权，保证它一定算核心需求 */
function subWeights(list) {
  const w = {};
  SUB_STATS.forEach(s => { w[s.id] = 0; });
  const ws = opWeights(list);
  (list || []).forEach((s, i) => {
    if (!(s.id in w)) return;
    w[s.id] = ws[i] * (s.req ? 1.25 : 1) * (s.opt ? OPT_W : 1);
  });
  return w;
}

/* ★必选词条集合 */
function reqSubs(list) {
  return (list || []).filter(s => s.req).map(s => s.id);
}
/* 追加属性池：取前 SUB_POOL_TOP 名，并带上各自的算子权重（供合并时按重要度累加） */
function poolSubs(list) {
  const ws = opWeights(list);
  return (list || []).slice(0, SUB_POOL_TOP).map((s, i) => ({ id: s.id, w: ws[i] * (s.opt ? OPT_W : 1) }));
}

/* 角色的主推配装组（卡片展示 / 兜底取值用） */
function mainBuild(c) {
  const list = c.builds || [];
  return list.find(b => b.priority === 'main') || list[0] || { sets: [], main: {}, subs: [] };
}

/* 配装功能定位的标准重要度顺序：「大类」在前、「关键词」在后；自定义取值排在末尾。
 * 用于卡片 / 切换按钮上只展示「最重要的一两个」标签，避免长标签挤占角色名空间。 */
const ROLE_RANK = new Map(BUILD_ROLES.map((r, i) => [r, i]));
const CAT_RANK = new Map(BUILD_CATS.map((r, i) => [r, i]));
const KW_RANK = new Map(BUILD_KWS.map((r, i) => [r, i]));
const ROLE_SHOW_MAX = 2;
function rankBy(rank, list) {
  return (list || []).slice().sort((a, b) =>
    ((rank.get(a) ?? 999) - (rank.get(b) ?? 999)) || String(a).localeCompare(String(b)));
}
function rankBuildRoles(roles) {
  return rankBy(ROLE_RANK, roles);
}
function topBuildRoles(roles, max) {
  const r = rankBuildRoles(roles);
  return typeof max === 'number' ? r.slice(0, max) : r;
}
/* 二维标签：大类、关键词各自排序（可分别截断） */
function rankBuildTags(tags, max) {
  const cats = rankBy(CAT_RANK, (tags && tags.cats) || []);
  const kws = rankBy(KW_RANK, (tags && tags.kws) || []);
  return {
    cats: typeof max === 'number' ? cats.slice(0, max) : cats,
    kws: typeof max === 'number' ? kws.slice(0, max) : kws,
  };
}
/* 配装功能定位（多选）的小标签：大类用中性配色、关键词用弱化配色以区分两层 */
function buildRoleBadges(roles, max) {
  return topBuildRoles(roles, max).map(r => `<span class="brole">${esc(r)}</span>`).join('');
}
function buildTagBadges(tags, max) {
  const r = rankBuildTags(tags, max);
  return r.cats.map(c => `<span class="brole">${esc(c)}</span>`).join('')
    + r.kws.map(k => `<span class="brole kw">${esc(k)}</span>`).join('');
}
/* 配装按钮定位：大类与关键词分层展示，不加外层括号，减少窄栏标点噪声。
 * 标签名属于「数据语言」，按当前语言翻译（英文下为 DPS·Buff | ATK），否则会残留中文。
 * 每个「词 + 它后面的分隔符」合成一个 .bt-w 单元（CSS: white-space:nowrap），单元之间才是断行点（<wbr>）——
 * 手机窄屏下定位整体可以换行，但词内绝不拆行，且每行都以一个完整的词开头：
 * 行首不会挂出「·」「｜」（分隔符留在上一个单元末尾，断行只可能发生在分隔符之后）。
 * 分隔符另包一层 .bt-sep 单独压低亮度（见 styles.css .cc-bp-tag .bt-sep），保持「词 > 分隔符」的层次。
 * ⚠️ 别把分隔符改回「夹在两个 span 之间」：窄栏下浏览器会优先在分隔符【之前】断行，行首就挂上一个「·」。 */
function buildTagInline(tags, max) {
  const r = rankBuildTags(tags, max);
  if (!r.cats.length && !r.kws.length) return '';
  const en = (typeof isDataEn === 'function' && isDataEn());
  const DOT = '·', BAR = '｜';
  const cell = u => `<span class="bt-w ${u.cls}">${esc(en ? t(u.name) : u.name)}${u.sep ? `<span class="bt-sep">${u.sep}</span>` : ''}</span>`;
  const units = r.cats.map((name, i) => ({
    name, cls: 'bt-cat', sep: i < r.cats.length - 1 ? DOT : (r.kws.length ? BAR : ''),
  })).concat(r.kws.map((name, i) => ({
    name, cls: 'bt-kw', sep: i < r.kws.length - 1 ? DOT : '',
  })));
  return units.map(cell).join('<wbr>');
}
/* 角色卡片的套装名该不该套进「2 字宽」的名列（窄屏下只在 2 字边界折行）：
 *   纯中文且 1–4 字 → .n2：手机窄屏（≤560px）名列宽 2 字 + 允许按字断行 —— 两字名一行放得下
 *   （绝不折成两行）、三字折 2+1、四字折 2+2；宽屏（≥561px，见 styles.css @media(min-width:561px)）
 *   把定宽放开，四字及以下一律单行不折。
 *   5 字以上（含「如雷 + 宗室」这类 2+2 组合）→ .nfull：不做 2 字切分——切了会切在名字中间，
 *   所以整段保留，只在容器真的放不下时才整段换行。
 * 用 Array.from 数码点，避免 emoji / 组合字按 UTF-16 长度算错。
 * 与 styles.css 的 .cc-bp-name.n2 / .nfull 是一对，改一边务必改另一边。 */
function nameBreakW2(s) {
  const a = Array.from(String(s || ''));
  return a.length >= 1 && a.length <= 4 && /^[\u3400-\u9fff\uf900-\ufaff]+$/.test(a.join(''));
}
/* 配装条长度档位（data-lad）：按钮不再一律撑满卡宽，改按内容量分三档收缩，
 * 顺带让「每行不同长度」成为区分方案的视觉线索。
 *   lad1 = 名段 ≤2 个汉字（实测名段恒 22px）  → min-width 10em
 *   lad2 = 名段 3–4 字（22–59px）           → min-width 13.5em
 *   lad3 = 名段 ≥5 字                        → min-width 17.5em
 * 分档只数【汉字】不数总字符：「如雷 + 宗室」总字符 7 但纯中文 4 字、名段实测 58.9px，
 * 与「苍白之火」同档；若按总字符分会被误判成 lad3 而无谓撑宽。
 * 实测（1440 档 492 行）名段宽按汉字数单调：≤2 字 22px / 3–4 字 44px / ≥5 字 81px，档位边界可靠。
 * ⚠️ 与 styles.css 的 .cc-bp[data-lad=…] 是一对，改档位数值务必两边同步。 */
function nameLadder(s) {
  const cjk = (String(s || '').match(/[\u3400-\u9fff\uf900-\ufaff]/g) || []).length;
  return cjk <= 2 ? '1' : (cjk <= 4 ? '2' : '3');
}
function buildRoleInline(roles, max) {
  const a = topBuildRoles(roles, max).filter(Boolean);
  if (!a.length) return '';
  const names = a.map(r => t(r));
  return (typeof isDataEn === 'function' && isDataEn())
    ? ` (${names.join(' · ')})`
    : `（${names.map(esc).join('·')}）`;
}

/* ============================================================
 * 配装定位派生（唯一入口）
 * 定位不再存在配装组上，而是由「所选套装」的效果语义派生，且分「大类 + 关键词」两层：
 *   单套（4 件套）= 该套 pos2 ∪ pos4（大类、关键词各自并集）
 *   两套（2+2）  = 两套 pos2 的并集（吃不到 4 件套效果）
 * 派生核心在 data.js 的 deriveBuildTags / deriveBuildRoles（tools/check_data.js 复用同一口径）；
 * 这里只负责把「当前生效的套装列表」整理成派生来源：
 *   - 存档里的套装优先（含改名 / 自定义，以及用户在「套装管理」里改过的定位）；
 *   - 旧存档缺定位字段的，运行时再按内置同 skey 兜底一次（normalize 已回填，这里防漏）；
 *   - 末尾追加内置图鉴：存档里已删除、但配装仍引用着的内置套也能派生出结果
 *     （与套装名的展示口径一致：setName() 找不到时会回落图鉴）。
 * ============================================================ */
function posSourceList() {
  const list = (state.sets || []).map(s => {
    const pos = setPosTags(s);
    return {
      name: s.name, skey: s.skey,
      pos2: pos.pos2, pos2kw: pos.pos2kw, pos4: pos.pos4, pos4kw: pos.pos4kw,
    };
  });
  return list.concat(SETS);
}
/* 派生（二维）：{ cats: [...], kws: [...] } */
function buildTagsOf(b) {
  return deriveBuildTags((b && b.sets) || [], posSourceList());
}
/* 派生（扁平串，[大类..., 关键词...]，供只读速览） */
function buildRolesOf(b) {
  return deriveBuildRoles((b && b.sets) || [], posSourceList());
}
/* 套装名数组 → 派生定位（套装管理里预览「改了定位会影响什么」用） */
function tagsOfSets(sets) {
  return deriveBuildTags(sets || [], posSourceList());
}
function rolesOfSets(sets) {
  return deriveBuildRoles(sets || [], posSourceList());
}
/* 点选池 · 大类：恒为 4 项内置大类（输出 / 辅助 / 生存 / 功能）。
 * 旧实现会把该套装「已有的取值」一并并进大类池，于是「增伤 / 剧变反应」这类关键词
 * 也被当成大类摆在大类行里（分布错乱）。现在两层各管各的：混层的值在 normalize
 * 阶段已由 splitPosLayers 归位，池子不再按已选值扩容。 */
function catPoolOf() {
  return BUILD_CATS.slice();
}
/* 点选池 · 关键词：22 项内置关键词 + 该层已有的额外取值（历史自定义值不因改造丢失） */
function kwPoolOf(extra) {
  const pool = BUILD_KWS.slice();
  normRoleTags(extra).forEach(r => { if (!pool.includes(r) && !BUILD_CATS.includes(r)) pool.push(r); });
  return pool;
}
/* 扁平池（大类在前、关键词在后）：不再按层分行的历史调用方用 */
function rolePoolOf(extra) {
  return catPoolOf().concat(kwPoolOf(extra).filter(x => !BUILD_CATS.includes(x)));
}
/* 定位点选芯片（套装管理用）：点选即保存，不做自定义输入。
 * 只有两态：已选 = 金色实心（.on），未选 = 普通描边。
 * 「这一套的定位是不是系统内置」由块头的「内置 / 已修改」徽标说明，芯片层不再区分
 * 内置项与自定义项（旧的三态：金=内置已选 / 蓝=你选的 / 虚线灰=内置项已取消，已废弃）。 */
function tagChipsHtml(selected, attr, pool) {
  const on = normRoleTags(selected);
  return (pool || []).map(r => {
    const isOn = on.includes(r);
    const tip = isOn ? '再点一下取消' : '点选即保存';
    return `<span class="role-chip${isOn ? ' on' : ''}" data-${attr}="${esc(r)}" title="${esc(t(tip))}">${esc(r)}</span>`;
  }).join('');
}
function roleChipsHtml(selected, attr) {
  return tagChipsHtml(selected, attr, rolePoolOf(selected));
}

/* ============================================================
 * 汇总引擎
 * 返回 Map: set -> { users:Map<name,{alt}>, slots: { slot -> rows[] } }
 * ============================================================ */
function computePlan(includeAlt = true) {
  const sets = allSets();
  const out = new Map();
  sets.forEach(n => out.set(n, {
    users: new Map(),
    slots: { flower: new Map(), plume: new Map(), sands: new Map(), goblet: new Map(), circlet: new Map() },
  }));

  state.characters.filter(c => c.enabled).forEach(c => {
    c.builds.forEach(b => {
      if (!b.sets || !b.sets.length) return;
      if (!includeAlt && b.priority === 'alt') return;

      const onlyTwo = buildNeed(b) === 2;   // 任选两套散搭 → 该套装在方案里只需 2 件套
      // 2+2 任选池的权重下限：池内每套的「首选」词条需求必须能落进锁定方案，
      // 不能被 TIER_TRANS 阈值过滤掉（备选配装 × 池宽折减后会低于阈值）
      const rawW = W_PRIORITY[b.priority] * buildSetWeight(b);
      const w = onlyTwo ? Math.max(rawW, TIER_TRANS + 0.05) : (rawW || 0);
      const isAlt = b.priority === 'alt';

      b.sets.forEach(setName => {
        if (!out.has(setName)) return;
        const bucket = out.get(setName);
        bucket.need2 = bucket.need2 === undefined ? onlyTwo : (bucket.need2 && onlyTwo);
        /* 件数需求的【归属角色】：谁吃 4 件套、谁只吃 2 件套（同一角色的多个配装取并集，
         *   即该角色对这套装的全部需要都保留），供展示层明确标注件数需求 */
        const needWho = onlyTwo ? (bucket.need2Chars || (bucket.need2Chars = new Map()))
                                : (bucket.need4Chars || (bucket.need4Chars = new Map()));
        if (!needWho.has(c.name)) needWho.set(c.name, { alt: isAlt });

        // 记录使用者（主推覆盖备选）
        const prev = bucket.users.get(c.name);
        if (!prev || (prev.alt && !isAlt)) bucket.users.set(c.name, { alt: isAlt });

        // 花 / 羽：主要属性固定
        ['flower', 'plume'].forEach(slot => {
          const key = '_fixed';
          const m = bucket.slots[slot];
          const rec = m.get(key) || { stat: key, score: 0, chars: new Map() };
          rec.score += w;
          rec.chars.set(c.name, { rank: 0, alt: isAlt });
          m.set(key, rec);
        });

        // 沙 / 杯 / 冠（词条需求取自【本组配装】，按「= / >」重要度链加权）
        ['sands', 'goblet', 'circlet'].forEach(slot => {
          const mws = opWeights(b.main[slot]);
          (b.main[slot] || []).forEach((mi, i) => {
            const m = bucket.slots[slot];
            const rec = m.get(mi.stat) || { stat: mi.stat, score: 0, chars: new Map() };
            rec.score += w * (mws[i] != null ? mws[i] : 0.25);
            const old = rec.chars.get(c.name);
            if (!old || mi.rank < old.rank) rec.chars.set(c.name, { rank: mi.rank, alt: isAlt });
            m.set(mi.stat, rec);
          });
        });
      });
    });
  });

  // 整理成排序后的行
  out.forEach(bucket => {
    SLOTS.forEach(slotDef => {
      const slot = slotDef.id;
      const m = bucket.slots[slot];
      let rows = Array.from(m.values());

      rows.forEach(r => {
        r.charsArr = Array.from(r.chars.entries())
          .map(([name, info]) => ({ name, rank: info.rank, alt: info.alt }))
          .sort((a, b) => (a.rank - b.rank) || (a.alt ? 1 : 0) - (b.alt ? 1 : 0));
        r.tier = r.score >= TIER_KEEP ? 'keep' : (r.score >= TIER_TRANS ? 'trans' : 'low');

        if (slot === 'flower' || slot === 'plume') {
          r.keep = Math.min(Math.max(r.charsArr.length, 0), KEEP_MAX);
        } else {
          const firsts = r.charsArr.filter(x => x.rank === 1);
          const base = firsts.length ? firsts.length : Math.ceil(r.score);
          r.keep = Math.min(Math.max(base, 1), KEEP_MAX);
        }
      });

      rows = rows.filter(r => r.score >= TIER_TRANS);
      rows = mergeSwapGroup(slot, rows);
      rows.sort((a, b) => (b.score - a.score));
      bucket.slots[slot] = rows;
    });
  });

  return out;
}

/* 合并可互换主要属性（如暴击率 / 暴击伤害冠） */
function mergeSwapGroup(slot, rows) {
  const groups = SWAP_GROUPS[slot] || [];
  if (!groups.length) return rows;

  groups.forEach(g => {
    const ra = rows.find(r => r.stat === g.a);
    const rb = rows.find(r => r.stat === g.b);
    if (!ra || !rb) return;

    // 合并角色列表（同名角色取更高优先级、主推优先）
    const map = new Map();
    [...rb.charsArr, ...ra.charsArr].forEach(x => {
      const old = map.get(x.name);
      if (!old || x.rank < old.rank || (x.rank === old.rank && !x.alt && old.alt)) map.set(x.name, x);
    });
    const charsArr = Array.from(map.values())
      .sort((x, y) => (x.rank - y.rank) || ((x.alt ? 1 : 0) - (y.alt ? 1 : 0)));

    const nameSet = new Set(charsArr.map(x => x.name));
    const firstSet = new Set(charsArr.filter(x => x.rank === 1).map(x => x.name));

    const merged = {
      stat: g.a,
      swap: g.b,
      score: Math.max(ra.score, rb.score),
      tier: (ra.score >= TIER_KEEP || rb.score >= TIER_KEEP) ? 'keep'
          : (Math.max(ra.score, rb.score) >= TIER_TRANS ? 'trans' : 'low'),
      keep: Math.min(Math.max(firstSet.size || nameSet.size, 1), KEEP_MAX),
      charsArr,
    };
    rows = rows.filter(r => r.stat !== g.a && r.stat !== g.b);
    rows.push(merged);
  });
  return rows;
}

/* 主要属性显示名（含可互换标注） */
function statLabel(slot, r) {
  if (r.swap) return mainStatName(slot, r.stat) + ' / ' + mainStatName(slot, r.swap);
  if (r.stat === '_fixed') return slot === 'flower' ? '生命值（固定）' : '攻击力（固定）';
  return mainStatName(slot, r.stat);
}
function isSwap(r) { return !!r.swap; }

/* ============================================================
 * 游戏内「套装锁定方案」生成
 *
 * 规则依据（社区攻略实测 + 游戏内界面）：
 *   - 每种圣遗物套装至多预设 3 个自定义方案，多个方案在锁定时共同生效
 *   - 每个部位（含花 / 羽）都可分别设定主要属性与追加属性
 *   - 追加属性支持「★必须」；★只是【标记语义】（这条是某人明确点名要的），是否真按「必须」用由用户自己定；
 *     一组人合起来的 ★ 最多保留 4 条（SUB_REQ_MAX），与圣遗物最终 4 条追加属性对齐
 *   - 命中条数由系统按【组内支持度】给出推荐值（至少 N 条），该推荐值即最终值（页面不提供修改入口）
 *   - 「仅有 3 条追加属性的圣遗物，所需数量自动减 1」属游戏侧行为，本工具不模拟、不承诺
 *   - 重要属性相同但次要属性不同的角色可以合并（次要属性再按实际圣遗物适配到某个角色），
 *     此时需求角色会按次要属性【颜色分组】显示，便于照搬时区分
 *
 * 固定算法（结果可复现）：
 *   ① 角色分组：双方短列表（≤3 条）集合相同且无人工规则时容忍顺序差异；其他情况检查
 *      高优先需求。整组按完整链接约束，次要属性不同无所谓，最终由组内偏好分组区分。
 *   ② 主属性：花/羽固定；沙/杯/冠【逐部位独立合并】——组内每个角色的 rank1 主属性
 *      【全部保留】（合并只放宽条件，不允许吞掉某位角色的头号主属性），其余按
 *      「票数 × 优先级」降序补足，补到累计覆盖 ≥ MAIN_COVER 或总条数达 MAIN_MAX 为止
 *   ③ ★必需：组内【任一】角色标了「必选」的追加属性（并集），按标的人数与名次降序，
 *      最多 SUB_REQ_MAX（4）条；展示时按分组着色：1–2 个分组需要→多色★（需要它的角色一眼可辨），
 *      ≥3 个分组需要（或全组一致）→退化为单色★，需要它的角色放进悬停提示
 *   ④ 追加属性池：组内任一角色前 SUB_POOL_TOP 条需求（剔除与唯一主要属性冲突项）的并集——
 *      【池宽就是合并结果本身，不再收口】（池只是建议过滤条件，收口会把某位角色赖以筛装的词条砍掉）
 *   ⑤ 命中条数：系统按【组内支持度】推荐——N_rec = clamp(池里支持度 ≥ 50% 的条目数, 2, 3)，
 *      再取 N = min(N_rec, 池宽, SUB_MIN_HIT_MAX)；UI 文案是「推荐至少 N 条」，
 *      该推荐值即最终值（只在页面上展示，不提供手动修改入口）
 *   ⑥ 池内顺序：必需（★）→ 普通需求（组内过半、且非条件词条）→ 可选（◇ 条件词条 与 个别人要的）；档内按使用人数降序，
 *      人数相同按角色推荐里的名次（组内平均名次权重降序，打平时比平均原始名次），
 *      都相同才按游戏常规顺序（双暴 → 攻击 → 生命 → 防御 → 精通 → 充能）
 * ============================================================ */
const GAME_MAX_PRESET = 3;   // 游戏内每种套装至多 3 个自定义预设（仅作提示，工具侧不再硬限制）
const MAIN_MAX    = 3;       // 单部位主属性上限（条件过宽会「存伪」）；
                             // 仅约束「次要主属性补足」，rank1 保底不受其限制，故实际可能多于 3 条
const MAIN_COVER  = 0.7;     // 主属性取到累计覆盖该比例为止

/* 追加属性命中条数：不再恒定「至少两条」，改由系统按【组内支持度】推荐
 *   N_rec = clamp(池里「支持度 ≥ SUB_MIN_HIT_SUPPORT（50%）」的条目数, SUB_MIN_HIT_MIN, SUB_MIN_HIT_RECOMMEND_MAX)
 *   实际生效 N = min(N_rec, 池宽, SUB_MIN_HIT_MAX)；该值即最终值（页面只在只读展示，不提供修改入口）。
 *   注：「仅有 3 条追加属性的圣遗物，所需数量自动减 1」是游戏侧行为，本工具不模拟、不承诺。 */
const SUB_MIN_HIT_MIN = 2;          // 推荐值下限：至少推荐「命中 2 条」
const SUB_MIN_HIT_RECOMMEND_MAX = 3; // 推荐值上限：池里过半支持度的条目再多也只推荐 3 条
const SUB_MIN_HIT_SUPPORT = 0.5;    // 「支持度」阈值：组内 ≥ 半数角色的需求清单里有该词条
const SUB_MIN_HIT_MAX = 4;          // 推荐值硬上限（游戏内 N 取 1–4），实际还受池宽钳制

function cosSim(a, b) {
  let dot = 0, na = 0, nb = 0;
  SUB_STATS.forEach(s => {
    const x = a[s.id] || 0, y = b[s.id] || 0;
    dot += x * y; na += x * x; nb += y * y;
  });
  const d = Math.sqrt(na) * Math.sqrt(nb);
  return d ? dot / d : 0;
}

/* 角色需求相似度 = 纯【追加属性】余弦相似度（0–1）
 *   合并只看追加属性需求像不像：主C / 副C 都要双暴 + 攻击 → 相似度高，并为一套；
 *   辅助要充能 / 生命 / 精通 → 与输出流差异大，自动拆开。
 *   主要属性不参与相似度，而是【逐部位独立合并】（见 mergeMain）。
 *
 *   注：旧实现还掺了「三个部位主属性的 Jaccard」，但 mains[slot] 是 [{stat,op}]
 *   对象数组，new Set 按引用去重 → 不同角色的同名 stat 永不相等，该项恒为 0，
 *   等于从未生效。本次直接删掉，语义反而更干净。 */
function roleSimilarity(a, b) {
  return cosSim(a.subs, b.subs);
}



/* ---------- 重要属性 / 次要属性 ----------
 * 角色的追加属性需求是【有序】数组，且用 op 显式表达了「与上一条是否同等重要」：
 *   op === '=' → 与上一条同重要（数据里双暴就是这样并列的）
 *   其余        → 比上一条更低
 * 重要属性块取从第 1 条起沿 op='=' 延伸的前缀；但需求总数不超过 2 条时，
 * 两条都纳入核心，避免同一组两条需求仅因排列顺序不同而被拆开；之后再并入所有 ★必选。
 * 例：crit / critHp / critDef 三种预设的重要块都是 {暴击率, 暴击伤害}，
 *     次要属性则分别是 攻击力% / 生命值% / 防御力%。
 */
function coreSetOf(role) {
  const list = role.subList || [];
  const out = new Set();
  if (list.length <= 2) list.forEach(item => out.add(statIdOf(item)));
  for (let i = 0; i < list.length; i++) {
    out.add(statIdOf(list[i]));
    if (i + 1 >= list.length || list[i + 1].op !== '=') break;
  }
  (role.req || []).forEach(id => { const s = statIdOf(id); if (s) out.add(s); });
  return out;
}
function coreIntersect(a, b) {
  const s = new Set();
  a.forEach(id => { if (b.has(id)) s.add(id); });
  return s;
}

/* 一组角色里可以分出几种「次要属性偏好」：返回 [{ sig, roles, minor }]，少于 2 种返回 null
 *   —— 重要属性之外的前 2 条追加属性就是这位角色的次要偏好；偏好不同意味着合到同一套之后，
 *   圣遗物还要按实际次要属性二次分配（给最适配的那个人）。
 *   「把一组角色拆成偏好小队」这件事在池保底（mergeSubUniform）与上色（planColorGroups）
 *   两处都要用，所以抽出来共用，避免两处口径漂移。 */
function minorPreferenceGroups(group) {
  if (!group || group.length < 2) return null;
  const core = group.map(coreSetOf).reduce((acc, c) => coreIntersect(acc, c));
  const bySig = new Map();
  group.forEach(r => {
    const sig = (r.subList || []).map(statIdOf).filter(id => id && !core.has(id))
      .slice(0, 2).join(',');
    if (!bySig.has(sig)) bySig.set(sig, []);
    bySig.get(sig).push(r);
  });
  if (bySig.size < 2) return null;
  return [...bySig.keys()].sort().map(sig => ({
    sig,
    roles: bySig.get(sig),
    minor: sig.split(',').filter(Boolean),
  }));
}

/* 自动合并使用独立的需求视图，避免改动 coreSetOf 后连带改变配色 / 次要偏好分组。 */
function mergeItemsOf(role) {
  const byId = new Map();
  (role.subList || []).forEach(item => {
    const id = statIdOf(item);
    if (!id || byId.has(id)) return;
    byId.set(id, {
      id,
      op: item && item.op === '=' ? '=' : '>',
      opt: !!(item && typeof item === 'object' && item.opt),
    });
  });
  return [...byId.values()];
}

function mergeHeadOf(role, base = 2) {
  const items = mergeItemsOf(role);
  const head = new Set();
  const ordinary = items.filter(item => !item.opt);
  const initialCount = Math.min(base, ordinary.length);
  for (let i = 0; i < initialCount; i++) head.add(ordinary[i].id);
  let last = initialCount - 1;
  while (last >= 0 && last + 1 < ordinary.length && ordinary[last + 1].op === '=') {
    last++;
    head.add(ordinary[last].id);
  }
  (role.req || []).forEach(id => { if (statIdOf(id)) head.add(statIdOf(id)); });
  return head;
}

/* 高优先需求有足够重合即可；次要属性不同仍可合并。
 * base = 核心词条基准数（锁定方案 2 / 散件索引 3）。
 * 散件索引放宽：3 条基准下，核心 3 条里重合 2 条就算兼容（门槛取 base-1）；
 * 锁定方案的 2 条基准不受影响，仍要 2 条全重合。 */
function coreCanMerge(A, B, base = 2) {
  if (!A.size || !B.size) return false;
  let inter = 0;
  A.forEach(id => { if (B.has(id)) inter++; });
  if (!inter) return false;
  const need = Math.min(base >= 3 ? base - 1 : base, Math.min(A.size, B.size));
  return inter >= need && (inter / A.size) >= 0.5 && (inter / B.size) >= 0.5;
}

function sameShortNeedSet(a, b) {
  const aItems = mergeItemsOf(a).filter(item => !item.opt);
  const bItems = mergeItemsOf(b).filter(item => !item.opt);
  if (!aItems.length || !bItems.length || aItems.length > 3 || bItems.length > 3) return false;
  const aIds = new Set(aItems.map(item => item.id));
  return aIds.size === bItems.length && bItems.every(item => aIds.has(item.id));
}

function mergePairCompatible(a, b, base = 2) {
  const hasManualRules = a.subRuleSource === 'manual' || b.subRuleSource === 'manual';
  if (!hasManualRules && sameShortNeedSet(a, b)) return true;
  return coreCanMerge(mergeHeadOf(a, base), mergeHeadOf(b, base), base);
}

function clusterKey(group) {
  return group.roles.map(role => JSON.stringify([
    role.name || '',
    mergeItemsOf(role).map(item => [item.id, item.op, item.opt]),
    (role.req || []).map(statIdOf).sort(),
    role.subRuleSource || 'unset',
  ])).sort().join('|');
}

/* 完整链接聚类：预计算角色对兼容性与相似度，合并时以矩阵更新等价的组间结果，
 * 避免每轮重复遍历所有跨组角色对；排序、兼容判据与输入顺序 tie-break 保持不变。
 * 贪心只决定「先并谁」；合并完再做一遍确定性稳定化，把「合并先后」对成员归属的影响消掉。 */
function naturalClusters(roles, base = 2) {
  const inputOrder = new Map(roles.map((role, index) => [role, index]));
  const groups = roles.map(role => ({ roles: [role] }));
  const keys = groups.map(clusterKey);
  const compatible = groups.map(() => groups.map(() => true));
  const scores = groups.map(() => groups.map(() => 0));

  for (let i = 0; i < roles.length; i++) {
    for (let j = i + 1; j < roles.length; j++) {
      compatible[i][j] = compatible[j][i] = mergePairCompatible(roles[i], roles[j], base);
      scores[i][j] = scores[j][i] = roleSimilarity(roles[i], roles[j]);
    }
  }
  const roleCompat = compatible.map(row => row.slice());   // 单角色×单角色的兼容阵（后面会被合并矩阵覆写，先存一份）
  const roleKeys = keys.slice();                          // 单角色规范化签名（不用输入顺序）

  while (groups.length > 1) {
    let best = null;
    for (let i = 0; i < groups.length; i++) {
      for (let j = i + 1; j < groups.length; j++) {
        if (!compatible[i][j]) continue;
        const score = scores[i][j];
        const keyA = keys[i];
        const keyB = keys[j];
        const tieKey = keyA < keyB ? keyA + '\u001e' + keyB : keyB + '\u001e' + keyA;
        if (!best || score > best.score || (score === best.score && tieKey < best.tieKey)) {
          best = { i, j, score, tieKey };
        }
      }
    }
    if (!best) break;

    const merged = groups[best.i].roles.concat(groups[best.j].roles);
    merged.sort((a, b) => inputOrder.get(a) - inputOrder.get(b));
    groups[best.i] = { roles: merged };
    keys[best.i] = clusterKey(groups[best.i]);
    for (let k = 0; k < groups.length; k++) {
      if (k === best.i || k === best.j) continue;
      compatible[best.i][k] = compatible[k][best.i] =
        compatible[best.i][k] && compatible[best.j][k];
      scores[best.i][k] = scores[k][best.i] =
        Math.min(scores[best.i][k], scores[best.j][k]);
    }
    groups.splice(best.j, 1);
    keys.splice(best.j, 1);
    compatible.splice(best.j, 1);
    scores.splice(best.j, 1);
    compatible.forEach(row => row.splice(best.j, 1));
    scores.forEach(row => row.splice(best.j, 1));
  }

  /* 稳定化（消除「先并谁」的影响）：贪心先从最相似的一对开始并，可能会阻断别人的去处
   * （例：早柚 与 瑶瑶更相似先并成一个 2 人组，之后 早柚 因同组有 瑶瑶 而进不了「充能+攻击」组）。
   * 这里只根据兼容关系做确定性局部调整：
   *   - 两个组全兼容 → 并（组内兼容对子数 +|A|×|B|）
   *   - 一个角色能整体搬到另一个全兼容的组，且组内兼容对子数严格变多（目标组人数 ≥ 原组人数） → 搬
   * 每次取收益最大的动作；收益相同按规范化签名（角色 / 组签名，不含输入顺序）取最小。
   * 对子数严格上升 → 必定停止；结果不再取决于合并的先后。 */
  const buckets = groups.map(group => group.roles.map(role => inputOrder.get(role)).sort((x, y) => x - y));
  const bucketKey = bucket => bucket.map(idx => roleKeys[idx]).sort().join('\u001f');
  for (let guard = 0; guard < 10000; guard++) {
    const ck = buckets.map(bucketKey);
    let best = null;
    const consider = (gain, tie, action) => {
      if (!best || gain > best.gain || (gain === best.gain && tie < best.tie)) best = { gain, tie, action };
    };
    for (let i = 0; i < buckets.length; i++) {
      for (let j = i + 1; j < buckets.length; j++) {
        const A = buckets[i], B = buckets[j];
        let ok = true;
        for (let x = 0; x < A.length && ok; x++) {
          for (let y = 0; y < B.length; y++) if (!roleCompat[A[x]][B[y]]) { ok = false; break; }
        }
        if (!ok) continue;
        const tie = ck[i] < ck[j] ? ck[i] + '\u001e' + ck[j] : ck[j] + '\u001e' + ck[i];
        consider(A.length * B.length, tie, { type: 'merge', i, j });
      }
    }
    for (let a = 0; a < buckets.length; a++) {
      const A = buckets[a];
      if (A.length < 2) continue;
      for (let b = 0; b < buckets.length; b++) {
        if (b === a) continue;
        const B = buckets[b];
        for (const x of A) {
          if (!B.every(y => roleCompat[x][y])) continue;
          const gain = B.length - (A.length - 1);
          if (gain <= 0) continue;
          consider(gain, roleKeys[x] + '>' + ck[b], { type: 'move', a, b, x });
        }
      }
    }
    if (!best) break;
    if (best.action.type === 'merge') {
      buckets[best.action.i] = buckets[best.action.i].concat(buckets[best.action.j]);
      buckets.splice(best.action.j, 1);
    } else {
      const { a, b, x } = best.action;
      buckets[a] = buckets[a].filter(v => v !== x);
      buckets[b].push(x);
    }
  }

  return buckets.map(bucket => bucket.sort((x, y) => x - y).map(idx => roles[idx]));
}

/* ②-a 一组角色在某部位的主属性计票
 *   score = Σ(票数 × 优先级权重)，rank1 = 「曾经是某位角色头号主属性」的集合。
 *   纯函数：只看成员集合，与角色在数据里的先后顺序无关。 */
function mainTally(group, slot) {
  const score = new Map();
  const rank1 = new Set();
  group.forEach(r => {
    const list = r.mains[slot] || [];
    const ws = opWeights(list);
    list.forEach((m, i) => {
      score.set(m.stat, (score.get(m.stat) || 0) + ws[i]);
      if (i === 0) rank1.add(m.stat);   // 每个角色的头号主属性
    });
  });
  return { score, rank1 };
}

/* 主属性在同一部位内的声明顺序（MAIN_STATS 里固定不变的字典序）——同分时的稳定 tiebreak。
 * 不用角色顺序、不用 Map 插入顺序，保证「同一组成员集合 → 同一份结果」，可复现。 */
function mainStatOrder(slot, id) {
  const list = MAIN_STATS[slot] || [];
  const i = list.findIndex(s => s.id === id);
  return i < 0 ? list.length : i;
}
/* 计票结果 → 确定性排序：票数降序，同分按主属性声明顺序 */
function mainRanked(tally, slot) {
  return [...tally.score.entries()].sort((a, b) =>
    (b[1] - a[1]) || (mainStatOrder(slot, a[0]) - mainStatOrder(slot, b[0])));
}
/* 该组在该部位的 rank1 主属性（保留 mergeMain 的排序口径，供 mergePlans 保底复用） */
function rank1StatsOf(group, slot) {
  const tally = mainTally(group, slot);
  return mainRanked(tally, slot).filter(([st]) => tally.rank1.has(st)).map(([st]) => st);
}

/* ② 合并一组角色在某部位的主属性需求
 *   ① rank1 保底：组内【任何】角色的头号主属性都必须保留，不参与 MAIN_COVER / MAIN_MAX 截断
 *      ——合并是「放宽条件」，不能把某位角色的第一主属性直接吞掉（旧实现在大组里出现过
 *      rank1 被票数更高的次要主属性挤掉的情况）
 *   ② 其余（rank2 起）按「票数 × 优先级」降序补足，补到累计覆盖 ≥ MAIN_COVER 或总条数
 *      达 MAIN_MAX 为止
 */
function mergeMain(group, slot) {
  const tally = mainTally(group, slot);
  const arr = mainRanked(tally, slot);
  const total = arr.reduce((s, x) => s + x[1], 0) || 1;

  const kept = arr.filter(([st]) => tally.rank1.has(st));   // ① rank1 全留
  const out = kept.map(([st]) => st);
  let acc = kept.reduce((s, x) => s + x[1], 0);

  for (const [st, w] of arr) {                              // ② rank2 起补足
    if (tally.rank1.has(st)) continue;
    if (out.length >= MAIN_MAX || acc / total >= MAIN_COVER) break;
    out.push(st);
    acc += w;
  }
  return out;
}

/* 花/羽的主要属性（固定值），该词条不可能作为同部位的追加属性出现 */
const FIXED_MAIN = { flower: 'hp', plume: 'atk' };
/* 花/羽主属性的展示文案：写出【具体值】再标固定，而不是只写「固定」 */
const FIXED_MAIN_LABEL = { flower: '生命值（固定）', plume: '攻击力（固定）' };
const FIXED_MAIN_LABEL_EN = { flower: 'HP (fixed)', plume: 'ATK (fixed)' };
/* 界面用的花/羽固定主属性文案：跟随界面语言（导出走 _forceZh 时仍是中文，口径不变） */
function fixedMainLabel(slotId) {
  return d(FIXED_MAIN_LABEL[slotId] || FIXED_MAIN_LABEL.flower, FIXED_MAIN_LABEL_EN[slotId] || FIXED_MAIN_LABEL_EN.flower);
}

/* ---------- 追加属性池的【分层排序口径】（池生成与展示层共用同一份比较器） ----------
 *   一级：必需（★必需）→ 普通需求 → 可选（◇ 条件词条 与 仅个别人要的次要偏好）；
 *   二级：同档内按「组内使用人数」降序（支持度越高越靠前）；
 *   三级：人数相同按「组内平均名次权重」降序 —— 权重来自角色自己推荐里的名次
 *         （subWeights：第 1 名 1.0、其后按 SUB_RANK_DECAY 衰减，★ ×1.25、◇ ×OPT_W），
 *         即【角色 / 组内公认的重要度】，不是外部预设的通用顺序。
 *         单角色方案下人数恒相等，顺序因此完全等于该角色推荐的原始名次（与角色卡一致）。
 *   四级：权重打平（常见于 subRules.equal 标了「= 同等优先」的一组词条）时，比组内平均
 *         【原始名次】——越小越靠前，等于沿用数据源里写出来的先后，不另造顺序。
 *   五级：名次也相同（例如手动合并的散件方案，无角色组可统计）才退回游戏常规顺序：
 *         暴击率 → 暴击伤害 → 攻击力% → 生命值% → 防御力% → 元素精通 → 元素充能效率。
 *   「普通 / 可选」的界线 = 使用人数 ≥ 组内半数（与命中条数推荐值同一个支持度阈值）：
 *   全组过半都要的算普通需求，只有个别人要的次要偏好归可选，排在全组共有需求之后自然收尾。
 *   注：同一条目的档位 / 人数对整组唯一，因此同一角色群体的需求条目天然连续聚块，不会被别的档位插断。 */
const SUB_ORDER_FALLBACK = ['暴击率', '暴击伤害', '攻击力%', '生命值%', '防御力%', '元素精通', '元素充能效率'];
function subOrderRank() {
  if (!subOrderRank._m) {
    const names = (typeof SUB_STATS !== 'undefined' && SUB_STATS.length)
      ? SUB_STATS.map(s => s && s.name).filter(Boolean) : [];
    SUB_ORDER_FALLBACK.forEach(n => { if (!names.includes(n)) names.push(n); });
    subOrderRank._m = new Map(names.map((n, i) => [n, i]));
  }
  return subOrderRank._m;
}
function subOrderRankOf(id) {
  const m = subOrderRank();
  const n = (typeof subStatName === 'function') ? subStatName(id) : id;
  return m.has(n) ? m.get(n) : SUB_ORDER_FALLBACK.length + 1;
}
/* 「方案内角色算不算要这条词条」——只认角色的需求清单 subList（★必需 / 常规 / ◇条件词条都算） */
function subNeedCount(roles, id) {
  return (roles || []).filter(r => (r.subList || []).some(s => statIdOf(s) === id)).length;
}
function subOrderCtxOf(roles, reqIds, optIds) {
  const list = roles || [];
  const total = list.length;
  const reqSet = new Set(reqIds || []);
  const optSet = new Set(optIds || []);
  /* 组内平均名次权重：subWeights 已按「该角色推荐里的名次」算好（含 ★ / ◇ 修正），
   * 取平均即这组人对该词条的公认重要度。不在这位角色推荐里的词条权重为 0，自然垫底。 */
  const avgW = id => total
    ? list.reduce((s, r) => s + ((r.subs && r.subs[id]) || 0), 0) / total
    : 0;
  /* 组内平均【原始名次】：只统计「把该词条写进推荐」的角色，越小越靠前。
   * 用于权重打平（= 同等优先）时沿数据源写出的先后，不另造顺序；无人推荐时给大数垫底。 */
  const NO_RANK = 999;
  const avgRank = id => {
    let sum = 0, hit = 0;
    list.forEach(r => {
      const i = (r.subList || []).findIndex(s => statIdOf(s) === id);
      if (i >= 0) { sum += i; hit++; }
    });
    return hit ? sum / hit : NO_RANK;
  };
  return {
    total,
    tier(id) {
      if (reqSet.has(id)) return 0;
      if (optSet.has(id)) return 2;
      return (total > 0 && subNeedCount(list, id) * 2 >= total) ? 1 : 2;
    },
    count(id) { return subNeedCount(list, id); },
    weight(id) { return avgW(id); },
    rank(id) { return avgRank(id); },
  };
}
function subOrderCmp(a, b, ctx) {
  const ta = ctx.tier(a), tb = ctx.tier(b);
  if (ta !== tb) return ta - tb;
  const ca = ctx.count(a), cb = ctx.count(b);
  if (ca !== cb) return cb - ca;                            // 使用人数降序
  const wa = ctx.weight ? ctx.weight(a) : 0, wb = ctx.weight ? ctx.weight(b) : 0;
  if (Math.abs(wa - wb) > 1e-9) return wb - wa;             // 人数相同 → 组内重要度（推荐名次）降序
  const ra = ctx.rank ? ctx.rank(a) : 0, rb = ctx.rank ? ctx.rank(b) : 0;
  if (Math.abs(ra - rb) > 1e-9) return ra - rb;             // 权重打平（= 同等优先）→ 原始名次升序
  return subOrderRankOf(a) - subOrderRankOf(b);             // 都相同 → 游戏常规顺序兜底
}
function orderSubIds(ids, ctx) {
  return [...ids].sort((a, b) => subOrderCmp(a, b, ctx));   // ES2019+ 稳定排序，同键保持原相对次序
}

/* ---------- 套装件数需求（谁吃 4 件套 / 谁只吃 2 件套） ----------
 *   件数由角色的配装形态决定：单套 = 4 件套；多套 = 「任选两套散搭（2+2）」，本套装只需 2 件。
 *   同一角色对同一套装可能同时有 4 件套与 2+2 配装 → 两栏里都出现。
 *   展示形态：分栏只出现在【方案卡片内】（.gp-boardrow）—— 一栏「4 件套」、一栏「2 件套」；
 *   该方案没有 2 件套需求角色时不出现「2 件套」栏。
 *   ★ 为什么必须下沉到方案卡片：同一角色对同一套装可能有多套方案（重要属性不同 → 拆成多个候选），
 *     套装级把所有人的名字摊在一处，既没法对应到具体方案，也会让不同方案的分组互相覆盖。
 *     套装标题行（.set-head）不再列任何角色；方案卡片原先的「本方案角色（共 N 人）」计数行
 *     由本分栏取代（两栏人数之和 = 本方案角色数）。
 *   栏内按「次要属性偏好」的配色分组（同色 = 次要需求相同的一批人，见 planColorGroups），完整列出并按可用宽度折行；
 *   点某个角色 → 第二层属性小窗（#charAttrBox）看该角色在这套配装下的具体推荐属性；
 *   点分栏空白 → 弹窗（#charTipBox）分组分行列出【本方案】全部角色。
 *   角色顺序：首选 → 备选 → 2 件套（「两种形态都有（both）」的角色殿后）；同级内保持原始顺序。
 *   分组与顺序同源（pieceBoardGroupsOf 在【已排序名单】上切连续段），所以「共 N 人 M 组」里的 M
 *   就是栏内实际画出的段数，摘要 / 弹窗 / 复制文本三处顺序完全一致。
 *   渲染入口只有一个（pieceBoardHTML）—— 先前「套装标题里的全量角色 pill / 候选区顶部的
 *   独立件数分栏块 / 方案卡片里的角色 chips」三处重复列角色的做法已全部删除，只此一份，
 *   从根上消除多处不同步与排版走形。 */
/* 单角色的件数归属：'four' | 'two' | 'both' | ''（本套装无件数需求） */
function pieceNeedOf(b, name) {
  const n4 = !!(b && b.need4Chars && b.need4Chars.has(name));
  const n2 = !!(b && b.need2Chars && b.need2Chars.has(name));
  return n4 && n2 ? 'both' : (n4 ? 'four' : (n2 ? 'two' : ''));
}
/* 归栏：k = 'both'（两种形态都有配装）时两栏都出现；同一栏内同名只留一次 */
function pieceColsSplit(rows) {
  const four = [], two = [];
  const push = (arr, n) => { if (!arr.includes(n)) arr.push(n); };
  (rows || []).forEach(({ name, k }) => {
    if (k === 'four' || k === 'both') push(four, name);
    if (k === 'two' || k === 'both') push(two, name);
  });
  return { four, two };
}
/* 由方案桶取分栏：不传 names = 桶内全部角色（套装级），传了就只统计这批人（方案级） */
function pieceColsOf(b, names = null) {
  const list = names || (b && b.users ? Array.from(b.users.keys()) : []);
  return pieceColsSplit(list.map(n => ({ name: n, k: pieceNeedOf(b, n) })));
}
/* 分栏文案（纯文本）：恒中文（游戏内锁定界面是中文，复制 / 导出口径一致）——
 *   「4 件套：奥黛塔、托马　｜　2 件套：烟绯」；没有 2 件套需求角色时只有前一栏。 */
function pieceColsText(cols) {
  const parts = [];
  if (cols.four.length) parts.push('4 件套：' + cols.four.join('、'));
  if (cols.two.length) parts.push('2 件套：' + cols.two.join('、'));
  return parts.join('　｜　');
}
function pieceColsPlain(b, names = null) { return pieceColsText(pieceColsOf(b, names)); }
/* 栏内顺序：① 首选 → ② 备选 → ③ 2 件套（both：4 件套与 2+2 散搭都能用）殿后；④ 同级内保持原始顺序。
 *   alt 取方案桶里的 users（b.users: Map<name, {alt}>）；原始顺序取传进来的 names 次序。
 *   与 README / DESIGN / 页面说明里的「首选 → 备选 → 2 件套」完全同口径。 */
function pieceBoardOrder(b, names = null) {
  const cols = pieceColsOf(b, names);
  const idx = new Map((names || (b && b.users ? Array.from(b.users.keys()) : [])).map((n, i) => [n, i]));
  const rankOf = n => {
    const alt = !!(b && b.users && b.users.get(n) && b.users.get(n).alt);
    const both = pieceNeedOf(b, n) === 'both';
    const i = idx.has(n) ? idx.get(n) : 999;
    return (both ? 20000 : 0) + (alt ? 10000 : 0) + i;
  };
  const sortCol = a => a.slice().sort((x, y) => rankOf(x) - rankOf(y));   // 稳定排序，同键保持原相对次序
  return { four: sortCol(cols.four), two: sortCol(cols.two) };
}
/* 角色的「次要属性偏好签名」：重要属性（coreSetOf，双暴那类）之外的前 2 条追加属性。
 *   与 minorPreferenceGroups 的签名口径一致，供【分组数据缺失时兜底聚类】用：
 *   签名相同 = 次要需求相同 = 该合成一组。缺分组时靠它合组，绝不退化到「一人一组」。 */
function pieceMinorSigOf(role) {
  const core = coreSetOf(role);
  const ids = (role.subList || []).map(statIdOf).filter(id => id && !core.has(id)).slice(0, 2);
  return { sig: ids.join(','), minor: ids.map(subStatName).join(d('、', ', ')) };
}
/* 栏内分组：沿用方案卡片的配色分组（planColorGroups）——同色 = 同一份次要属性偏好。
 *   按 list（= pieceBoardOrder 排好的名次序）逐人归组；同一语义组即使被其他角色隔开也只显示为一组，
 *   组顺序按首位成员排名，组内成员顺序也保持排名。组间互斥且并集 = 名单（不重不漏）。
 *   ★ 退化修复：cands 传进来的就是【本方案自己】（方案级分栏），同一角色不会再被别的方案的分组
 *     覆盖（旧套装级实现里，教官 4 件套 23 人因此被切成了 23 段）；万一该方案确实没有分组数据
 *     （planColorGroups 返回 null：全组次要偏好一致 或 _group 缺失 / 不完整），一律按
 *     pieceMinorSigOf 的次要签名聚类 —— 签名相同的相邻人合并成一段，不会一人一组。 */
function pieceBoardGroupsOf(cands, list) {
  const meta = new Map();
  (cands || []).forEach(p => {
    if (!p) return;
    const groups = planColorGroups(p);
    if (groups) {
      groups.forEach(g => (g.names || []).forEach(n => {
        if (meta.has(n)) return;                       // 一个角色只认它第一次出现的分组
        const r = (g.roles || []).find(x => x.name === n);
        const fb = r ? pieceMinorSigOf(r) : { sig: '', minor: '' };
        meta.set(n, { color: g.color || null, minor: g.minor || g.minorStr || '', sig: g.sig || fb.sig });
      }));
      // 分组数据不完整（有人没被任何一组覆盖）时，缺的那些人按次要签名兜底
      (p._group || []).forEach(r => {
        if (meta.has(r.name)) return;
        const fb = pieceMinorSigOf(r);
        meta.set(r.name, { color: null, minor: fb.minor, sig: fb.sig });
      });
    } else {
      // 完全没有分组数据：按次要需求签名聚类（同签名 = 同组），而不是让每人各成一段
      (p._group || []).forEach(r => {
        if (meta.has(r.name)) return;
        const fb = pieceMinorSigOf(r);
        meta.set(r.name, { color: null, minor: fb.minor, sig: fb.sig });
      });
      (p.chars || []).forEach(n => {
        if (meta.has(n)) return;
        meta.set(n, { color: null, minor: '', sig: '' });    // 连角色对象都拿不到 → 归入「无次要需求」一组
      });
    }
  });
  const out = [], bySig = new Map();
  (list || []).forEach(n => {
    const m = meta.get(n) || { color: null, minor: '', sig: '' };
    const key = JSON.stringify([m.color, m.minor, m.sig]);
    let group = bySig.get(key);
    if (!group) {
      group = { color: m.color, minor: m.minor, sig: m.sig, names: [] };
      bySig.set(key, group);
      out.push(group);
    }
    group.names.push(n);
  });
  return out;
}
/* 角色属性小窗的 data 编码：套装 | 方案 key | 角色名（见 openCharAttr 的解析口径） */
function charAttrRaw(setName, planKey, name) {
  return `${setName}|${planKey}|${name}`;
}
/* 分栏渲染（页面唯一入口）：【方案卡片】里那一块「4 件套 / 2 件套」。
 *   只看本方案的角色（plan.chars）——同一角色对同一套装可能有多套方案，套装级摊在一起对应不上；
 *   本方案的角色集合 = 两栏并集（不重不漏），也就是原先那行「本方案角色（共 N 人）」。
 *   点角色 → 第二层属性小窗（data-char-tip）；点分栏空白 → 弹窗看本方案全量（data-piece-board）。 */
function pieceBoardHTML(setName, b, plan, cands = null) {
  const names = (plan && plan.chars) || [];
  if (!names.length) return '';
  const key = (plan && plan.key) || '';
  const main = (cands && cands.length) ? cands : [plan];
  const ord = pieceBoardOrder(b, names);
  const col = (ck, label, list) => {
    if (!list.length) return '';
    const groups = pieceBoardGroupsOf(main, list);
    const inner = groups.map(g => {
      const chips = g.names.map(n =>
        `<span class="pb-item${pieceNeedOf(b, n) === 'both' ? ' pb-both' : ''}"` +
        ` data-char-tip="${esc(charAttrRaw(setName, key, n))}" role="button" tabindex="0"` +
        ` onclick="event.stopPropagation();openCharAttr(this)"` +
        ` aria-label="${esc(t('点角色看该配装的具体推荐属性'))}">${esc(charName(n))}</span>`
      ).join('');
      const tip = g.minor ? ` title="${esc(tf('次要属性偏好：{x}', { x: g.minor }))}"` : '';
      return `<span class="pb-grp"${g.color ? ` style="--tc:${g.color}"` : ''}${tip}>${chips}</span>`;
    }).join('');
    return `<span class="pb-col pb-${ck}"><span class="pb-h">${esc(t(label))}</span>${inner}</span>`;
  };
  const html = col('four', '4 件套', ord.four) + col('two', '2 件套', ord.two);
  if (!html) return '';
  const tip = esc(t('点击查看全部需求角色'));
  return `<span class="piece-board" data-piece-board="${esc(setName)}" data-piece-plan="${esc(key)}"` +
    ` role="button" tabindex="0" onclick="openCharTip(this)" aria-label="${tip}" title="${tip}">${html}</span>`;
}

/* 角色组按实际宽度最多展示两行，剩余名字折叠为 +N。 */
function fitPieceBoardGroups(root = document) {
  root.querySelectorAll('.pb-grp').forEach(group => {
    const items = Array.from(group.querySelectorAll(':scope > .pb-item'));
    let more = group.querySelector(':scope > .pb-plus');
    if (!items.length) return;
    items.forEach(item => { item.hidden = false; });
    if (more) more.remove();

    const rowCount = () => {
      const visible = items.filter(item => !item.hidden);
      if (more) visible.push(more);
      return new Set(visible.map(item => Math.round(item.getBoundingClientRect().top))).size;
    };
    if (rowCount() <= 2) return;

    more = document.createElement('span');
    more.className = 'pb-plus';
    group.appendChild(more);
    let hidden = 0;
    for (let i = items.length - 1; i >= 0; i--) {
      items[i].hidden = true;
      hidden++;
      more.textContent = '+' + hidden;
      more.title = tf('本组还有 {n} 人', { n: hidden });
      if (rowCount() <= 2) break;
    }
    if (!hidden) more.remove();
  });
}

/* ③④⑤ 合并一组角色的追加属性条件 —— 【全方案唯一一份，五个部位共用】
 *   ① 冲突剔除：追加属性不可能与同部位主要属性相同。改为方案级统一后，只能剔除
 *      花 / 羽的固定主要属性（hp / atk，这两部位主要属性恒定）；其余部位的主要属性随
 *      方案而变，无法再逐部位剔除——这是「统一追加属性」换取一致性的固有取舍。
 *   ② ★必需：组内【任一】角色标了必选的词条（并集）——★只是【标记语义】（这条是某人明确点名
 *      要的），是否真在游戏里设成「必须」由用户自己定；一组人合起来最多保留 SUB_REQ_MAX（4）条
 *   ③ 追加属性池：组内任一角色前 SUB_POOL_TOP 条需求的并集（★ / ◇ 强制进池）
 *      ——【池宽就是合并结果本身，不再收口】：池只是给用户的建议过滤条件，收口会把某位角色
 *      赖以筛装的词条砍掉（旧实现收口到 5 条，正好也把排在池尾的 ★ 一起截断）
 *   ④ 池内顺序【分层排序】：必需（★）→ 普通需求（过半且非条件词条）→ 可选（◇ 与 个别人要的）；档内按组内使用人数降序，
 *      人数相同按组内平均名次权重（角色推荐里的名次）降序，权重也相同才退回游戏常规顺序。
 *      展示层 planSubOrder 用同一份比较器，保证「池里的顺序」=「页面上的顺序」
 *   ⑤ 命中条数：系统按【组内支持度】给推荐值——N_rec = clamp(池里支持度 ≥ 50% 的条目数, 2, 3)，
 *      N = min(N_rec, 池宽, SUB_MIN_HIT_MAX)；UI 文案为「推荐至少 N 条」，
 *      该推荐值即最终值，页面不再提供手动修改入口（需要更细的筛选请在游戏内自行调整）
 */
function mergeSubUniform(group) {
  const n = group.length;
  if (!n) return { required: [], pool: [], minHit: 0, opt: [] };
  const banned = new Set([FIXED_MAIN.flower, FIXED_MAIN.plume]);  // 花/羽主要属性固定，恒冲突

  // 条件词条（◇）：收集组内任一角色标为 opt 的词条，稍后强制保留进池（低优先但始终可见）
  const optIds = [];
  group.forEach(r => (r.subList || []).forEach(s => {
    const id = statIdOf(s);
    if (id && s.opt && !banned.has(id) && !optIds.includes(id)) optIds.push(id);
  }));

  const avgW = id => group.reduce((s, r) => s + (r.subs[id] || 0), 0) / n;

  /* ② ★必需：组内任一角色标了必选的词条（并集）——合并只放宽条件，不吞掉某个人的必需项；
   *    标的人数越多、名次越靠前的排越前（展示层据此分组着色）。
   *    硬上限 SUB_REQ_MAX：★ 只是「标记语义」，一组人合起来超过 4 条就失去了标记的区分度，
   *    只保留最重要的前 4 条（人数 → 平均名次权重）。 */
  const reqCnt = new Map();
  group.forEach(r => new Set(r.req || []).forEach(raw => {
    const id = statIdOf(raw);
    if (!id || banned.has(id)) return;
    reqCnt.set(id, (reqCnt.get(id) || 0) + 1);
  }));
  const required = [...reqCnt.entries()]
    .sort((a, b) => (b[1] - a[1]) || (avgW(b[0]) - avgW(a[0])))
    .map(([id]) => id)
    .slice(0, SUB_REQ_MAX);

  /* ③ 追加属性池：组内任一角色前 SUB_POOL_TOP 条需求的并集；【池宽就是并集本身，不再收口】
   *    （池只是建议过滤条件，收口会把某位角色赖以筛装的词条砍掉） */
  const poolIds = [], inPool = new Set();
  group.forEach(r => (r.pool || []).forEach(p => {
    const id = statIdOf(p);
    if (!id || banned.has(id) || inPool.has(id)) return;
    inPool.add(id); poolIds.push(id);
  }));
  /* ★必需与 ◇条件词条【强制进池】：★可能排名在 SUB_POOL_TOP 之外，◇是带前提的推荐但也要常在 */
  required.forEach(id => { if (!inPool.has(id)) { inPool.add(id); poolIds.push(id); } });
  optIds.forEach(id => { if (!inPool.has(id)) { inPool.add(id); poolIds.push(id); } });
  if (!poolIds.length) return { required: [], pool: [], minHit: 0, opt: [] };  // 只挑主要属性，追加属性不限

  /* ④ 排序【分层口径】：必需（★）→ 普通需求（过半且非条件词条）→ 可选（◇ 与 个别人要的）；档内按组内使用人数降序，
   *    人数相同按组内平均名次权重（角色推荐里的名次）降序，权重也相同才退回游戏常规顺序。
   *    与展示层 planSubOrder 共用同一份比较器，避免「池里的顺序」与「页面上的顺序」漂移。 */
  const ctx = subOrderCtxOf(group, required, optIds);
  const pool = orderSubIds(poolIds, ctx);

  /* ⑤ 命中条数【推荐值】：池里「使用人数 ≥ 组内半数」的条目数，钳到 2–3 条得 N_rec，
   *    再取 N = min(N_rec, 池宽, 4)。这是系统给出的推荐值，也是【最终值】——
   *    页面不再提供下拉修改入口（需要更细 / 更宽的筛选请在游戏内自行调整）。 */
  const shared = pool.filter(id => ctx.total > 0 && ctx.count(id) * 2 >= ctx.total).length;
  const rec = Math.min(Math.max(shared, SUB_MIN_HIT_MIN), SUB_MIN_HIT_RECOMMEND_MAX);
  return { required, pool, minHit: Math.min(rec, pool.length, SUB_MIN_HIT_MAX), opt: optIds };
}

/* 融合两份追加属性条件（手动合并方案时用；仅在没有角色组、无法重算权重时兜底）：
 *   ★必需取并集（合并只放宽条件：任一份标了必需就保留，再按 SUB_REQ_MAX 收口）、追加属性池取并集；
 *   ★ 放在池首（与 mergeSubUniform 同一口径）；命中条数回到推荐值下限（手动合并等于重新起一套） */
function fuseSub(a, b) {
  if (!a) return b;
  if (!b) return a;
  const required = [...new Set([...a.required, ...b.required])].slice(0, SUB_REQ_MAX);
  const opt = [...new Set([...(a.opt || []), ...(b.opt || [])])];
  const optSet = new Set(opt);
  // 并集【不再收口】；★必需与条件词条（◇）都强制进池，随后统一分层排序
  const poolIds = [], inPool = new Set();
  [...a.pool, ...b.pool, ...required, ...opt].forEach(id => {
    if (!id || inPool.has(id)) return;
    inPool.add(id); poolIds.push(id);
  });
  /* 手动合并时没有角色组、统计不出使用人数 → 用「必需 → 普通 → 可选 + 游戏常规顺序」的稳定排序兜底 */
  const ctx = {
    total: 0,
    tier: id => (required.includes(id) ? 0 : (optSet.has(id) ? 2 : 1)),
    count: () => 0,
    weight: () => 0,   // 无角色组 → 统计不出名次权重，档内直接落到游戏常规顺序
    rank: () => 0,
  };
  const pool = orderSubIds(poolIds, ctx);
  if (!pool.length) return { required: [], pool: [], minHit: 0, opt: [] };
  return { required, pool, opt, minHit: Math.min(SUB_MIN_HIT_MIN, pool.length) };
}

/* 一组角色 -> 候选方案（追加属性条件全方案统一） */
function planFromGroup(group) {
  const mains = {};
  SLOTS.forEach(sd => {
    // 花 / 羽主要属性固定，游戏内只能设追加属性
    mains[sd.id] = (sd.id === 'flower' || sd.id === 'plume') ? null : mergeMain(group, sd.id);
  });
  const names = group.map(r => r.name);
  return {
    kind: 'chars',
    key: 'g:' + [...names].sort().join('+'),
    chars: names,
    sub: mergeSubUniform(group),
    mains,
    _group: group,          // 保留原始角色组，供手动合并时重算权重
  };
}

/* 把若干候选方案手动合并成一套（不再涉及槽位分配） */
function mergePlans(list) {
  const ps = list.filter(Boolean);
  if (!ps.length) return null;
  if (ps.length === 1) return ps[0];

  const groups = ps.flatMap(p => p._group || []);
  const nonGroup = ps.filter(p => !(p._group && p._group.length));

  // 角色类：用合并后的原始角色组重算，权重最准；规则类：按 fuseSub 逐份融合
  let acc = groups.length ? mergeSubUniform(groups) : null;
  const rest = acc ? nonGroup : nonGroup.slice(1);
  if (!acc && nonGroup.length) acc = nonGroup[0].sub;
  rest.forEach(p => { acc = fuseSub(acc, p.sub); });

  /* 主要属性【逐部位独立合并】：
   *   ① rank1 先保底——本方案里所有角色的头号主属性必须保留（与 mergeMain 同一口径），
   *      不参与 MAIN_MAX 截断
   *   ② 有角色组时按「票数 × 优先级」重算（与自动合并同一套规则，权重最准），再并入
   *      规则类方案指定的主要属性
   *   ③ 其余条目补齐到 MAIN_MAX 后截断——避免手动「并入…」越并越宽、最后宽到等于「不限」 */
  const mains = {};
  SLOTS.forEach(sd => {
    if (sd.id === 'flower' || sd.id === 'plume') { mains[sd.id] = null; return; }
    const seen = new Set(groups.length ? mergeMain(groups, sd.id) : []);
    ps.forEach(p => (p.mains[sd.id] || []).forEach(id => seen.add(id)));
    // mergeMain 已把 rank1 排在队首，保底长度取「rank1 条数」与 MAIN_MAX 的较大者
    const base = groups.length ? rank1StatsOf(groups, sd.id).length : 0;
    mains[sd.id] = [...seen].slice(0, Math.max(MAIN_MAX, base));
  });

  const rules = ps.filter(p => p.kind === 'rule');
  return {
    kind: rules.length === ps.length ? 'rule' : 'chars',
    key: mergeResultKey(ps.map(p => p.key)),
    chars: ps.flatMap(p => p.chars || []),
    ruleName: rules.length ? rules.map(r => r.ruleName).join(' + ') : '',
    ruleDesc: '',
    mergedCount: ps.length,
    merged: ps.map(p => p.key),
    sub: acc || { required: [], pool: [], minHit: 0 },
    mains,
    _group: groups.length ? groups : null,
  };
}

/* 角色在某套装下，由「使用该套装的配装组」提供词条需求；
 * 若没有配装组用到该套装（例如只在别处被引用），回落到主推配装 */
function pickBuild(c, setName) {
  const list = c.builds || [];
  if (!list.length) return null;
  const use = setName ? list.filter(b => (b.sets || []).includes(setName)) : [];
  const pool = use.length ? use : list;
  return pool.find(b => b.priority === 'main') || pool[0];
}

function toRoles(charList, setName) {
  const seen = new Set();
  return charList
    .filter(c => { if (seen.has(c.name)) return false; seen.add(c.name); return true; })
    .map(c => {
      const b = pickBuild(c, setName) || { main: {}, subs: [] };
      return {
        name: c.name,
        mains: {
          sands:   (b.main.sands   || []).map(m => ({ stat: m.stat, op: m.op || '>' })),
          goblet:  (b.main.goblet  || []).map(m => ({ stat: m.stat, op: m.op || '>' })),
          circlet: (b.main.circlet || []).map(m => ({ stat: m.stat, op: m.op || '>' })),
        },
        subs: subWeights(b.subs),   // 名次权重向量（用于相似度 / 评分）
        subList: b.subs || [],      // 原始词条（含 op），供追加属性池按重要度打分
        req:  reqSubs(b.subs),      // ★必选标记
        subRuleSource: (b.subRules && b.subRules.source) || 'unset',
        pool: poolSubs(b.subs),     // 追加属性池
      };
    });
}

/* ============================================================
 * 候选方案生成（本次改造的核心管道）
 *   不再有「几个槽位」的概念：按追加属性需求把角色聚成若干候选，
 *   散件 / 过渡规则也作为候选同权参与，之后由用户合并 / 挑选。
 * ============================================================ */

/* 生成某套装的全部候选方案 = 角色自然分组 + 启用的散件 / 过渡规则 */
function buildPlanCandidates(charList, setName) {
  const roles = toRoles(charList, setName);
  const cands = roles.length ? naturalClusters(roles).map(planFromGroup) : [];
  activeKeepRules().forEach(r => cands.push(ruleToPlan(r)));
  return cands;
}

/* 手动合并后生成的方案 key：由成员 key 排序拼接而成，可复算（拆回时靠它定位） */
function mergeResultKey(keys) {
  return 'm:' + [...keys].sort().join('|');
}
/* 一个候选的「原始成员 key」：已被合并过的方案展开回它的成员，方便继续往里并 */
function baseKeysOf(p) {
  return (p && p.merged && p.merged.length) ? p.merged.slice() : [p.key];
}

/* 套用用户的手工覆盖（把若干候选并为一套）→ 得到最终要展示的方案列表 */
function applyPlanOverlay(setName, cands) {
  const cfg = (state.planCfg && state.planCfg[setName]) || null;
  if (!cfg || !Array.isArray(cfg.merge) || !cfg.merge.length) return cands;
  const byKey = new Map(cands.map(c => [c.key, c]));
  const consumed = new Set();
  const out = [];
  cfg.merge.forEach(keys => {
    const members = (keys || []).map(k => byKey.get(k)).filter(Boolean);
    if (members.length < 2) return;   // 成员已不存在（改了配装 / 阈值）→ 该合并自动失效
    const merged = mergePlans(members);
    if (merged) {
      out.push(merged);
      members.forEach(m => consumed.add(m.key));
      byKey.set(merged.key, merged);   // 允许后续组再把它并进去（链式合并）
    }
  });
  cands.forEach(c => { if (!consumed.has(c.key)) out.push(c); });
  return out;
}

/* ---------- 候选展示顺序：人数优先 + 属性相似聚拢 ----------
 *   WHY：聚类只负责「谁和谁能合」，产出顺序是合并过程的副产物 —— 会出现
 *       「后面一组人反而更多」「需求相近的两组被夹开」。展示顺序单独整理，不改分组与判据。
 *   口径（确定性，不依赖角色输入顺序）：
 *     ① 先按组内角色数降序分档 —— 人数最多的组恒在最前；
 *     ② 每档内做最近邻链：先挑与上一档最后一组最相似的一组（让跨人数的相似需求相邻），
 *        之后反复挑与「刚排下的一组」最相似者；相似度相同按 key 排序；
 *     ③ 相似度 = 两组追加属性名次权重向量（组内平均）的余弦，与 roleSimilarity 同口径；
 *        毫无共同词条（相似度全 0）时退回 key 顺序，至少保证稳定。
 *     散件 / 过渡规则没有角色需求、也谈不上「人数组」：保持原相对顺序排在最后。
 *   只影响展示 / 导出顺序，不改变方案自身内容。 */
function planSubCentroid(p) {
  const roles = (p && p._group) || [];
  if (!roles.length) return null;
  const vec = {};
  roles.forEach(r => {
    const w = r.subs || {};
    Object.keys(w).forEach(id => { vec[id] = (vec[id] || 0) + w[id] / roles.length; });
  });
  return vec;
}
function orderPlanCandidates(list) {
  const EPS = 1e-9;
  const byKey = (a, b) => (a.p.key < b.p.key ? -1 : (a.p.key > b.p.key ? 1 : 0));
  const rules = [];
  const charPlans = [];
  (list || []).forEach(p => {
    (p && p.kind === 'rule' ? rules : charPlans).push({
      p,
      size: ((p && p.chars) || []).length,
      vec: planSubCentroid(p),
    });
  });
  if (charPlans.length < 2) return (list || []).slice();

  const tiers = new Map();
  charPlans.forEach(e => {
    if (!tiers.has(e.size)) tiers.set(e.size, []);
    tiers.get(e.size).push(e);
  });
  const sizes = [...tiers.keys()].sort((a, b) => b - a);

  const out = [];
  let lastVec = null;
  sizes.forEach(size => {
    const pool = tiers.get(size).slice();
    while (pool.length) {
      let best = -1;
      let bestScore = -Infinity;
      pool.forEach((e, i) => {
        let score;
        if (lastVec) score = cosSim(lastVec, e.vec || {});
        else {
          // 首档尚无参照：从「同档里最居中」的一组起链，避免按 key 起头把相似组夹开
          score = pool.reduce((s, o) => s + (o === e ? 0 : cosSim(e.vec || {}, o.vec || {})), 0);
        }
        const tie = best < 0 || byKey(e, pool[best]) < 0;
        if (score > bestScore + EPS || (Math.abs(score - bestScore) <= EPS && tie)) {
          best = i;
          bestScore = score;
        }
      });
      const picked = pool.splice(best, 1)[0];
      out.push(picked.p);
      lastVec = picked.vec;
    }
  });
  return out.concat(rules.map(e => e.p));
}

/* ============================================================
 * 散件 / 过渡 保留规则
 *   与具体角色无关，用于保留高价值散件（稀有主要属性）或过渡 2 件套胚子。
 *   每条启用的规则会转成一份候选方案，与角色聚类结果【同权】参与后续合并 / 采纳。
 * ============================================================ */
/* 规则可编辑字段（内置覆盖与自定义规则共用） */
const KR_EDITABLE = ['name', 'desc', 'slot', 'mains', 'required', 'pool'];
/* 取（必要时创建）内置规则的覆盖层 */
function krOverrides() {
  if (!state || !state.keepRules) return {};
  if (!state.keepRules.overrides || typeof state.keepRules.overrides !== 'object') {
    state.keepRules.overrides = {};
  }
  return state.keepRules.overrides;
}
/* 取某内置规则的用户覆盖（没有就是没改过） */
function keepRuleOverride(id) {
  return krOverrides()[id] || null;
}
function allKeepRules() {
  const custom = (state && state.keepRules && Array.isArray(state.keepRules.custom))
    ? state.keepRules.custom : [];
  // 内置规则先套用用户的修改覆盖（overrides 里没有该 id = 保持出厂设置）
  const builtin = KEEP_RULES.map(r => {
    const ov = keepRuleOverride(r.id);
    return ov ? { ...r, ...ov, builtin: true } : r;
  });
  return [...builtin, ...custom];
}
function keepRuleEnabled(id) {
  return !!(state && state.keepRules && Array.isArray(state.keepRules.enabled)
    && state.keepRules.enabled.includes(id));
}
/* 启用的散件 / 过渡 保留规则（不再有槽位预算限制，全部转为候选） */
function activeKeepRules() {
  if (!state || !state.keepRules) return [];
  return allKeepRules().filter(r => keepRuleEnabled(r.id));
}
/* 规则 -> 候选方案（规则本就是单份追加属性条件，天然符合「全方案统一」） */
function ruleToPlan(rule) {
  const banned = new Set([FIXED_MAIN.flower, FIXED_MAIN.plume]);  // 花/羽主要属性固定，恒冲突
  const mains = {};
  SLOTS.forEach(sd => {
    // 花 / 羽主要属性固定，游戏内只能设追加属性
    if (sd.id === 'flower' || sd.id === 'plume') { mains[sd.id] = null; return; }
    // 命中的部位取规则指定的主要属性，其余部位为「不限」（[]）
    mains[sd.id] = (rule.slot === sd.id) ? (rule.mains || []).slice() : [];
  });
  return {
    kind: 'rule',
    key: 'r:' + rule.id,
    chars: [],
    ruleName: rule.name,
    ruleDesc: rule.desc || '',
    sub: (() => {
      const required = (rule.required || []).filter(id => !banned.has(id)).slice(0, SUB_REQ_MAX);
      const pool = (rule.pool || []).filter(id => !banned.has(id));
      // 规则本就没有角色组、算不出支持度：推荐值取下限（至少 2 条），可在方案卡片上单独调整
      return { required, pool, minHit: Math.min(SUB_MIN_HIT_MIN, pool.length), opt: [] };
    })(),
    mains,
    _group: null,
  };
}

/* 命中条数出口统一处理：所有方案一律取【系统推荐值】（按组内支持度算出，即为最终值），
 *   页面只读展示、不提供修改入口，所以这里只做「按池宽钳制」的兜底——
 *   池里只有 3 条时不可能要求命中 4 条。历史存档里旧的 cfg.minHit 覆盖值一律忽略。 */
function applyMinHit(setName, list) {
  list.forEach(p => {
    const pool = (p.sub && p.sub.pool) || [];
    if (!pool.length) { if (p.sub) p.sub.minHit = 0; return; }   // 只挑主要属性 → 追加属性不限
    const rec = (p.sub && p.sub.minHit) || SUB_MIN_HIT_MIN;      // 系统推荐值（mergeSubUniform / ruleToPlan 给出）
    // 深拷贝一份再改，避免污染 buildPlanCandidates 缓存出来的同一对象
    p.sub = { ...p.sub, minHit: Math.min(rec, pool.length) };
  });
  return list;
}

/* 取 / 算某套装：候选方案 →（套用手工合并）→（按人数 + 相似度排展示顺序）→（套用命中条数调整），
 * 渲染与导出共用同一结果 */
function setCandidates(chars, setName) {
  return applyMinHit(setName, orderPlanCandidates(
    applyPlanOverlay(setName, buildPlanCandidates(chars, setName))));
}
function adoptedPlans(chars, setName) {
  const cfg = (state.planCfg && state.planCfg[setName]) || null;
  const hide = new Set((cfg && cfg.hide) || []);
  return setCandidates(chars, setName).filter(p => !hide.has(p.key));
}
/* 便捷入口：按套装名 + 当前界面参数重算候选（界面事件与导出共用，保证与页面一致） */
function candsOfSet(setName) {
  const el = $('#planAltBuild');
  const b = computePlan(el ? el.checked : true).get(setName);
  if (!b) return [];
  const chars = state.characters.filter(c => c.enabled && b.users.has(c.name));
  return setCandidates(chars, setName);
}

/* 次要属性分组的配色（深色背景上可读的柔和色，按顺序稳定分配） */
const GROUP_COLORS = ['#5fa8e8', '#5fd39a', '#ff9f5a', '#b98cff',
                      '#f5dfa6', '#7fd6cf', '#ff8a9c', '#a5d66a'];

/* 把一个方案的需求角色按「次要属性偏好」分组，给每组分配一个稳定颜色
 *   背景：合并放宽后，重要属性（如双暴）相同、次要属性（攻击% / 生命% / 防御%）
 *   不同的角色会并进同一套方案——他们的圣遗物要按实际次要属性分别给到适配的角色。
 *   颜色同时用在【角色名】、【追加属性】和【主要属性】上（主要属性见 mainColorMarks），
 *   同色即可对应，不需要额外图例。
 *   次要属性完全一致时不分组（返回 null），避免无意义的色块。
 *   _group 经 mergePlans 继续传递，所以手工合并后的方案同样能分组；
 *   散件规则方案 _group 为 null，自然不分组。
 */
function planColorGroups(p) {
  const g = p._group;
  const prefs = g ? minorPreferenceGroups(g) : null;
  if (!prefs) return null;
  return prefs.map((x, i) => ({
    color: GROUP_COLORS[i % GROUP_COLORS.length],
    roles: x.roles,
    names: x.roles.map(r => r.name),
    sig: x.sig,                                    // 次要属性偏好签名（分组聚类 / 合组判据的唯一依据）
    minor: x.minor.map(subStatName).join(d('、', ', ')) || d('无次要需求', 'no secondary priority'),
  }));
}

/* ── 分组着色：逐组打色点（追加属性 / 主要属性共用这一份辅助函数与退化规则）──
 * 旧口径：一条属性有多个分组需要时，只取 owners[0] 那一组的颜色 —— 其余分组等于没有提示；
 *   本工具的合并逻辑允许「次要属性偏好不同的角色并进同一套方案」，一条属性被多个分组同时需要
 *   是常见情况，只标一组会把信息丢掉。
 * 新口径：一颗色点 = 一个分组，色点色 = 该分组在卡片上的角色名色（同色即可对应，无需图例）。
 * 退化规则（追加属性与主要属性同一套，理由见 docs/DESIGN.md「属性分组着色」一行）：
 *   · 需要它的分组 0 个，或所有分组都要（全组共享）→ 不着色：没有区分价值
 *   · 1 个分组 → 单色（沿用旧版单色 chip / 单颗色点，观感与改造前完全一致）
 *   · 2–3 个分组 → 逐组一颗色点（多色 chip）
 *   · ≥4 个分组 → 不着色 + 「N 组需要」角标（与 ★ 的 >2 组退化同一思路）
 * 阈值为什么是 4 而不是沿用 ★ 的 2：色点上限 GROUP_MARK_MAX = 3 颗，再多 chip 会明显变长、
 *   颜色也难一眼数清；1–3 组是实际数据里的绝对主流（见诊断报告），值得逐组区分，
 *   因此把「逐组上色」的上界从 2 抬到 3，只把 ≥4 组（长尾）退化成角标。
 * dotCls：色点元素的类名（追加属性 gp-sub-mark / 主要属性 gp-main-mark，形状同款）。
 * total：本方案的分组总数；marks：需要该属性的分组 [{color, who}]（调用方已剔除「全组共享」）。
 * 返回 { n, mode, dots, badge }，mode ∈ none | single | multi | overflow。 */
const GROUP_MARK_MAX = 3;             // 单 chip 色点上限：超过即退化为「N 组需要」角标
function groupMarkPlan(marks, total, dotCls) {
  const list = marks || [];
  const n = list.length;
  const cls = dotCls || 'gp-grp-mark';
  if (!n || (total > 1 && n >= total)) return { n, mode: 'none', dots: '', badge: '' };
  const dots = list.map(m => `<i class="${cls}" style="--tc:${m.color}"></i>`).join('');
  if (n === 1) return { n, mode: 'single', dots, badge: '' };
  if (n <= GROUP_MARK_MAX) return { n, mode: 'multi', dots, badge: '' };
  return { n, mode: 'overflow', dots: '', badge: `<i class="gp-hn gp-gn">${esc(tf('{n} 组需要', { n }))}</i>` };
}

/* 追加属性的【展示顺序 + 着色】——颜色不再单独占一块图例，直接打在属性上。
 *   排序：① 必需（★必需）→ ② 普通需求（组内过半、且非条件词条）→ ③ 可选（◇ 条件词条 与 个别人要的次要偏好）
 *   档内按「组内使用人数」降序；人数相同按「组内平均名次权重」降序 —— 即角色推荐里的重要度名次，
 *   权重也相同才退回游戏常规顺序（暴击率 → 暴击伤害 → 攻击力% → 生命值% → 防御力% → 元素精通 → 元素充能效率）。
 *   与池生成 mergeSubUniform 共用同一份比较器（subOrderCmp），「池里的顺序」=「页面上的顺序」。
 *   ★ 的分组命中数（starColors.length）同时决定展示形态：
 *     1–2 组 → 多色★（每个分组一颗星，星色同于角色名）；>2 组 → 退化为单色★
 *   非 ★ 的「分组专属」词条形态由 groupMarkPlan（上方）统一裁决：
 *     1 组 → 单色 chip；2–3 组 → 逐组一颗色点；≥4 组 → 不着色 + 「N 组需要」角标
 *   例：★<蓝>★</蓝><绿>★</绿>元素充能效率 | <蓝>攻击力%</蓝> <绿>生命值%</绿>
 *   —— 前面是全组都要的，后面才是只有部分角色要的，照搬时按颜色给到对应的人。 */
function planSubOrder(p) {
  const sub = (p && p.sub) || { required: [], pool: [], opt: [] };
  const req = new Set(sub.required || []);
  const optSet = new Set(sub.opt || []);
  const ids = (sub.pool || []).map(statIdOf).filter(Boolean);
  const groups = planColorGroups(p);
  // 从各角色的归一化 subs 里收集「条件词条 → 理由」，供方案页浮窗展示
  const rolesForNote = groups ? groups.flatMap(g => g.roles) : (p._group || []);
  const optNoteOf = {};
  rolesForNote.forEach(r => (r.subList || []).forEach(s => {
    const id = statIdOf(s);
    if (id && s.opt && s.optNote && !optNoteOf[id]) optNoteOf[id] = s.optNote;
  }));
  // 关联角色数：点开属性小窗要说明「谁要它」，也是 chip 强化显示（优先度较高）的依据。
  // 以角色自己的需求清单 subList 为准——★必需 / 常规 / 条件词条都算「这位角色要它」。
  const allRoles = p._group || [];
  const needCnt = (list, id) => list.filter(r => (r.subList || []).some(s => statIdOf(s) === id)).length;
  // 无分组（散件 / 过渡保留规则方案）：没有分组色可言，marks 恒为空、groupCount 为 0 → 一律不着色
  if (!groups) return ids.map(id => ({ id, req: req.has(id), opt: optSet.has(id), optNote: optNoteOf[id] || '', color: null, owners: null, shared: true, starColors: [], marks: [], groupCount: 0, needCount: needCnt(allRoles, id) }));

  const everyone = groups.flatMap(g => g.roles);
  // 全组里把某词条当「常规需求」（非 opt）的角色——用于判断 ◇ 是否纯条件项
  const regIds = new Set();
  everyone.forEach(r => (r.subList || []).forEach(s => { const id = statIdOf(s); if (id && !s.opt) regIds.add(id); }));
  const avgW = (roles, id) => roles.reduce((s, r) => s + (r.subs[id] || 0), 0) / (roles.length || 1);
  const items = ids.map(id => {
    const owners = [];
    groups.forEach((g, i) => {
      if (g.roles.some(r => (r.pool || []).some(x => statIdOf(x) === id))) owners.push(i);
    });
    /* ★：哪些分组里有人把它标成「必需」——星色与角色名同色，一眼看出这条要给谁。
     * 命中 >2 组说明是大多数人共有的需求，不逐组区分（渲染层退化） */
    const isReq = req.has(id);
    const starColors = [];
    if (isReq) groups.forEach(g => {
      if (g.roles.some(r => (r.req || []).some(x => statIdOf(x) === id))) {
        starColors.push({ color: g.color, who: g.names.join('、') });
      }
    });
    // 条件词条（◇）：仅当组内所有人都只把它当 opt（无人当常规需求）时才标，避免把「多数人真要、个别带前提」的词条误标为条件
    const isOpt = optSet.has(id) && !regIds.has(id) && !isReq;
    // 没人「明确」要（例如并入散件规则带来的词条）时按共有处理，不给颜色
    const shared = owners.length === 0 || owners.length >= groups.length;
    /* 分组色点：需要它的分组【逐个】各一颗色点（不再只取 owners[0] 那一组的颜色）。
     *   0 组需要 / 全组共享 / ≥4 组退化等情形统一交给 groupMarkPlan 裁决（与主要属性同一辅助函数）。 */
    const marks = shared ? [] : owners.map(i => ({ color: groups[i].color, who: groups[i].names.join('、') }));
    return {
      id, req: isReq, opt: isOpt, optNote: optNoteOf[id] || '', starColors, shared, marks,
      groupCount: groups.length,
      color: shared ? null : groups[owners[0]].color,   // 只有 1 个分组需要时的整片同色底（观感与旧版一致）
      owners: shared ? null : owners,
      needCount: needCnt(everyone, id),
    };
  });
  /* 分层排序（与池生成 mergeSubUniform 同源，口径一致）：
   *   必需（★）→ 普通需求（组内过半、且非条件词条）→ 可选（◇ 条件词条 与 个别人要的）；
   *   档内按「组内使用人数」降序，人数相同按组内平均名次权重（角色推荐名次）降序，
   *   权重也相同才按游戏常规顺序（双暴 → 攻击 → 生命 → 防御 → 精通 → 充能）。
   *   ★ 档内再先按「需要它的分组数」降序：全员必需的排最前。
   *   同一条目的档位 / 人数对整组唯一，同一角色群体的需求因此天然连续聚块，不被打断。 */
  const ctx = subOrderCtxOf(everyone, [...req], [...optSet]);
  items.sort((a, b) => {
    if (a.req && b.req) {
      const ds = b.starColors.length - a.starColors.length;  // 全员必需排最前
      if (ds) return ds;
    }
    return subOrderCmp(a.id, b.id, ctx);
  });
  return items;
}

/* 方案的「适用对象」标题：只有散件 / 过渡保留规则需要写。
 *   角色组方案不再写「本方案角色（共 N 人）」计数行 —— 它已由方案卡片里的【件数分栏】
 *   （pieceBoardHTML）取代：那里按 4 件套 / 2 件套两栏列出本方案全部角色，两栏人数之和即 N。
 *   这样角色名在方案卡片里只出现一次，且必然归属到具体方案（同套装多方案不会混）。 */
function planForText(p, b = null) {
  if (p.kind === 'rule') {
    return `<span class="gp-for gp-rule-for">🧩 ${t('散件 / 过渡保留：')}${esc(keepRuleName(p.ruleName))}</span>`;
  }
  return '';
}

/* 纯文本版的角色分组（导出 / 复制用，无法上色就写在括号里）
 *   角色名标签只写角色名 —— 件数需求不在这里，由方案卡片里的件数分栏
 *   （pieceBoardHTML / pieceColsPlain）输出 */
function planCharsPlain(p) {
  const plain = arr => arr.join('、');
  const groups = planColorGroups(p);
  if (!groups) return plain(p.chars || []);
  return groups.map(g => `${plain(g.names)}（${g.minor}）`).join(' / ');
}

/* 追加属性 chip 渲染：★必需 / 共有 / 分组专属（同色于对应角色）。
 *   属性说明不再是 title 悬停（触屏上根本出不来），改为点击展开小窗——见下方 statTipHTML。
 *   关联角色多的属性在 chip 上做强化显示（.gp-hot-*）+ 人数角标，提示这条优先度较高。
 *   分组专属词条的形态由 groupMarkPlan 统一裁决 ——
 *     1 个分组需要 → 单色 chip（沿用旧版观感）；
 *     2–3 个分组需要 → 逐组一颗色点（多色 chip，一颗色点 = 一个分组）；
 *     ≥4 个分组需要 → 不着色 + 「N 组需要」角标；
 *     无人需要 / 全组共享 / 无分组 → 中性 chip，不着色。 */
function planSubText(p, setName) {
  const items = planSubOrder(p);
  if (!items.length) return '<span class="gp-fixed">不限</span>';
  const total = (p._group || []).length;
  return items.map(it => {
    const nm = esc(subStatName(it.id));
    const lv = statHotLevel(it.needCount || 0, total);
    const hot = lv === 'normal' ? '' : ` gp-hot gp-hot-${lv}`;
    const badge = lv === 'normal' ? '' : `<i class="gp-hn">${it.needCount}</i>`;
    const tip = tipAttr(setName, p, '', it.id);
    if (it.req) {
      const sc = it.starColors || [];
      // 1–2 个分组需要：多色★（每个分组一颗星，星色同于角色名，点开看是谁）
      if (sc.length >= 1 && sc.length <= 2) {
        const marks = sc.map(s => `<i class="gp-star-mark" style="--tc:${s.color}">★</i>`).join('');
        return `<span class="gp-star gp-star-multi gp-tipable${hot}"${tip}>${marks}${nm}${badge}</span>`;
      }
      // >2 个分组都要（或定位不到分组）：退化为单色★，需要它的角色在小窗里按分组列出
      return `<span class="gp-star gp-tipable${hot}"${tip}>★${nm}${badge}</span>`;
    }
    if (it.opt) {
      return `<span class="gp-sub gp-opt gp-tipable${hot}"${tip}>◇${nm}${badge}</span>`;
    }
    /* 分组着色：groupMarkPlan 统一裁决（与主要属性同一辅助函数、同一退化规则）——
     *   single：整片同色底 + 单色点（.gp-sub-g::before），观感与改造前一致；
     *   multi ：逐组一颗 .gp-sub-mark 色点，一颗色点 = 一个分组；
     *   overflow：不着色，改挂「N 组需要」角标；
     *   none ：无人需要 / 全组共享 / 无分组 —— 中性 chip，保持原样。 */
    const plan = groupMarkPlan(it.marks, it.groupCount, 'gp-sub-mark');
    if (plan.mode === 'single') {
      return `<span class="gp-sub gp-sub-g gp-tipable${hot}" style="--tc:${it.color}"${tip}>${nm}${badge}</span>`;
    }
    if (plan.mode === 'multi') {
      return `<span class="gp-sub gp-sub-multi gp-tipable${hot}"${tip}>${plan.dots}${nm}${badge}</span>`;
    }
    if (plan.mode === 'overflow') {
      return `<span class="gp-sub gp-tipable${hot}"${tip}>${nm}${plan.badge}${badge}</span>`;
    }
    return `<span class="gp-sub gp-tipable${hot}"${tip}>${nm}${badge}</span>`;
  }).join('');
}
/* 导出文本用的追加属性顺序：与页面一致（共有在前、分组在后），无法上色所以保持纯文本 */
function planSubPlain(p) {
  return planSubOrder(p).map(it => (it.req ? '★' : '') + subStatName(it.id)).join('、');
}
/* 命中条数文案：系统按组内支持度推荐「至少 N 条」，用户可在方案卡片上改成 1–4 覆盖；
 *   池为空 = 不限（返回空串） */
function subHitPlain(sub) {
  const n = sub.minHit || 0;
  if (!n) return '';
  return `推荐至少${'一二三四'[n - 1]}条`;
}
/* 命中条数的【界面】文案：数字拼出来的整串查不到词典，必须在这里就 t() 包掉。
 * 注意与 subHitPlain 分工：那个给复制 / 导出用，恒中文（游戏内锁定界面是中文）。 */
function hitLabel(n) {
  return t(`推荐至少${'一二三四'[(n | 0) - 1] || '一'}条`);
}
function subHitText(sub) {
  const t = subHitPlain(sub);
  return t ? `<b>${t}</b>` : '<span class="gp-fixed">不限</span>';
}
/* 单部位主要属性：null = 固定（花 / 羽，游戏内主属性恒定，展示时写出【具体值】） ，[] = 不限。
 *   与追加属性一样「点击展开小窗」：小窗里按分组分行，列出该部位把它当首选 / 次选的角色。
 *   着色也与追加属性同口径（见 mainColorMarks）：只有 1–2 个分组需要时才逐组打色点。 */
function mainCondText(slotId, list, p, setName) {
  if (list === null || list === undefined) {
    // 花 / 羽主属性固定：直接写出「生命值（固定）」/「攻击力（固定）」，不再只写「固定」
    const fixed = FIXED_MAIN_LABEL[slotId] || (slotId === 'flower' ? '生命值（固定）' : '攻击力（固定）');
    return `<span class="gp-fixed" title="${esc(tf('花 / 羽的主要属性游戏内恒定：{n}，无需在工具里另设', { n: fixed }))}">${esc(fixed)}</span>`;
  }
  if (!list.length) return '<span class="gp-fixed">不限</span>';
  const all = (p && p._group) || [];
  return list.map(id => {
    let first = 0, need = 0;
    // 口径与 hot 角标一致：mainUseOf 已把「同组可互换词条」算作次选（暴击率 / 暴击伤害冠不会互相漏色）
    all.forEach(r => { const st = mainUseOf(r, slotId, id); if (st) { need++; if (st === 'first') first++; } });
    // 主属性按「把它列为首选」的人数做强化：头号主属性通常最该锁
    const lv = statHotLevel(first || need, all.length);
    const hot = lv === 'normal' ? '' : ` gp-hot gp-hot-${lv}`;
    const badge = lv === 'normal' ? '' : `<i class="gp-hn">${first || need}</i>`;
    const marks = mainColorMarks(p, slotId, id);
    const tip = p ? tipAttr(setName, p, slotId, id) : '';
    return `<span class="gp-main gp-tipable${marks ? ' gp-main-multi' : ''}${hot}"${tip}>${marks}${esc(mainStatName(slotId, id))}${badge}</span>`;
  }).join('');
}

/* ============================================================
 * 属性详情小窗（点击展开，替掉原来的 title 悬停）
 * ------------------------------------------------------------
 * 为什么改：title 悬停提示在手机上根本出不来，触屏只能点。
 *   点 chip → 在它旁边弹出小窗；再点一次 / 点空白 / Esc / 滚动即收起。
 * 小窗长什么样：
 *   ① 头部：属性名 + 优先度标签（关联角色多时标「高 / 中优先」）；
 *   ② 概览：几名角色需要它（主属性还会说清几人列为首选）；
 *   ③ 分行：每个「次要属性偏好分组」一行，行首色条与卡片上的角色名同色；
 *      行内再按 ★必需 / 需要 / ◇条件（主属性为 首选 / 次选）分段，
 *      同一行里多组内容也不会看串。
 * ============================================================ */
/* chip 上的展开入口：把「哪个套装 / 哪个方案 / 哪个部位 / 哪个属性」编码进 data 属性。
 *   方案 key 里本身可能出现 '|'，所以解析时首尾各取一个、中间整段当 key（见 openStatTip）。 */
function tipAttr(setName, p, slot, id) {
  const raw = `${setName}|${p.key}|${slot || ''}|${id}`;
  return ` data-stat-tip="${esc(raw)}" role="button" tabindex="0" aria-label="${esc(t('点击查看属性详情'))}"`;
}
/* 关联角色数 → 强化档位：全员需要 = 高；过半且 ≥3 人 = 高；≥3 人 = 中。
 *   只为「这条是多数角色的需求、优先度较高」服务；只有一两个人的孤立需求不虚标。 */
function statHotLevel(n, total) {
  if (!n || !total || n <= 1) return 'normal';
  if (n >= total) return 'high';
  if (total <= 2) return 'normal';
  if (n / total >= 0.6) return n >= 3 ? 'high' : 'mid';
  return n >= 3 ? 'mid' : 'normal';
}
/* 某角色在某部位对某主属性的地位：'first' 首选 / 'alt' 次选 / null 不需要 */
function mainStatusOf(role, slotId, id) {
  const list = (role.mains && role.mains[slotId]) || [];
  const i = list.findIndex(m => statIdOf(m) === id);
  return i < 0 ? null : (i === 0 ? 'first' : 'alt');
}
/* 可互换主要属性组（SWAP_GROUPS，当前只有冠部 暴击率 ↔ 暴击伤害）：两个词条落在同一格，
 *   谁掉到哪个都能直接用 —— 所以同组成员必须「同判同色」：只写了其中一个的角色，
 *   在另一个 chip 上算「可用（次选）」，否则给只写暴击伤害的人看暴击率 chip 就会漏色。 */
function mainSwapAltOf(slotId, id) {
  const gs = SWAP_GROUPS[slotId] || [];
  for (let i = 0; i < gs.length; i++) {
    if (gs[i].a === id) return gs[i].b;
    if (gs[i].b === id) return gs[i].a;
  }
  return null;
}
/* 展示口径的主属性地位：本词条 → 'first' 首选 / 'alt' 次选；只写了可互换搭档 → 'alt'（能用但非头号）。 */
function mainUseOf(role, slotId, id) {
  const st = mainStatusOf(role, slotId, id);
  if (st) return st;
  const alt = mainSwapAltOf(slotId, id);
  return (alt && mainStatusOf(role, slotId, alt)) ? 'alt' : null;
}
/* 主要属性 chip 的分组着色：与追加属性共用 groupMarkPlan（同一辅助函数、同一退化规则）——
 *   需要它的分组逐个各打一颗色点（一颗色点 = 一个分组，色点即该分组颜色）；
 *   ≥4 个分组需要 / 全组共享 → 不着色 + 「N 组需要」角标；
 *   散件 / 过渡规则方案没有分组（planColorGroups 为 null）→ 同样不着色。
 *   独立成不带空格的标记元素：chip 自身保持 inline-block，色点多时只挤压 chip 内部、不撑破单行。 */
function mainColorMarks(p, slotId, id) {
  const groups = p ? planColorGroups(p) : null;
  if (!groups || !groups.length) return '';
  const marks = groups
    .filter(g => g.roles.some(r => mainUseOf(r, slotId, id)))
    .map(g => ({ color: g.color, who: g.names.join('、') }));
  const plan = groupMarkPlan(marks, groups.length, 'gp-main-mark');
  // 与分支式调用（planSubText）等价：single / multi 只出色点、overflow 只出角标、none 全空。
  // badge 兜底取空串 —— 这里是无条件拼接，缺字段会直接漏出字面量 undefined。
  return (plan.dots || '') + (plan.badge || '');
}
/* 某角色对某追加属性的状态：'req' ★必需 / 'need' 需要 / 'opt' ◇条件 / null 不需要 */
function subStatusOf(role, id) {
  const hit = (role.subList || []).find(s => statIdOf(s) === id);
  if (!hit) return null;
  if ((role.req || []).some(x => statIdOf(x) === id)) return 'req';
  return hit.opt ? 'opt' : 'need';
}
/* 按「分组」分行：同色的一组角色一行，行内再按 statusOf 分段（★必需 / 需要 / ◇条件…）。
 *   没有分组（散件 / 过渡保留方案）时不分行，整体一行。 */
function tipRows(p, statusOf, tiers) {
  const groups = planColorGroups(p) || [];
  const all = (p._group || []).slice();
  const mk = (roles, color) => {
    const parts = tiers.map(tier => {
      const names = roles.filter(r => statusOf(r) === tier.key).map(r => r.name);
      return names.length ? { tag: tier.tag, cls: tier.cls || '', names } : null;
    }).filter(Boolean);
    return parts.length ? { color, parts } : null;
  };
  const rows = [];
  if (groups.length) {
    groups.forEach(g => { const row = mk(g.roles, g.color); if (row) rows.push(row); });
  } else if (all.length) {
    const row = mk(all, null);
    if (row) rows.push(row);
  }
  return rows;
}
/* 追加属性小窗的数据 */
function planSubTip(p, id) {
  const it = planSubOrder(p).find(x => x.id === id) || null;
  const all = (p._group || []).slice();
  const need = all.filter(r => subStatusOf(r, id)).length;
  return {
    kind: 'sub', stat: subStatName(id), slot: '',
    level: statHotLevel(need, all.length), need, total: all.length, first: 0,
    rows: tipRows(p, r => subStatusOf(r, id), [
      { key: 'req', tag: t('★必需'), cls: 'stt-tag-req' },
      { key: 'need', tag: t('需要') },
      { key: 'opt', tag: t('◇条件'), cls: 'stt-tag-opt' },
    ]),
    opt: !!(it && it.opt),
    optNote: (it && it.optNote) || '',
    rule: !all.length,
  };
}
/* 主要属性（沙 / 杯 / 冠）小窗的数据 */
function planMainTip(p, slotId, id) {
  const all = (p._group || []).slice();
  let need = 0, first = 0;
  // 与 chip 的着色 / hot 角标同一口径（mainUseOf）：可互换词条的搭档算「次选」
  all.forEach(r => { const st = mainUseOf(r, slotId, id); if (st) { need++; if (st === 'first') first++; } });
  return {
    kind: 'main', stat: mainStatName(slotId, id), slot: slotName(slotId),
    level: statHotLevel(first || need, all.length), need, total: all.length, first,
    rows: tipRows(p, r => mainUseOf(r, slotId, id), [
      { key: 'first', tag: t('首选'), cls: 'stt-tag-first' },
      { key: 'alt', tag: t('次选') },
    ]),
    opt: false, optNote: '', rule: !all.length,
  };
}
/* 小窗 HTML */
function statTipHTML(m) {
  const lv = m.level === 'high' ? t('高优先') : (m.level === 'mid' ? t('中优先') : '');
  const head = `<div class="stt-head"><span class="stt-stat">${esc(m.slot ? m.slot + ' · ' + m.stat : m.stat)}</span>` +
    (lv ? `<span class="stt-lv stt-lv-${m.level}">${esc(lv)}</span>` : '') + '</div>';
  let sum;
  if (m.rule) sum = t('散件 / 过渡保留规则带来的属性，不针对具体角色');
  else if (m.kind === 'sub') sum = tf('{n} / {m} 名角色需要它', { n: m.need, m: m.total });
  else sum = tf('{n} 名角色在这个部位需要它，其中 {k} 人列为首选', { n: m.need, k: m.first });
  const rows = m.rows.map(row => {
    const inner = row.parts.map(pt =>
      `<span class="stt-tag${pt.cls ? ' ' + pt.cls : ''}">${esc(pt.tag)}</span>` +
      pt.names.map(n => `<span class="stt-nm">${esc(charName(n))}</span>`).join('')
    ).join('');
    return `<div class="stt-row"${row.color ? ` style="--tc:${row.color}"` : ''}>${inner}</div>`;
  }).join('');
  const notes = [];
  /* ◇ 是语言无关的符号，只把分隔空格按语言给（英文态不写尾随空格）。 */
const optMarkPrefix = () => ((typeof isUiEn === 'function' && isUiEn()) ? '◇' : '◇ ');
if (m.kind === 'sub' && m.opt) notes.push(esc(optMarkPrefix()) + esc(optTooltip(m.optNote)));
  if (!m.rule) notes.push(esc(m.kind === 'sub'
    ? t('颜色与卡片上的角色名一一对应，照搬时按同色给到对应角色')
    : t('「首选」= 该角色在这个部位的头号主属性；可互换词条（如暴击率 / 暴击伤害冠）互为「次选」')));
  return head + `<div class="stt-sub">${esc(sum)}</div>` +
    (rows ? `<div class="stt-rows">${rows}</div>` : '') +
    notes.map(x => `<div class="stt-note">${x}</div>`).join('');
}
/* 收起小窗 */
function closeStatTip() {
  const box = $('#statTipBox');
  if (!box || box.classList.contains('hidden')) return;
  box.classList.add('hidden');
  box.innerHTML = '';
  box.removeAttribute('data-for');
  box.removeAttribute('style');
}
/* 展开小窗：从 data-stat-tip 复原出「套装 / 方案 / 部位 / 属性」，现算现画（不缓存，免得跟重渲染脱节）。
 *   再点同一个 chip = 收起；点别的 chip = 换内容。 */
function openStatTip(chip) {
  const box = $('#statTipBox');
  const raw = (chip && chip.dataset) ? chip.dataset.statTip : '';
  if (!box || !raw) return;
  if (box.dataset.for === raw && !box.classList.contains('hidden')) { closeStatTip(); return; }
  const parts = String(raw).split('|');
  const id = parts.pop();
  const slot = parts.pop();
  const setName = parts.shift();
  const key = parts.join('|');
  const p = candsOfSet(setName).find(x => x.key === key);
  if (!p) { closeStatTip(); return; }
  box.dataset.for = raw;
  box.innerHTML = statTipHTML(slot ? planMainTip(p, slot, id) : planSubTip(p, id));
  box.classList.remove('hidden');
  /* 先量尺寸再定位：默认贴 chip 正下方居中，下方放不下就翻到上方，
   * 最后把位置夹在视口内——手机上小窗不会跑出屏幕。 */
  const r = chip.getBoundingClientRect();
  const w = box.offsetWidth, h = box.offsetHeight;
  const vw = document.documentElement.clientWidth || window.innerWidth;
  const vh = document.documentElement.clientHeight || window.innerHeight;
  let left = r.left + r.width / 2 - w / 2;
  left = Math.max(8, Math.min(left, vw - w - 8));
  let top = r.bottom + 6;
  if (top + h > vh - 8) {
    const up = r.top - h - 6;
    top = up >= 8 ? up : Math.max(8, vh - h - 8);
  }
  box.style.left = left + 'px';
  box.style.top = top + 'px';
}

/* ============================================================
 * 需求角色弹窗（#charTipBox）：方案卡片里件数分栏的展开视图【第一层】
 * ------------------------------------------------------------
 *   为什么要有：方案卡片按宽度最多显示两行，人多的方案会折叠为 +N；
 *   想知道「本方案到底都有谁」就点开这里 —— 本方案全量、分组分行、不折叠。
 *   作用域 = 一个方案：data-piece-board 带套装名、data-piece-plan 带方案 key，
 *   所以同一套装的多套方案各弹各的，不会把别人的角色混进来。
 *   第一层：4 件套 / 2 件套两栏 → 栏内按配色分组（同色 = 次要需求相同的一批人）分行；
 *   第二层：点某个角色 → 另开【独立小窗 #charAttrBox】（层级高于本弹窗），
 *          看该角色在这套配装下的具体推荐属性（主属性 + 角色的追加属性需求）。
 *          命中条数不再进小窗 —— 那行「推荐至少 N 条」只保留在方案卡片上（唯一出口）。
 *   交互同属性小窗：再点一次收起 / 点空白 / Esc / 滚动 / 缩放窗口都收起。
 * ============================================================ */
function planAltChecked() { const el = $('#planAltBuild'); return el ? el.checked : true; }
/* 弹窗第一层的数据：某个【方案】的全部需求角色，按件数分栏 + 配色分组 */
function pieceBoardTipData(setName, b, names, cands, planKey = '') {
  const ord = pieceBoardOrder(b, names);
  const col = (key, label, list) => {
    if (!list.length) return null;
    const groups = pieceBoardGroupsOf(cands, list).map(g => ({
      color: g.color, minor: g.minor,
      names: g.names.map(n => ({ name: n, alt: !!(b && b.users && b.users.get(n) && b.users.get(n).alt) })),
    }));
    return { key, label, total: list.length, groups };
  };
  return { setName, planKey, cols: [col('four', '4 件套', ord.four), col('two', '2 件套', ord.two)].filter(Boolean) };
}
function pieceBoardTipHTML(d) {
  const cols = d.cols.map(c => {
    const groups = c.groups.map(g => {
      const chips = g.names.map(x =>
        `<span class="ct-chip" data-char-tip="${esc(charAttrRaw(d.setName, d.planKey || '', x.name))}" role="button" tabindex="0"` +
        ` onclick="event.stopPropagation();openCharAttr(this)"` +
        `${g.color ? ` style="--tc:${g.color}"` : ''}>${esc(charName(x.name))}` +
        `${x.alt ? `<i class="ct-alt">${esc(t('备选'))}</i>` : ''}</span>`
      ).join('');
      const lab = g.minor ? `<span class="ct-gl">${esc(g.minor)}</span>` : '';
      return `<div class="ct-row"${g.color ? ` style="--tc:${g.color}"` : ''}>${lab}${chips}</div>`;
    }).join('');
    return `<div class="ct-col"><div class="ct-ch">${esc(t(c.label))}` +
      `<i class="ct-cn">${esc(tf('{n} 人', { n: c.total }))} · ${esc(tf('{n} 组', { n: c.groups.length }))}</i></div>${groups}</div>`;
  }).join('');
  return `<div class="ct-head"><span class="ct-title">${esc(setName(d.setName))} · ${esc(t('需求角色'))}</span>` +
    `<button type="button" class="ct-x" data-char-tip-close="1" aria-label="${esc(t('关闭'))}">×</button></div>` +
    `<div class="ct-cols">${cols}</div>` +
    `<div class="ct-hint">${esc(t('点角色看该配装的具体推荐属性'))}</div>`;
}
/* 弹窗第二层（独立小窗 #charAttrBox）的数据：某角色在【某个方案】里的具体推荐属性
 *   planKey = 方案 key：同一角色对同一套装可能有多套方案（重要属性 / 次要属性不同），
 *   所以必须由调用方指名是哪套方案，不能只按角色名在第一套里瞎猜。 */
function charTipData(setName, name, planKey = '') {
  const b = computePlan(planAltChecked()).get(setName) || null;
  const all = candsOfSet(setName);
  const p = (planKey ? all.find(x => x.key === planKey) : null)
    || all.find(x => x.chars && x.chars.includes(name)) || null;
  const role = p ? ((p._group || []).find(r => r.name === name) || null) : null;
  const grp = p ? ((planColorGroups(p) || []).find(g => g.names.includes(name)) || null) : null;
  const mains = SLOTS.map(sd => {
    let list;
    if (sd.id === 'flower' || sd.id === 'plume') {
      list = [{ name: fixedMainLabel(sd.id), first: true }];   // 跟随界面语言（导出仍走 _forceZh 口径）
    } else {
      list = role ? ((role.mains && role.mains[sd.id]) || []).map((m, i) =>
        ({ name: mainStatName(sd.id, statIdOf(m)), first: i === 0 })) : [];
    }
    return { slot: slotName(sd.id), list };
  });
  const subs = role ? (role.subList || []).map(it => ({
    name: subStatName(statIdOf(it)),
    status: subStatusOf(role, statIdOf(it)),
  })) : [];
  return {
    name, setName,
    piece: b ? pieceNeedOf(b, name) : '',
    alt: !!(b && b.users && b.users.get(name) && b.users.get(name).alt),
    color: grp ? grp.color : null,
    mains, subs, hasPlan: !!p,
  };
}
/* 独立小窗的 HTML（点角色后弹出的小卡片）。★ 这里不再出现「推荐至少 N 条」：
 *   命中条数是【方案级】条件（五个部位共用、按组内支持度推荐），只该挂在方案卡片上；
 *   若同一方案里好几位角色的推荐条数不同（理论上不会），列在角色卡上只会自相矛盾。 */
function charTipHTML(d) {
  const pieceKey = d.piece === 'four' ? '4 件套' : (d.piece === 'two' ? '2 件套'
    : (d.piece === 'both' ? '4 件套 / 2 件套' : ''));
  const head = `<div class="ct-dh"><span class="ct-dn"${d.color ? ` style="--tc:${d.color}"` : ''}>${esc(charName(d.name))}</span>` +
    `<span class="ct-tag${d.alt ? ' ct-tag-alt' : ' ct-tag-first'}">${esc(t(d.alt ? '备选' : '首选'))}</span>` +
    (pieceKey ? `<span class="ct-tag">${esc(t(pieceKey))}</span>` : '') + '</div>';
  if (!d.hasPlan) return head + `<div class="ct-note">${esc(t('这套配装由散件 / 过渡保留规则生成，不针对具体角色'))}</div>`;
  const mains = d.mains.map(m => `<div class="ct-mrow"><span class="ct-mslot">${esc(m.slot)}</span>` +
    (m.list.length
      ? m.list.map(x => `<span class="ct-mv${x.first ? ' first' : ''}">${esc(x.name)}</span>`).join('')
      : `<span class="ct-note">${esc(t('不限'))}</span>`) + '</div>').join('');
  const subs = d.subs.map(s => `<span class="ct-sv${s.status === 'req' ? ' req' : (s.status === 'opt' ? ' opt' : '')}">` +
    `${s.status === 'req' ? '★' : (s.status === 'opt' ? '◇' : '')}${esc(s.name)}</span>`).join('');
  return head +
    `<div class="ct-sec">${esc(t('主要属性'))}</div><div class="ct-mains">${mains}</div>` +
    `<div class="ct-sec">${esc(t('追加属性'))}</div>` +
    `<div class="ct-subs">${subs || `<span class="ct-note">${esc(t('不限'))}</span>`}</div>`;
}
/* 收起弹窗 */
function closeCharTip() {
  const box = $('#charTipBox');
  if (!box || box.classList.contains('hidden')) return;
  box.classList.add('hidden');
  box.innerHTML = '';
  box.removeAttribute('data-for');
  box.removeAttribute('role');
  box.removeAttribute('aria-label');
  box.removeAttribute('style');
}
/* 展开弹窗：套装名 + 方案 key 都来自分栏块（data-piece-board / data-piece-plan），
 *   现算现画（不缓存，免得跟重渲染脱节）；作用域 = 该【方案】的角色。 */
function openCharTip(el) {
  const box = $('#charTipBox');
  const ds = (el && el.dataset) || {};
  const setName = ds.pieceBoard || '';
  const planKey = ds.piecePlan || '';
  if (!box || !setName) return;
  const sig = setName + '|' + planKey;
  if (box.dataset.for === sig && !box.classList.contains('hidden')) { closeCharTip(); return; }
  closeCharAttr();   // 层级从属：打开第一层时先收起第二层的小窗
  const b = computePlan(planAltChecked()).get(setName) || null;
  const all = candsOfSet(setName);
  const p = (planKey ? all.find(x => x.key === planKey) : null)
    || all.find(x => x.chars && x.chars.length) || null;
  /* 方案级：只列本方案的角色（= 分栏两栏的并集）；方案找不到（理论上不会）才退回套装全量 */
  const names = (p && p.chars) || (b ? Array.from(b.users.keys()) : []);
  box.dataset.for = sig;
  box.innerHTML = pieceBoardTipHTML(pieceBoardTipData(setName, b, names, p ? [p] : null, planKey));
  box.classList.remove('hidden');
  /* 定位沿用属性小窗那套：贴在触发元素下方居中，下方放不下就翻到上方，最后夹进视口 */
  const r = el.getBoundingClientRect();
  const w = box.offsetWidth, h = box.offsetHeight;
  const vw = document.documentElement.clientWidth || window.innerWidth;
  const vh = document.documentElement.clientHeight || window.innerHeight;
  let left = r.left + r.width / 2 - w / 2;
  left = Math.max(8, Math.min(left, vw - w - 8));
  let top = r.bottom + 6;
  if (top + h > vh - 8) {
    const up = r.top - h - 6;
    top = up >= 8 ? up : Math.max(8, vh - h - 8);
  }
  box.style.left = left + 'px';
  box.style.top = top + 'px';
}
/* 收起第二层小窗（独立浮层，先收起时无需碰第一层） */
function closeCharAttr() {
  const box = $('#charAttrBox');
  if (!box || box.classList.contains('hidden')) return;
  box.classList.add('hidden');
  box.innerHTML = '';
  box.removeAttribute('data-for');
  box.removeAttribute('style');
}
/* 第二层小窗：点分栏 / 弹窗里的角色 → 【另开一个新窗】看它的配装属性。
 *   ★ 为什么不再内联展开：角色列表弹窗本身可能很高，在它底部展开会把弹窗继续撑长，
 *     还得在弹窗内部滚动才看得到（而且和「再看另一个角色」互相挤位置）；独立小窗有自己的
 *     层级（z-index 高于列表弹窗）与定位，贴着被点的那个角色出现，两个窗口互不干扰。
 *   data 编码「套装 | 方案 key | 角色名」：首尾各切一刀、中间整段当方案 key（key 自身可能含 '|'）。 */
function openCharAttr(chip) {
  const box = $('#charAttrBox');
  const raw = (chip && chip.dataset) ? chip.dataset.charTip : '';
  if (!box || !raw) return;
  if (box.dataset.for === raw && !box.classList.contains('hidden')) { closeCharAttr(); return; }   // 再点同一个 = 收起
  const i = raw.indexOf('|');
  const j = raw.lastIndexOf('|');
  if (i < 0 || j <= i) return;
  const sn = raw.slice(0, i), pk = raw.slice(i + 1, j), cn = raw.slice(j + 1);
  box.dataset.for = raw;
  box.innerHTML = charTipHTML(charTipData(sn, cn, pk));
  box.classList.remove('hidden');
  /* 定位：优先贴在触发角色右侧，右边放不下翻到左侧，最后夹进视口 */
  const r = chip.getBoundingClientRect();
  const w = box.offsetWidth, h = box.offsetHeight;
  const vw = document.documentElement.clientWidth || window.innerWidth;
  const vh = document.documentElement.clientHeight || window.innerHeight;
  let left = r.right + 8;
  if (left + w > vw - 8) left = r.left - w - 8;
  left = Math.max(8, Math.min(left, vw - w - 8));
  let top = r.top;
  if (top + h > vh - 8) top = Math.max(8, vh - h - 8);
  box.style.left = left + 'px';
  box.style.top = top + 'px';
}

/* 导出里的「★必需角色」：每条★列出把它标成必需的角色名（合并方案里多组都要就都列上，
 * 不写「第 N 组」这类分组编号——颜色只在页面上表达，纯文本里直接给名字） */
function planStarWhoPlain(p) {
  const items = planSubOrder(p).filter(it => it.req);
  if (!items.length) return '';
  const grouped = (planColorGroups(p) || []).flatMap(g => g.roles);
  const all = grouped.length ? grouped : (p._group || []);
  const rows = items.map(it => {
    const who = all.filter(r => (r.req || []).some(x => statIdOf(x) === it.id)).map(r => r.name);
    return `${subStatName(it.id)}${who.length ? `→${who.join('、')}` : ''}`;
  });
  // 只有「全组一致」才省略：每条★要的人恰好是全组，此时人人要同一批，列名字不提供额外信息。
  // 只要有一条★只被部分角色标（如 A 要精通、B 要精通 + 充能），就必须列出来，否则照搬时落不了地。
  const names = new Set(all.map(r => r.name));
  const uniform = all.length > 0 && items.every(it => {
    const who = new Set(all.filter(r => (r.req || []).some(x => statIdOf(x) === it.id)).map(r => r.name));
    return who.size === names.size;
  });
  if (uniform) return '';
  return rows.join('　｜　');
}

function planCopyText(setName, plan, idx, bucket = null) {
  const who = plan.kind === 'rule'
    ? `散件 / 过渡保留：${plan.ruleName}`
    : `供 ${planCharsPlain(plan)} 使用`;
  const L = [`  方案${idx + 1}（${who}）`];
  /* 套装件数需求与卡片同形：本方案角色里吃 4 件套 / 只吃 2 件套的，分两栏跟在方案头之后
   *   （「4 件套：A、B　｜　2 件套：C」；没有 2 件套需求角色时只有前一栏）；
   *   角色名标签里只留角色名。散件 / 过渡规则没有角色组（kind = 'rule'），不带这一行。 */
  const pieceTxt = plan.kind === 'rule' ? '' : pieceColsPlain(bucket, plan.chars || []);
  if (pieceTxt) L.push(`  件数需求：${pieceTxt}`);
  // 追加属性是全方案统一的一份，先说一遍，沙 / 杯 / 冠再各自列主要属性
  const subAll = planSubPlain(plan);
  const hitTxt = subHitPlain(plan.sub);
  L.push(`  追加属性（五个部位相同）：${subAll || '不限'}${hitTxt ? `　·　${hitTxt}` : ''}`);
  const reqWho = planStarWhoPlain(plan);
  if (reqWho) L.push(`  ★必需角色：${reqWho}`);
  L.push(`  花 / 羽：${FIXED_MAIN_LABEL.flower} / ${FIXED_MAIN_LABEL.plume}（游戏内恒定，无需另设）`);
  SLOTS.forEach(sd => {
    if (sd.id === 'flower' || sd.id === 'plume') return;   // 花 / 羽主属性固定，已在上行写出
    const list = plan.mains[sd.id];
    const mainTxt = !list || !list.length ? '不限' : list.map(id => mainStatName(sd.id, id)).join('、');
    L.push(`  ${sd.name}：${mainTxt}`);                    // 沙 / 杯 / 冠 后面列的就是主要属性
  });
  return L.join('\n');
}

/* ============================================================
 * 页面 ①：角色配置
 * ============================================================ */
/* 当前筛选后的角色列表（批量操作与渲染共用） */
function filteredChars() {
  const kw = ui.search.trim().toLowerCase();
  const list = state.characters.filter(c => {
    if (ui.elem !== 'all' && c.element !== ui.elem) return false;
    if (ui.region !== 'all' && c.region !== ui.region) return false;
    if (ui.role !== 'all' && !(c.roles || []).includes(ui.role)) return false;
    if (ui.onlyEnabled && !c.enabled) return false;
    if (kw) {
      /* 搜索同时搜中文与英文：角色英文名（CHAR_META）、套装英文名（SET_EN）、
         国度 / 定位的英文名都进检索池，数据语言切成英文后照样能搜到 */
      const hay = [
        c.name,
        (CHAR_META[c.skey] && CHAR_META[c.skey].en) ||
          (CHAR_META[c.name] && CHAR_META[c.name].en) || '',
        c.builds.map(b => b.sets.join(' ')).join(' '),
        c.builds.map(b => b.sets.map(s => SET_SHORT[s] || '').join(' ')).join(' '),
        c.builds.map(b => b.sets.map(s => SET_EN[s] || '').join(' ')).join(' '),
        c.builds.map(b => b.sets.map(s => (SET_EN[s] && SET_SHORT_EN[SET_EN[s]]) || '').join(' ')).join(' '),
        REGION_NAME[c.region] || '', REGION_EN[c.region] || '',
        c.roles.map(r => ROLE_NAME[r] || '').join(''),
        c.roles.map(r => ROLE_EN[r] || '').join(''),
      ].join(' ').toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    return true;
  });
  return sortedCharList(list);
}

/* 角色列表的「正序」= 按国度（蒙德→璃月→…→其他），国度内按图鉴顺序
 *（米游社观测枢索引：同国度内按版本登场先后，旧→新）；倒序 = 整个反过来。
 * 切换只影响展示，不影响启用状态与批量结果。 */
function sortedCharList(list) {
  const base = new Map();
  state.characters.forEach((c, i) => base.set(c.id, i));
  const ri = {};
  REGIONS.forEach((r, i) => { ri[r.id] = i; });
  /* 图鉴位次：用出厂名（改名后仍准）或当前名查；不在图鉴里的自定义角色排最后 */
  const catalogIdx = (c) => {
    const n = CHAR_META[c.skey] ? c.skey : c.name;
    const meta = CHAR_META[n];
    return meta ? meta.catalog : 1e8;
  };
  return applySort(list, 'char', (a, b) => {
    const ra = ri[a.region] == null ? 99 : ri[a.region];
    const rb = ri[b.region] == null ? 99 : ri[b.region];
    return (ra - rb) || (catalogIdx(a) - catalogIdx(b)) ||
      ((base.get(a.id) == null ? 1e9 : base.get(a.id)) - (base.get(b.id) == null ? 1e9 : base.get(b.id)));
  });
}

/* 把 src（攻略链接数组）渲染成可点击来源；空数组不显示 */
/* 配装条「名段已折行」标记：名段（套装名）真的换成两行时，给整条加 .nmwrap。
 * 有了它，窄屏下定位标签可以【独占下一行、整段不折】—— 名段都已经占了第二行，
 * 定位再挤在右侧折成两三行既碎又难读（实测 390 档「如雷 + 宗室」的定位占 3 行，
 * 而整段自然宽只有 101.7px、卡宽 155px，本该一行放得下）。
 * 为什么必须用 JS：CSS 判断不了「元素是否已折行」。纯 CSS 的近似做法
 * （给 .cc-bp-tag 加 white-space:nowrap）实测在 360 档会溢出 0.3px（定位整段最宽 126.3px
 * vs 可用 126px），所以不用那条路。
 * ⚠️ 关键：判定是【只增不减】的（已经标过就永不再撤），这不是偷懒，而是被一个二态循环逼出来的：
 *   加 .nmwrap → 定位换到下一行、不再挤名段 → 名段【变回 1 行】
 *   → 撤掉 .nmwrap → 定位回到同行 → 名段【又变 2 行】……两个状态都自洽，迭代必然左右摆动。
 * 若做「按当前行数来回切换」，收敛循环会一直用满轮数上限、最终停在一个取决于轮数奇偶的中间态
 * （实测 360 档有 50 行卡在这种态：名段占 2 行、定位也折行，正是主人指出的那一类）。
 * 「只增不减」让每行落到【名折行 → 定位独占整行】这个更好的终态，不会摆动，实测 2 轮内收敛。
 * 代价：窗口从窄拉宽、名段变回 1 行后仍保留 .nmwrap —— 那样定位会多占一行。
 * 所以 resize 时【整批重算】（先全撤再量），而不是沿用旧标记。
 * 阈值 1.5 倍行高：留 0.5 倍余量避免亚像素抖动误判。 */
function markWrappedBuildNames(root) {
  const scope = root || document;
  const rows = scope.querySelectorAll('.cc-bp');
  if (!rows.length) return 0;
  let changed = 0;
  for (const b of rows) {
    const nm = b.querySelector('.cc-bp-name');
    if (!nm) continue;
    if (b.classList.contains('nmwrap')) continue;   // 只增不减（见上）
    const lh = parseFloat(getComputedStyle(nm).lineHeight) || 14.85;
    if (nm.getBoundingClientRect().height > lh * 1.5) { b.classList.add('nmwrap'); changed++; }
  }
  return changed;
}
/* 从零重算：先清掉所有旧标记再重新判定。
 * resize / 字体就绪时必须走这条 —— 窗口宽度变了，之前的折行判定全部作废。 */
function resetWrappedBuildNames(root) {
  const scope = root || document;
  for (const b of scope.querySelectorAll('.cc-bp.nmwrap')) b.classList.remove('nmwrap');
}

function renderChars() {
  const grid = $('#charGrid');
  const list = filteredChars();
  const csb = $('#charSortBar');
  if (csb) csb.innerHTML = sortBtnHtml('char');

  grid.innerHTML = list.map(charCardHtml).join('') || '<p class="muted">没有匹配的角色。</p>';
  markWrappedBuildNames(grid); markWrappedBuildNames(grid);   // 只增不减，两轮足够收敛

  $('#enabledCount').textContent = state.characters.filter(c => c.enabled).length;
  $('#statCharCount').textContent = state.characters.length;
  const fc = $('#filterCount');
  if (fc) {
    if (charsFiltering()) {
      fc.classList.remove('hidden');
      fc.innerHTML = t('筛出') + ` <b>${list.length}</b> / ${state.characters.length}` + (isUiEn() ? '' : ' 个');
    } else {
      fc.classList.add('hidden');
    }
  }
  updateBatchState();

  grid.querySelectorAll('.char-card').forEach(card => {
    const c = list.find(x => x.id === card.dataset.id);
    if (c) bindCard(card, c);
  });
}

/* 条件词条（◇）浮窗文案：有理由就用理由，否则回退通用说明。多处复用，保证措辞一致。 */
function optTooltip(note) {
  // 悬停直接展示前提理由（如「携带西风秘典时值得堆」），不再叠「条件词条（…）」前缀；
  // 无理由时退化为极简说明。scheme 页 planSubText 同步此口径。
  // ⚠️ note 存放在 data.js（动态数据，不在 applyI18n 的data-en 覆盖范围），
  //    所以必须走 t() 查词典才能在英文态翻译 —— T_OPT_NOTE_EN 收录全部措辞。
  return note
    ? t(note)
    : t('满足条件时才需要');
}

/* 单张角色卡片的完整 HTML（整页渲染与单卡切换芯片共用，保证两种路径一致） */
function charCardHtml(c) {
  const el = ELEMENTS[c.element];
  const rg = c.region;
  const roleTxt = (c.roles || []).map(r => ROLE_NAME[r] || r).join('·');
  const list = c.builds || [];
  // 卡片展示哪一组 = 恒等于「主推」那一组（单一数据源：b.priority）。
  // 不再单独维护 ui.charView / state.buildView，从源头杜绝「改了主推却没同步展示」。
  const viewIdx = Math.max(0, list.findIndex(b => b.priority === 'main'));
  const mb = list[viewIdx] || mainBuild(c);
  const sets = mb.sets || [];
  const mainRow = (slot) => {
    const arr = (mb.main && mb.main[slot]) || [];
    if (!arr.length) return '';
    // 部位名按「数据语言」取（英文下 Sands / Goblet / Circlet），不再依赖 DOM 事后翻译
    return `<div class="cc-main-row"><span>${esc(slotShortName(slot))}</span><span class="ms">${
      arr.map(m => `<span class="ms r${m.rank}">${esc(mainStatName(slot, m.stat))}</span>`).join(' / ')
    }</span></div>`;
  };
  // 追加属性一行：与上方主要属性分区显示（虚线分隔 + 更暗字色），记号沿用抽屉里的
  // ★ = 必选、◇ = 条件词条（搭配了对应武器/命座才需要），避免与主要属性混淆。
  // 追加属性一行：复用方案页（合成方案）的同款 chip 样式，保证三处视觉一致——
  // 必需 = .gp-star（实心金边）、可选 = .gp-opt（虚线金边 + 悬停浮窗展示前提理由）、常规 = .gp-sub（中性）。
  const subRow = (b) => {
    const subs = (b && b.subs) || [];
    if (!subs.length) return '';
    return `<div class="cc-sub-row"><span>${esc(t('追加'))}</span><span class="ss">${
      subs.map(s => {
        const nm = esc(subStatName(s.id));
        if (s.req) return `<span class="gp-star" title="${esc(t('★必须（游戏内锁定方案的「必须」）'))}">★${nm}</span>`;
        if (s.opt) return `<span class="gp-opt" title="${esc(optTooltip(s.optNote))}">◇${nm}</span>`;
        return `<span class="gp-sub">${nm}</span>`;
      }).join('')
    }</span></div>`;
  };
  // 套装名 + 配装切换 合并为一个等宽按钮：左栏【编号 套装名】、右栏【定位】
  // 选中（viewIdx）= 金色高亮；未选中 = 普通色
  const builds = list.length
    ? list.map((b, i) => {
      const setTxt = buildSetsLabel(b, true);        // 角色卡片：套装用二字简称（其余位置一律全称）
      const stxt = cardSetNameHtml(setTxt);
      const dt = buildTagsOf(b);                     // 定位（大类 + 关键词）由套装派生，b.roles 不再参与展示
      const rTitle = dt.cats.concat(dt.kws).map(r => t(r)).join('/');
      const rInline = buildTagInline(dt, ROLE_SHOW_MAX);
      // 套装名段只在 2 字边界折行（两字名绝不折成两行、三字 2+1、四字 2+2，更长的名字整段保留）
      const nCls = nameBreakW2(setTxt) ? ' n2' : ' nfull';
      // 多套任选长名（名里带「 / 」）走 .wide：定位段独占下一行，不与长名挤同一行（见 styles.css）
      const wCls = setTxt.indexOf('/') >= 0 ? ' wide' : '';
      return `<button type="button" class="cc-bp${i === viewIdx ? ' on' : ''}${wCls}" data-vi="${i}" data-lad="${nameLadder(setTxt)}" aria-pressed="${i === viewIdx}" title="${esc(t('配装') + ' ' + (i + 1) + ' · ' + buildSetsLabel(b) + (rTitle ? ' · ' + rTitle : ''))}"><span class="cc-bp-idx">${i + 1}</span><span class="cc-bp-name${nCls}">${stxt}</span>${rInline ? `<span class="cc-bp-tag">${rInline}</span>` : ''}</button>`;
    }).join('')
  : `<span class="set-tag">${t('未配置套装')}</span>`;
  return `
  <div class="char-card ${c.enabled ? 'on' : ''}" data-id="${c.id}">
    <div class="cc-top">
      <span class="cc-elem" style="background:${el.color}22;color:${el.color};border:1px solid ${el.color}55">${el.name}</span>
      <span class="cc-name" title="${esc(c.name)}">${esc(c.name)}</span>
      ${charContentModified(c) ? `<span class="cc-mod" title="${t('与内置数据不同；可在角色编辑里「还原为内置数据」')}">${t('已修改')}</span>` : ''}
      <span class="cc-star ${c.enabled ? 'on' : ''}" data-toggle="${c.id}">${c.enabled ? '★' : '☆'}</span>
    </div>
    <div class="cc-meta">
      <span class="cc-region" style="color:${REGION_COLOR[rg] || '#9fb3c8'}">${esc(REGION_NAME[rg] || '其他')}</span>
      <span class="cc-dot">·</span>
      <span class="cc-role">${esc(roleTxt || '未分类')}</span>
    </div>
    <div class="cc-builds">${builds}</div>
    <div class="cc-main">
      ${mainRow('sands')}${mainRow('goblet')}${mainRow('circlet')}
    </div>
    <div class="cc-sub">${subRow(mb)}</div>
  </div>`;
}

/* 单卡点击：切换配装芯片 / 星标启用 / 打开编辑抽屉 */
function bindCard(card, c) {
  card.addEventListener('click', e => {
    const chip = e.target.closest('[data-vi]');
    if (chip) {
      e.stopPropagation();
      const vi = +chip.dataset.vi;
      // 卡片上选中哪套 = 把「主推」一并切到这套，其余降为备选。
      // 只改主推顺序不会标「已修改」（角色卡徽标只看词条内容）；切回出厂主推即可。
      // 展示与后台共用 b.priority 这一个数据源：卡片展示恒等于主推组，无需另存展示下标。
      if (c.builds && c.builds[vi]) {
        c.builds.forEach((b, i) => { b.priority = i === vi ? 'main' : 'alt'; });
      }
      save();
      const fresh = document.createElement('div');
      fresh.innerHTML = charCardHtml(c);
      const nc = fresh.firstElementChild;
      card.replaceWith(nc);
      bindCard(nc, c);
      renderPlan(); renderSubs();   // 主推变了，锁定方案 / 追加属性页跟着刷新
      return;
    }
    const tog = e.target.closest('[data-toggle]');
    if (tog) {
      const ch = state.characters.find(x => x.id === tog.dataset.toggle);
      ch.enabled = !ch.enabled;
      save(); renderChars(); renderPlan(); renderSubs();
      return;
    }
    openDrawer(c.id);
  });
}

/* ============================================================
 * 批量选择
 * ============================================================ */
/* 批量分组定义：属性 / 国度 / 定位，统一渲染、切换、刷新 */
const GROUPS = {
  element: {
    sel: '#elemBatch', attr: 'element',
    items: Object.entries(ELEMENTS).map(([id, e]) => ({ id, name: e.name, color: e.color })),
    match: (c, k) => c.element === k,
  },
  region: {
    sel: '#regionBatch', attr: 'region',
    items: REGIONS.map(r => ({ id: r.id, name: r.name, color: r.color })),
    match: (c, k) => c.region === k,
  },
  role: {
    sel: '#roleBatch', attr: 'role',
    items: ROLES.map(r => ({ id: r.id, name: r.name })),
    match: (c, k) => (c.roles || []).includes(k),
  },
};

function renderBatchBar() {
  Object.entries(GROUPS).forEach(([kind, g]) => {
    const box = $(g.sel);
    if (!box) return;
    box.innerHTML = g.items.map(it =>
      `<button class="btn sm ${it.color ? 'tag-btn' : ''}" data-${g.attr}="${it.id}"` +
      `${it.color ? ` style="--tc:${it.color}"` : ''}>${esc(it.name)}</button>`).join('');
    box.querySelectorAll(`[data-${g.attr}]`).forEach(b => {
      b.onclick = () => toggleGroup(kind, b.dataset[g.attr]);
    });
  });
  $$('[data-batch]').forEach(b => { b.onclick = () => applyBatch(b.dataset.batch); });
}

/* 按属性 / 国度 / 定位 整体切换：未全选 → 全选；已全选 → 取消 */
function toggleGroup(kind, key) {
  const g = GROUPS[kind];
  const list = state.characters.filter(c => g.match(c, key));
  if (!list.length) return toast('没有该分类的角色');
  const allOn = list.every(c => c.enabled);
  list.forEach(c => { c.enabled = !allOn; });
  const it = g.items.find(x => x.id === key);
  const label = (it ? it.name : key) + (kind === 'element' ? '属性' : '');
  afterBatch(label + (allOn ? `：已取消 ${list.length} 个` : `：已勾选 ${list.length} 个`));
}

/* 全选 / 全不选 / 反选 —— 作用于当前筛选结果 */
function applyBatch(mode) {
  const list = filteredChars();
  if (!list.length) return toast('当前筛选结果为空');
  if (mode === 'all')    list.forEach(c => { c.enabled = true; });
  if (mode === 'none')   list.forEach(c => { c.enabled = false; });
  if (mode === 'invert') list.forEach(c => { c.enabled = !c.enabled; });
  const scope = charsFiltering() ? '当前筛选结果' : '全部角色';
  afterBatch(scope + '：' + ({ all: '已全选', none: '已全不选', invert: '已反选' }[mode]));
}

function afterBatch(msg) {
  save(); renderChars(); renderPlan(); renderSubs();
  toast(msg);
}

/* 刷新批量按钮的高亮与计数 */
function updateBatchState() {
  Object.entries(GROUPS).forEach(([kind, g]) => {
    g.items.forEach(k => {
      const btn = document.querySelector(`${g.sel} [data-${g.attr}="${k.id}"]`);
      if (!btn) return;
      const list = state.characters.filter(c => g.match(c, k.id));
      const on = list.filter(c => c.enabled).length;
      /* 供启用栏「部分启用」角标读取：::after{content:attr(data-on)} */
      btn.dataset.on = String(on);
      btn.classList.toggle('on', list.length > 0 && on === list.length);
      btn.classList.toggle('partial', on > 0 && on < list.length);
      btn.title = `${k.name}：已启用 ${on} / ${list.length}`;
    });
  });
}

/* ============================================================
 * 编辑抽屉
 * ============================================================ */
/* 抽屉底部「还原内置」的可用态。
 * 必须在每次配装改动后重算——改动现在是即时生效的，只看「开抽屉那一刻」会漏：
 * 开抽屉时角色还没被改动 → 按钮隐藏，随后改了主推 / 删了组 → 其实已经可还原，按钮却不出现。 */
function syncRestoreCharBtn() {
  const btn = $('#btnRestoreChar');
  if (btn) btn.classList.toggle('hidden', !(editing && charCanRestore(editing)));
}
// 注：卡片「展示哪一组」现在由 b.priority 直接派生（见 charCardHtml 的 viewIdx），
// 不再需要 syncCharView 这类额外同步入口——改主推后 persistEditingChar 会重渲染卡片，
// 卡片自动选中新的主推组，从源头消灭「改了主推却没同步展示」这类遗漏。
function openDrawer(id) {
  const src = state.characters.find(c => c.id === id);
  if (!src) return;
  editing = JSON.parse(JSON.stringify(src));
  editingIsNew = false;
  ui.buildIdx = 0;
  $('#drawerTitle').textContent = t('编辑') + ' ' + d(src.name, (CHAR_META[src.name] && CHAR_META[src.name].en) || src.name);
  $('#btnDeleteChar').classList.remove('hidden');
  // 自定义角色没有出厂数据，不给「还原为内置数据」
  drawDrawer();
  syncRestoreCharBtn();
  showDrawer(true);
}

function openNewChar() {
  editing = {
    id: 'c_new_' + Date.now(),
    name: '', element: 'pyro', region: 'liyue', roles: ['maindps'],
    enabled: true, note: '', src: [], custom: true,
    builds: [freshBuild()],
  };
  editingIsNew = true;
  ui.buildIdx = 0;
  $('#drawerTitle').textContent = t('新增角色');
  $('#btnDeleteChar').classList.add('hidden');
  $('#btnRestoreChar').classList.add('hidden');
  drawDrawer();
  showDrawer(true);
}

function showDrawer(show) {
  $('#charDrawer').classList.toggle('hidden', !show);
  $('#modalMask').classList.toggle('hidden', !show);
  // 手机端分段按钮（元素 / 国度）可能横向溢出，把当前选中项滚到可见位置
  if (show) requestAnimationFrame(() => {
    $('#charDrawer').querySelectorAll('.seg').forEach(s => {
      const on = s.querySelector('.seg-btn.active');
      if (!on || s.scrollWidth <= s.clientWidth + 1) return;
      s.scrollLeft = on.offsetLeft - s.clientWidth / 2 + on.offsetWidth / 2;
    });
    fitNote();     // 浮窗显示出来之后才量得到备注的真实内容高度（隐藏时量到的是 0）
  });
}

function setOptions(sel) {
  return allSets().map(n => `<option value="${esc(n)}"${n === sel ? ' selected' : ''}>${esc(n)}</option>`).join('');
}

function syncCharMeta() {
  if (!editing) return;
  let target = state.characters.find(c => c.id === editing.id);
  if (!target) {
    if (!editingIsNew || !editing.name.trim()) return;
    target = { ...editing, builds: [freshBuild()] };
    state.characters.push(target);
    $('#btnDeleteChar').classList.remove('hidden');
  }
  ['name', 'element', 'region', 'roles', 'note', 'src'].forEach(key => {
    target[key] = Array.isArray(editing[key]) ? editing[key].slice() : editing[key];
  });
  save();
  renderChars(); renderPlan(); renderSubs();
}

/* 备注框高度自适应：初始 1 行 → 内容变多自动长高 → 到 CSS max-height（3 行）封顶，
 * 之后高度固定，超出部分由 CSS 转成框内上下滚动。
 * 量高度前必须先 height='auto'，否则量到的还是上一次写死的高度；
 * 空 / 隐藏状态下量到的都是 0（display:none），所以先看有没有可见盒子，没有就跳过，
 * 等浮窗真正显示出来（showDrawer 的 rAF）或内容有变化时再量。 */
function fitNote(el) {
  el = el || $('#edNote');
  if (!el || !el.getClientRects || !el.getClientRects().length) return;
  el.style.height = 'auto';
  const cs = getComputedStyle(el);
  const border = el.offsetHeight - el.clientHeight;   // box-sizing:border-box：把上下边框的高度补回来
  const min = parseFloat(cs.minHeight) || 0;           // 下限：1 行高
  const max = parseFloat(cs.maxHeight) || Infinity;    // 上限：3 行高（超出后由 CSS 固定高度 + 框内滚动）
  el.style.height = Math.min(Math.max(el.scrollHeight + border, min), max) + 'px';
}

/* 配装列表增删 / 还原后，同步「新增时套用」「从预置添加」两个下拉。
 * 复制来源优先绑 bkey（k:...），只有自定义组才退回下标（i:...）——
 * 否则删掉一组后，下拉里的旧序号会静默指向另一组。 */
function refreshAddSources() {
  if (!editing) return;
  const from = $('#edAddFrom');
  if (from) {
    const keep = from.value && from.value.startsWith('k:') ? from.value : '';
    from.innerHTML = '<option value="blank">' + t('空白（自行填写追加属性）') + '</option>' +
      editing.builds.map((b, i) => {
        const val = b.bkey ? 'k:' + b.bkey : 'i:' + i;
        return `<option value="${esc(val)}">${t('复制配装')} ${i + 1}（${esc(buildSetsLabel(b) || t('未选套装'))}）</option>`;
      }).join('');
    from.value = [...from.options].some(o => o.value === keep) ? keep : 'blank';
  }
  const preset = $('#edAddPreset'), lbl = $('#edPresetLbl');
  if (preset && lbl) {
    const list = factoryPresetOptions(editing);
    preset.innerHTML = '<option value="">' + t('（选择一个已删除的预置组）') + '</option>' +
      list.map(b => `<option value="${esc(b.bkey)}">${esc(buildSetsLabel(b))}</option>`).join('');
    preset.value = '';
    lbl.classList.toggle('hidden', !list.length);
  }
}

function drawDrawer() {
  const c = editing;
  const body = $('#drawerBody');

  // 备注框用多行 <textarea>：宽度铺满，rows=1 从一行高起步，内容变多自动换行长高、
  // 到 3 行封顶后转框内上下滚动（尺寸与上限见 styles.css 的 #edNote）。拼 HTML 时 ${esc(c.note)}
  // 必须顶格——紧跟开始标签的那个换行会被 HTML 解析器吃掉，正好用来保住备注自身的前导换行。
  body.innerHTML = `
  <div class="fgroup">
    <label>角色名称</label>
    <input type="text" id="edName" value="${esc(c.name)}" placeholder="例：胡桃">
  </div>

  <div class="fgroup">
    <label>元素属性</label>
    <div class="seg" id="edElem">
      ${Object.entries(ELEMENTS).map(([k, v]) =>
        `<button type="button" class="seg-btn ${c.element === k ? 'active' : ''}" data-elem="${k}">${v.name}</button>`).join('')}
    </div>
  </div>

  <div class="fgroup">
    <label>所属国度</label>
    <div class="seg" id="edRegion">
      ${REGIONS.map(r => `<button type="button" class="seg-btn ${c.region === r.id ? 'active' : ''}" data-region="${r.id}">${r.name}</button>`).join('')}
    </div>
  </div>

  <div class="fgroup">
    <span class="glabel">队伍定位 <span class="hint">可多选，影响批量筛选</span></span>
    <div class="chk-row" id="edRoles">
      ${ROLES.map(r => `<label class="chk"><input type="checkbox" data-role="${r.id}" ${(c.roles || []).includes(r.id) ? 'checked' : ''}> ${r.name}</label>`).join('')}
    </div>
  </div>

  <div class="fgroup">
    <span class="glabel">${t('圣遗物配装')} <span class="hint">${t('第 1 组为主推，其余为备选；单套=4件套，多套=从候选中任选两套散搭（2+2）')}</span></span>
    <p class="muted small" style="margin:-2px 0 10px">角色基础信息修改后立即生效；下面每组是一张<b>只读卡片</b>，要看 / 改词条（三部位主要属性与追加属性）请点「✎ 编辑」，在弹出窗口里点「保存」才生效。</p>
    <div id="edBuilds"></div>
    <div class="bm-row">
      <button type="button" class="btn sm primary" id="edAddBuild">+ 添加一组配装</button>
      <label class="fld">📋 新增时套用…
        <select id="edAddFrom"></select>
      </label>
      <label class="fld hidden" id="edPresetLbl">＋ 从预置添加
        <select id="edAddPreset"></select>
      </label>
    </div>
  </div>

  <div class="fgroup">
    <label>备注</label>
    <textarea id="edNote" rows="1" placeholder="例：主C，优先双暴；或用 2+2 过渡">
${esc(c.note)}</textarea>
  </div>
  <div class="fgroup">
    <label>${t('攻略来源')} <span class="hint">${t('每行标注来源：「米游社wiki」词条是配装数据的实际来源（数据源），作者攻略为延伸阅读（非数据源，本项目从不读取）；URL 可直接点击跳转；右侧 ✎ 编辑、✓ 确认、× 取消、− 删除，支持多个来源。留空表示暂无来源')}</span></label>
    <div id="edSrcList" class="src-list"></div>
    <button type="button" class="btn sm" id="edAddSrc">+ 添加链接</button>
  </div>`;

  // 元素切换
  body.querySelectorAll('#edElem .seg-btn').forEach(b => {
    b.onclick = () => {
      editing.element = b.dataset.elem;
      body.querySelectorAll('#edElem .seg-btn').forEach(x => x.classList.toggle('active', x === b));
      syncCharMeta();
    };
  });

  // 国度
  body.querySelectorAll('#edRegion .seg-btn').forEach(b => {
    b.onclick = () => {
      editing.region = b.dataset.region;
      body.querySelectorAll('#edRegion .seg-btn').forEach(x => x.classList.toggle('active', x === b));
      syncCharMeta();
    };
  });
  // 定位（多选）
  body.querySelectorAll('#edRoles input[data-role]').forEach(cb => {
    cb.onchange = () => {
      const set = new Set(editing.roles || []);
      if (cb.checked) set.add(cb.dataset.role); else set.delete(cb.dataset.role);
      editing.roles = ROLES.map(r => r.id).filter(id => set.has(id));
      if (!editing.roles.length) { editing.roles = ['maindps']; cb.checked = true; toast('至少保留一个定位'); }
      syncCharMeta();
    };
  });

  // 名称
  body.querySelector('#edName').oninput = e => { editing.name = e.target.value; syncCharMeta(); };
  body.querySelector('#edNote').oninput = e => {
    editing.note = e.target.value;   // 多行备注：保留换行，不做 trim
    fitNote(e.target);               // 内容变多 / 变少都跟着重算高度
    syncCharMeta();
  };

  // 攻略来源：一行一链接 = 可点击直接跳转(锚) + 可编辑 + 可删除(−)，可加多源
  let srcEditIdx = null;   // 当前正在编辑的来源行；null = 全部为「可跳转链接」态
  function commitSrc(i) {   // 确认：把输入框当前值写回并退出编辑态
    const wrap = body.querySelector('#edSrcList');
    const uInp = wrap.querySelector(`.src-url[data-i="${i}"]`);
    const url = uInp ? uInp.value.trim() : '';
    const list = (editing.src = editing.src || []);
    if (!url) list.splice(i, 1);            // 清空 URL = 删除该行
    else list[i] = { url, title: '' };
    srcEditIdx = null;
    renderSrcRows();
    syncCharMeta();
  }
  function renderSrcRows() {
    const wrap = body.querySelector('#edSrcList');
    const arr = (editing.src || []).map(normSrcItem).filter(Boolean);
    wrap.innerHTML = arr.length ? arr.map((it, i) => {
      const u = it.url;
      const on = srcEditIdx === i;
      const meta = srcMeta(it);
      const isData = meta.kind === 'data';
      const badge = isData
        ? `<span class="src-badge" title="${t('配装数据实际取自这里')}">${t('数据源')}</span>`
        : `<span class="src-badge guide" title="${t('米游社攻略，延伸阅读，非数据源')}">${t('攻略')}</span>`;
      return `
      <div class="src-row" data-i="${i}">
        <span class="src-kind ${isData ? 'is-data' : ''}" title="${isData ? t('配装数据的实际来源（真数据源）') : t('延伸阅读，非数据源')}">${esc(meta.label)}</span>
        ${badge}
        ${on
          ? `<input type="text" class="src-url" data-i="${i}" value="${esc(u)}" placeholder="https://..." spellcheck="false">
             <button type="button" class="src-ok" data-i="${i}" title="确认修改">✓</button>
             <button type="button" class="src-cancel" data-i="${i}" title="取消">×</button>`
          : `<a class="src-go" href="${esc(u)}" target="_blank" rel="noopener" title="点击打开：${esc(u)}">${esc(u)}</a>
             <button type="button" class="src-edit" data-i="${i}" title="编辑链接">✎</button>`}
        <button type="button" class="src-del" data-i="${i}" title="删除该链接">−</button>
      </div>`;
    }).join('') : '<div class="src-empty">暂无来源，点击下方「+ 添加链接」</div>';

    // 默认态：右侧「✎ 编辑」按钮 → 进入编辑态
    wrap.querySelectorAll('.src-edit').forEach(btn => {
      btn.onclick = () => {
        srcEditIdx = +btn.dataset.i;
        renderSrcRows();
        const inp = body.querySelector(`#edSrcList .src-url[data-i="${srcEditIdx}"]`);
        if (inp) inp.focus();
      };
    });
    // 编辑态：✓ 确认 / × 取消（mousedown 阻止输入框先失焦，交由 click 处理）
    wrap.querySelectorAll('.src-ok').forEach(btn => {
      btn.onmousedown = e => e.preventDefault();
      btn.onclick = () => commitSrc(+btn.dataset.i);
    });
    wrap.querySelectorAll('.src-cancel').forEach(btn => {
      btn.onmousedown = e => e.preventDefault();
      btn.onclick = () => { srcEditIdx = null; renderSrcRows(); };
    });
    // 编辑态：输入框失焦（焦点离开编辑区）= 确认；回车确认、Esc 取消
    wrap.querySelectorAll('.src-url').forEach(inp => {
      inp.onblur = e => {
        const rt = e.relatedTarget;
        if (rt && rt.classList && rt.classList.contains('src-url')) return;
        if (srcEditIdx === +inp.dataset.i) commitSrc(+inp.dataset.i);
      };
      inp.onkeydown = e => {
        if (e.key === 'Enter') { e.preventDefault(); commitSrc(+inp.dataset.i); }
        else if (e.key === 'Escape') {
          // 输入框里按 Esc 只取消这一行的编辑，别让冒泡去关掉整个角色浮窗
          e.preventDefault(); e.stopPropagation();
          srcEditIdx = null; renderSrcRows();
        }
      };
    });
    // 删除（两种状态都可用）
    wrap.querySelectorAll('.src-del').forEach(btn => {
      btn.onclick = () => {
        (editing.src = editing.src || []).splice(+btn.dataset.i, 1);
        if (srcEditIdx === +btn.dataset.i) srcEditIdx = null;
        renderSrcRows();
        syncCharMeta();
      };
    });
  }
  renderSrcRows();
  body.querySelector('#edAddSrc').onclick = () => {
    (editing.src = editing.src || []).push({ url: '', title: '' });
    srcEditIdx = (editing.src || []).length - 1;   // 新增后直接进编辑态
    renderSrcRows();
    const inp = body.querySelector(`#edSrcList .src-url[data-i="${srcEditIdx}"]`);
    if (inp) inp.focus();
  };

  // 新增配装组：空白 / 复制现有组；新增后立刻打开编辑浮窗（避免留下空套装组）
  body.querySelector('#edAddBuild').onclick = () => {
    const sel = body.querySelector('#edAddFrom');
    const v = sel ? sel.value : 'blank';
    // 复制来源优先绑 bkey（增删配装后序号会变，下标不可靠）；自定义组才退回下标
    let src = null;
    if (v.startsWith('k:')) src = editing.builds.find(b => b.bkey === v.slice(2)) || null;
    else if (v.startsWith('i:')) src = editing.builds[+v.slice(2)] || null;
    if (v !== 'blank' && !src) return toast('这一组配装已不存在，请重新选择');
    const nb = freshBuild('alt');
    if (src) {
      nb.main = JSON.parse(JSON.stringify(src.main || {}));
      nb.subs = JSON.parse(JSON.stringify(src.subs || []));
      // 定位不再复制：它由「所选套装」派生，复制套装即自动带上定位
    }
    editing.builds.push(nb);
    ui.buildIdx = editing.builds.length - 1;
    drawBuildCards();
    openBuildModal(ui.buildIdx, true);
  };
  // 从出厂预置添加：把删掉的内置组找回来
  const presetSel = body.querySelector('#edAddPreset');
  if (presetSel) presetSel.onchange = () => {
    const key = presetSel.value;
    if (!key) return;
    const fc = factoryCharOf(editing);
    const f = fc && (fc.builds || []).find(x => x.bkey === key);
    if (!f) return;
    editing.builds.push(factoryBuildCopy(f, editing));
    ui.buildIdx = editing.builds.length - 1;
    drawBuildCards();
    openBuildModal(ui.buildIdx, true);
    toast('已添加预置：' + (f.sets || []).filter(Boolean).join(' + '));
  };

  drawBuildCards();
  fitNote(edNote);   // 浮窗此刻已显示（如「还原为内置数据」后重绘）就立刻贴合备注内容高度；隐藏时内部会跳过
}

/* 抽屉里正在编辑的配装组 */
function curBuild() {
  if (!editing.builds.length) editing.builds.push({ sets: [], priority: 'main' });
  if (ui.buildIdx >= editing.builds.length) ui.buildIdx = 0;
  return editing.builds[ui.buildIdx];
}

/* 卡片上「三部位主要属性」的摘要：完整列出该部位的候选词条 */
function buildMainBrief(b) {
  return ['sands', 'goblet', 'circlet'].map(slot => {
    const arr = (b.main && b.main[slot]) || [];
    if (!arr.length) return null;
    const names = arr.map(m => mainStatName(slot, m.stat));
    return { slot, name: SLOTS.find(s => s.id === slot).name, txt: names.join(' / ') };
  }).filter(Boolean);
}
/* 配装卡片上「追加属性」的一行摘要：复用方案页同款 chip（★ 必选 / ◇ 条件词条 + 悬停浮窗），
 * 不再写「条件词条」文字（具体前提理由见图标 title 浮窗）。返回 HTML。 */
function buildSubBrief(b) {
  return (b.subs || []).map(s => {
    const nm = esc(subStatName(s.id));
    if (s.req) return `<span class="gp-star" title="${esc(t('★必须（游戏内锁定方案的「必须」）'))}">★${nm}</span>`;
    if (s.opt) return `<span class="gp-opt" title="${esc(optTooltip(s.optNote))}">◇${nm}</span>`;
    return `<span class="gp-sub">${nm}</span>`;
  }).join('');
}

/* 配装卡片（只读）：套装 + 三部位主要属性 + 追加属性 + 操作按钮
 * 改词条一律走二层浮窗（openBuildModal），卡片本身不直接改数据。 */
function drawBuildCards() {
  const box = $('#edBuilds');
  if (!box) return;
  // 主推排布与出厂不同时，给一个「只还原主推」的入口（不动任何词条内容）
  const prioMod = priorityModified(editing);
  // 出厂主推所在配装下标（用于「内置主推」标注）：仅当当前主推与出厂不一致时才显示
  let facMainIdx = -1;
  (editing.builds || []).forEach((b, i) => {
    const f = factoryBuildOf(editing, b);
    if (f && f.priority === 'main') facMainIdx = i;
  });
  box.innerHTML =
    (prioMod ? `<div class="bm-bar">
        <button type="button" class="btn sm" id="edRestorePrio">↩ 重置顺序</button>
        <span class="muted small">当前「主推 / 备选」的排布与内置不同（词条内容没变）</span>
      </div>` : '') +
    editing.builds.map((b, i) => {
    const sets = (b.sets || []).filter(Boolean);
    const f = factoryBuildOf(editing, b);
    const mod = f ? buildContentDiff(f, b) : false;
    const custom = !f;                 // 没有内置对应 → 自定义组，没有「整组还原」可点
    const canRestore = !!f;
    return `
    <div class="bm-card" data-bi="${i}">
      <div class="bm-t">
        <span class="prio-tag ${b.priority}">${b.priority === 'main' ? t('主推') : t('备选')}</span>
        ${prioMod && i === facMainIdx ? `<span class="bm-builtin" title="${t('出厂默认主推：当前主推与它不一致，点上方「重置顺序」可还原')}">${t('内置主推')}</span>` : ''}
        <span class="bm-name">${t('配装')} ${i + 1}　${esc(buildSetsLabel(b) || t('未选套装'))}</span>
        ${buildTagBadges(buildTagsOf(b), ROLE_SHOW_MAX)}
        <span class="bm-kind">${!sets.length ? t('未选择套装')
          : (buildNeed(b) === 2
            ? (sets.length <= 2 ? t('2+2 组合') : t('2+2 候选池（任选 2 套）'))
            : (sets.length === 1 ? t('4 件套') : t('4 件套（候选中任选 1 套）')))}</span>
        ${mod ? `<span class="bm-mod">${t('已修改')}</span>`
          : (custom ? `<span class="bm-mod custom" title="${esc(t('没有内置原样：这是你自己新增的配装组'))}">${t('自定义')}</span>` : '')}
      </div>
      <div class="bm-sum">
        ${buildMainBrief(b).map(m => `<div><span class="k">${m.name}</span>${esc(m.txt)}</div>`).join('')}
        <div><span class="k">${t('追加属性')}</span>${buildSubBrief(b) || t('未设置')}</div>
      </div>
      <div class="bm-ops">
        <button type="button" class="btn sm primary" data-bed="${i}">✎ 编辑</button>
        ${b.priority === 'main' ? '' : `<button type="button" class="btn sm" data-bmain="${i}">设为主推</button>`}
        ${canRestore && mod ? `<button type="button" class="btn sm" data-bres="${i}" title="套装 + 词条 + 主推全部回到内置原样">整组还原</button>` : ''}
        ${editing.builds.length > 1 ? `<button type="button" class="btn sm danger" data-bdel="${i}">删除</button>` : ''}
      </div>
    </div>`;
  }).join('');

  const rp = $('#edRestorePrio');
  if (rp) rp.onclick = () => {
    restorePriority(editing);
    persistEditingChar();     // 立即落盘 + 重渲染角色卡（与基础信息字段一致：点了就生效）
    drawBuildCards();
    toast('已还原主推排布');
  };
  box.querySelectorAll('[data-bed]').forEach(btn => {
    btn.onclick = () => openBuildModal(+btn.dataset.bed);
  });
  box.querySelectorAll('[data-bmain]').forEach(btn => {
    btn.onclick = () => {
      const i = +btn.dataset.bmain;
      editing.builds.forEach((b, j) => { b.priority = j === i ? 'main' : 'alt'; });
      persistEditingChar();   // 立即落盘 + 重渲染角色卡：卡片展示恒等于主推，自动切到新主推组
      drawBuildCards();
      toast('已设配装' + (i + 1) + '为主推');
    };
  });
  box.querySelectorAll('[data-bres]').forEach(btn => {
    btn.onclick = () => {
      const i = +btn.dataset.bres;
      if (!restoreBuild(editing, i)) return toast('这一组没有内置原样可还原');
      persistEditingChar();    // 立即落盘 + 重渲染角色卡（否则卡片上的「已修改」会残留）
      drawBuildCards();
      toast('已还原配装' + (i + 1) + '为内置数据');
    };
  });
  box.querySelectorAll('[data-bdel]').forEach(btn => {
    btn.onclick = () => {
      const i = +btn.dataset.bdel;
      if (editing.builds.length <= 1) return toast('至少保留一组配装');
      if (!confirm(t('确定删除配装') + (i + 1) + t('吗？删除后立即生效，自定义配装无法恢复。'))) return;
      const removed = editing.builds[i];
      editing.builds.splice(i, 1);
      markRemovedBuild(editing, removed);   // 记下删掉的是哪一组出厂配装
      if (!editing.builds.some(b => b.priority === 'main')) editing.builds[0].priority = 'main';
      if (ui.buildIdx >= editing.builds.length) ui.buildIdx = 0;
      persistEditingChar();    // 立即落盘 + 重渲染角色卡：卡片展示恒等于主推，自动切到当前主推组
      drawBuildCards();
      toast('已删除配装' + (i + 1));
    };
  });
  syncRestoreCharBtn();        // 改完重算「还原内置」是否可点（可还原状态会随改动变化）
  refreshAddSources();         // 增删 / 还原后同步「复制配装 N」「从预置添加」两个下拉
}

/* ============================================================
 * 属性选择：三层浮窗（添加主要属性 / 追加属性共用）
 * 只列出「还没被用上」的项，从源头杜绝重复
 * ============================================================ */
let pickHandler = null;
function openPicker(title, opts, hint, onPick) {
  pickHandler = onPick;
  /* 浮窗内容是动态写入的，写之前先过一遍词典 */
  $('#pickTitle').textContent = t(title);
  $('#pickHint').textContent = t(hint || '');
  const list = $('#pickList');
  if (!opts.length) {
    list.innerHTML = '<p class="muted small pick-empty">可选的都已经在列表里了。</p>';
  } else {
    list.innerHTML = opts.map(o =>
      `<button type="button" class="pick-opt" data-pk="${esc(o.value)}">${esc(t(o.label))}</button>`).join('');
    list.querySelectorAll('[data-pk]').forEach(b => {
      b.onclick = () => {
        /* 先接住回调再关窗：closePicker() 会把 pickHandler 置空，
         * 若关窗后再读 pickHandler，回调永远拿不到 → 选了属性却加不进去 */
        const v = b.dataset.pk, h = pickHandler;
        closePicker();
        if (h) h(v);
      };
    });
  }
  $('#pickMask').classList.remove('hidden');
  $('#pickBox').classList.remove('hidden');
}
function closePicker() {
  $('#pickMask').classList.add('hidden');
  $('#pickBox').classList.add('hidden');
  pickHandler = null;
}

/* ============================================================
 * 配装编辑：二层浮窗（草稿机制，点「保存」才写回 editing）
 * ============================================================ */
let bmDraft = null;      // 当前草稿（深拷贝）
let bmSlots = 2;         // 套装候选下拉的展示槽位数（≥ 实际候选数；「＋ 候选套装」可加）
let bmOrig = '';         // 打开时的 canon 快照，用于脏检查
let bmIndex = -1;
let bmIsNew = false;

function openBuildModal(i, isNew) {
  if (!editing) return;
  bmIndex = i;
  bmIsNew = !!isNew;
  bmDraft = JSON.parse(JSON.stringify(editing.builds[i] || freshBuild('alt')));
  bmOrig = canonBuildPrio(bmDraft);
  bmSlots = Math.max(2, (bmDraft.sets || []).filter(Boolean).length);   // 候选多时把槽位一次铺够
  $('#bmTitle').textContent = t('编辑配装') + ' ' + (i + 1) +
    (bmDraft.priority === 'main' ? t('（主推）') : t('（备选）'));
  const btnRes = $('#bmRestore');
  // 只有真正能对回出厂组的（bkey 命中）才给「还原这一组」；自定义组没有内置原样
  btnRes.classList.toggle('hidden', !factoryBuildOf(editing, bmDraft));
  drawBuildForm();
  $('#buildMask').classList.remove('hidden');
  $('#buildBox').classList.remove('hidden');
}
function bmDirty() { return canonBuildPrio(bmDraft) !== bmOrig; }

/* 通用「单行文本」弹窗：给条件词条填写前提理由等场景复用（基于现成的 .modal/.modal-l3）。
 * opts: { title, initial, placeholder, confirmText, cancelText, onConfirm(value), onCancel() }
 * 取消 / 点遮罩 / Esc 均视为放弃（不调用 onConfirm）；确认调用 onConfirm(trimmed value)。 */
let _reasonKeyHandler = null;
function openReasonModal(opts) {
  closeReasonModal();
  const o = opts || {};
  const mask = document.createElement('div');
  mask.className = 'modal-mask mask-l3';
  mask.id = 'optReasonMask';
  const box = document.createElement('div');
  box.className = 'modal modal-l3';
  box.id = 'optReasonBox';
  box.innerHTML =
    `<div class="modal-body">
       <h4 style="margin:0 0 10px;color:var(--gold2);font-size:14px;">${esc(o.title || '')}</h4>
       <input type="text" id="optReasonInput" class="opt-reason-input"
              value="${esc(o.initial || '')}" placeholder="${esc(o.placeholder || '')}" />
       <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:16px;">
         <button type="button" class="btn" id="optReasonCancel">${esc(o.cancelText || t('取消'))}</button>
         <button type="button" class="btn primary" id="optReasonOk">${esc(o.confirmText || t('确定'))}</button>
       </div>
     </div>`;
  mask.appendChild(box);
  document.body.appendChild(mask);
  const input = box.querySelector('#optReasonInput');
  const ok = () => { const v = input.value.trim(); closeReasonModal(); o.onConfirm && o.onConfirm(v); };
  const cancel = () => { closeReasonModal(); o.onCancel && o.onCancel(); };
  box.querySelector('#optReasonOk').onclick = ok;
  box.querySelector('#optReasonCancel').onclick = cancel;
  mask.onclick = (e) => { if (e.target === mask) cancel(); };
  input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); ok(); } };
  _reasonKeyHandler = (e) => { if (e.key === 'Escape') { e.preventDefault(); cancel(); } };
  document.addEventListener('keydown', _reasonKeyHandler);
  setTimeout(() => input.focus(), 0);
}
function closeReasonModal() {
  const m = document.getElementById('optReasonMask');
  if (m) m.remove();
  if (_reasonKeyHandler) { document.removeEventListener('keydown', _reasonKeyHandler); _reasonKeyHandler = null; }
}

function drawBuildForm() {
  const B = bmDraft;
  if (!Array.isArray(B.roles)) B.roles = [];
  const sets = (B.sets || []).filter(Boolean);
  // 套装候选池：1 套 = 4 件套；≥2 套 = 从候选里任选两套散搭（2+2，不重复同一套）
  const slots = Math.max(bmSlots, sets.length, buildNeed(B) === 2 ? 2 : 1);
  const sbox = $('#bmSets');
  sbox.innerHTML = '';
  for (let k = 0; k < slots; k++) {
    if (k) {
      const plus = document.createElement('span');
      plus.className = 'bm-plus';
      plus.textContent = '+';
      sbox.appendChild(plus);
    }
    const sel = document.createElement('select');
    sel.className = 'bm-set';
    sel.innerHTML = '<option value="">' + (k === 0 ? '（选择套装）' : '（候选套装）') + '</option>' + setOptions(sets[k]);
    sel.value = sets[k] || '';
    sel.onchange = () => {
      const arr = (B.sets || []).filter(Boolean);
      arr[k] = sel.value || null;
      B.sets = arr.filter(Boolean);
      drawBuildForm();
    };
    // 2+2 池内不支持重复套：其他槽位已选的套装在本槽置灰
    sel.querySelectorAll('option').forEach(o => {
      if (o.value && sets.some((s, j) => j !== k && s === o.value)) o.disabled = true;
    });
    sbox.appendChild(sel);
  }
  const addBtn = $('#bmAddSet');
  if (addBtn) addBtn.onclick = () => { bmSlots = slots + 1; drawBuildForm(); };
  // 形态：候选 ≥2 时才能选「任选 2 套散搭」或「四件套任选其一」
  const needWrap = $('#bmNeedWrap'), needSel = $('#bmNeed');
  if (needWrap && needSel) {
    needWrap.classList.toggle('hidden', sets.length < 2);
    needSel.value = (B.need === 2 || B.need === 4) ? String(B.need) : '';
    needSel.onchange = () => { B.need = needSel.value ? +needSel.value : null; drawBuildForm(); };
  }
  const nSet = sets.length;
  $('#bmKind').textContent = !nSet ? '未选择套装'
    : (buildNeed(B) === 2
      ? (nSet <= 2 ? '2+2 组合' : '2+2 候选池（任选 2 套）')
      : (nSet === 1 ? '4 件套' : '4 件套（候选中任选 1 套）'));
  // 主推
  const prio = $('#bmPrio');
  prio.checked = B.priority === 'main';
  prio.onchange = () => { B.priority = prio.checked ? 'main' : 'alt'; };
  // 📋 套用：其他配装组 / 出厂预置 / 追加属性预设
  const cf = $('#bmCopyFrom');
  const presets = factoryPresetOptions(editing);
  cf.innerHTML =
    '<option value="">（不改，保持当前）</option>' +
    '<optgroup label="复制其他配装组">' +
      editing.builds.map((b, j) => j === bmIndex ? '' :
        `<option value="b${j}">配装${j + 1}（${esc(buildSetsLabel(b) || '未选套装')}）</option>`).join('') +
    '</optgroup>' +
    (presets.length ? '<optgroup label="出厂预置">' +
      presets.map(b => `<option value="f${esc(b.bkey)}">${esc(buildSetsLabel(b))}</option>`).join('') +
    '</optgroup>' : '') +
    '<optgroup label="追加属性预设（仅追加属性）">' +
      Object.keys(SUB_PRESETS).map(k => `<option value="p${k}">${esc(SUB_PRESET_NAMES[k])}</option>`).join('') +
    '</optgroup>';
  cf.onchange = () => {
    const v = cf.value;
    if (!v) return;
    if (v[0] === 'b') {
      const src = editing.builds[+v.slice(1)];
      if (!src) return;
      B.sets = (src.sets || []).filter(Boolean).slice();
      B.need = (src.need === 2 || src.need === 4) ? src.need : null;
      B.main = JSON.parse(JSON.stringify(src.main || {}));
      B.subs = JSON.parse(JSON.stringify(src.subs || []));
      // 定位不参与复制：它跟着套装走，套装复制过来定位自然一致（避免「定位一并套用」的误导）
      toast('已复制配装' + (+v.slice(1) + 1) + '的套装与词条（定位随套装自动派生）');
    } else if (v[0] === 'f') {
      const key = v.slice(1);
      const fc = factoryCharOf(editing);
      const f = fc && (fc.builds || []).find(x => x.bkey === key);
      if (!f) return;
      const fb = factoryBuildCopy(f, editing);
      B.sets = fb.sets;
      B.need = fb.need;
      B.bkey = fb.bkey;
      B.fcanon = fb.fcanon;   // 身份切到该出厂组，避免下次加载被 fcanon 修复拉回旧组
      delete B.own;
      B.main = fb.main;
      B.subs = fb.subs;
      // 定位由套装派生，不再从预置里带过来
      toast('已套用出厂预置：' + buildSetsLabel(B));
      $('#bmRestore').classList.remove('hidden');
    } else {
      B.subs = toSubs(SUB_PRESETS[v.slice(1)] || SUB_PRESETS.crit);
      toast('已套用预设：' + SUB_PRESET_NAMES[v.slice(1)]);
    }
    drawBuildForm();
  };
  // 三部位主要属性：复用 drawMains，控件 id 前缀 bm
  const mbox = $('#bmMainBox');
  mbox.innerHTML = ['sands', 'goblet', 'circlet'].map(slot => `
    <div class="fgroup">
      <span class="glabel">${t(SLOTS.find(s => s.id === slot).name + '主要属性')} <span class="hint">${t('越靠前优先级越高')}</span></span>
      <div class="ms-list" id="bmMain_${slot}"></div>
      <button type="button" class="btn sm" id="bmAdd_${slot}">+ 添加主要属性</button>
    </div>`).join('');
  ['sands', 'goblet', 'circlet'].forEach(slot => {
    $('#bmAdd_' + slot).onclick = () => {
      const used = new Set(B.main[slot].map(m => m.stat));
      const next = MAIN_STATS[slot].find(s => !used.has(s.id));
      if (!next) return toast('该部位已添加全部主要属性');
      B.main[slot].push({ stat: next.id, rank: B.main[slot].length + 1, op: '>' });
      renank(B, slot); drawMains(B, 'bm');
    };
  });
  drawMains(B, 'bm');
  // 功能定位：只读展示（由所选套装派生，统一在「套装管理」里改），不打断上面的表单状态
  drawBuildRoles();
  // 追加属性：按属性库顺序直接加入第一个尚未使用的属性，之后可在行内修改
  const add = $('#bmAddSub');
  add.onclick = () => {
    const used = new Set(B.subs.map(s => s.id));
    const next = SUB_STATS.find(s => !used.has(s.id));
    if (!next) return toast('已添加全部追加属性');
    B.subs.push({ id: next.id, req: false, op: '>' });
    drawSubs(B, 'bm');
  };
  drawSubs(B, 'bm');
}

/* 配装功能定位：只读展示。
 * 定位由所选套装的 2 / 4 件套效果语义派生（单套 = pos2 ∪ pos4，2+2 = 两套 pos2 并集），
 * 这里不能再勾选 / 自定义 —— 想改定位请到「数据管理 → 套装管理」里改对应套装的定位。 */
function drawBuildRoles() {
  const B = bmDraft;
  const box = $('#bmRoles');
  if (!box) return;
  const sets = (B.sets || []).filter(Boolean);
  if (!sets.length) {
    box.innerHTML = `<span class="muted small">${esc(t('先选择套装，定位会按套装效果自动派生'))}</span>`;
    return;
  }
  const tags = buildTagsOf(B);
  const empty = !tags.cats.length && !tags.kws.length;
  box.innerHTML = empty
    ? `<span class="muted small">${esc(t('所选套装暂无可识别的定位；可在「套装管理」里为它点选定位。'))}</span>`
    : `<span class="brole-list">${tags.cats.map(r => `<span class="brole">${esc(r)}</span>`).join('')}</span>
       <span class="brole-list">${tags.kws.map(r => `<span class="brole kw">${esc(r)}</span>`).join('')}</span>
       <span class="muted small">${esc(t('大类 → 关键词，均由套装效果派生，统一在「套装管理」里修改。'))}</span>`;
}

/* 保存：写回 editing.builds，主推唯一，关浮窗并重绘卡片 */
function saveBuildModal() {
  const B = bmDraft;
  const idx = bmIndex;               // closeBuildModal 会清空 bmIndex，提示要用保存前的序号
  const pool = (B.sets || []).filter(Boolean);
  if (!pool.length) return toast('请至少选择一个套装');
  if (new Set(pool).size !== pool.length) return toast('同一套装只能选一次：2+2 不支持重复套');
  editing.builds[idx] = JSON.parse(JSON.stringify(B));
  if (B.priority === 'main') editing.builds.forEach((b, j) => { if (j !== idx) b.priority = 'alt'; });
  else if (!editing.builds.some(b => b.priority === 'main')) editing.builds[0].priority = 'main';
  closeBuildModal(true);
  persistEditingChar();
  drawBuildCards();
  toast('已保存配装' + (idx + 1));
}

function persistEditingChar() {
  if (!editing) return;
  const c = JSON.parse(JSON.stringify(editing));
  c.name = (c.name || '').trim();
  if (!c.name) return;
  c.builds = (c.builds || [])
    .filter(b => b.sets && b.sets.length)
    .map(b => normalizeBuild(b, c));
  if (!c.builds.length) return;
  // 墓碑只保留「确实还缺着」的出厂组：从预置加回来 / 整组还原后自动清掉
  const present = new Set(c.builds.map(b => b.bkey).filter(Boolean));
  const removedBkeys = [...new Set((Array.isArray(c.removedBkeys) ? c.removedBkeys : [])
    .filter(k => typeof k === 'string' && k))].filter(k => !present.has(k));
  if (removedBkeys.length) c.removedBkeys = removedBkeys;
  else delete c.removedBkeys;
  c.src = (c.src || []).map(normSrcItem).filter(x => x && x.url)
    .filter((v, i, a) => a.findIndex(z => z.url === v.url) === i);
  delete c.main; delete c.subs;
  const i = state.characters.findIndex(x => x.id === c.id);
  if (i >= 0) state.characters[i] = c;
  else state.characters.push(c);
  // editing 继续保持为独立草稿（否则与 state.characters[i] 共享同一对象，
  // 抽屉里后续未保存的编辑会直接改坏真实角色数据）
  editing = JSON.parse(JSON.stringify(c));
  save();
  renderChars(); renderPlan(); renderSubs();
}
/* 关闭：force=false 且有未保存改动时弹确认
 * 关键：如果这一组是刚「新增」出来的，放弃时必须把它撤掉 ——
 * 否则点取消后列表里会凭空多一组（之前就漏了这一步） */
function closeBuildModal(force) {
  if (!force && bmDirty() && !confirm('有未保存的修改，确定放弃吗？')) return;
  $('#buildMask').classList.add('hidden');
  $('#buildBox').classList.add('hidden');
  const wasNew = bmIsNew, idx = bmIndex;
  bmDraft = null; bmOrig = ''; bmIndex = -1; bmIsNew = false;
  if (wasNew && !force && editing && editing.builds.length > 1) {
    editing.builds.splice(idx, 1);
    if (!editing.builds.some(b => b.priority === 'main')) editing.builds[0].priority = 'main';
    if (ui.buildIdx >= editing.builds.length) ui.buildIdx = 0;
  }
  if (wasNew && !force) drawBuildCards();
}
/* ESC / 点遮罩走这里（不 force，保留确认提示） */
function cancelBuildModal() { closeBuildModal(false); }

/* 三部位主要属性编辑器：B = 要渲染的配装组，prefix = 控件 id 前缀（'ed' 或 'bm'）
 * 无参调用时回落到抽屉里的当前组，供老调用点兼容。 */
function drawMains(B, prefix) {
  if (!B) B = curBuild();
  prefix = prefix || 'ed';
  ['sands', 'goblet', 'circlet'].forEach(slot => {
    const box = $('#' + prefix + 'Main_' + slot);
    if (!box) return;
    const arr = B.main[slot];
    box.innerHTML = arr.map((m, i) => `
      <div class="ms-item" data-mi="${i}" data-slot="${slot}">
        ${i === 0
          ? '<span class="ord">最优</span>'
          : `<button type="button" class="op-btn ${m.op === '=' ? 'eq' : ''}" data-mop="${i}" title="与上一条的重要度关系：= 同为最想要，> 较次之">${m.op === '=' ? '=' : '>'}</button>`}
        <select data-msel="${i}">${MAIN_STATS[slot].map(s =>
          `<option value="${s.id}"${s.id === m.stat ? ' selected' : ''}>${s.name}</option>`).join('')}</select>
        <span class="ms-ops">
          <button type="button" class="drag-handle" title="拖动调整顺序" aria-label="拖动调整顺序">☷</button>
          <button type="button" class="rm" data-rmm="${i}">×</button>
        </span>
      </div>`).join('') || '<p class="muted small">未设置</p>';

    box.querySelectorAll('[data-msel]').forEach(sel => {
      sel.onchange = () => {
        const i = +sel.dataset.msel;
        // 换到已存在的另一条会造成重复，直接回滚并提示
        if (arr.some((x, j) => j !== i && x.stat === sel.value)) {
          toast('该主要属性已在列表中');
          drawMains(B, prefix);
          return;
        }
        B.main[slot][i].stat = sel.value;
      };
    });
    box.querySelectorAll('[data-mop]').forEach(b => b.onclick = () => {
      const slot = b.closest('.ms-item').dataset.slot;
      const i = +b.dataset.mop;
      const it = B.main[slot][i];
      it.op = it.op === '=' ? '>' : '=';
      drawMains(B, prefix);
    });
    bindDragSort(box, '.ms-item', row => +row.dataset.mi, (from, to) => {
      const [item] = arr.splice(from, 1);
      arr.splice(to, 0, item);
      renank(B, slot); drawMains(B, prefix);
    });
    box.querySelectorAll('[data-rmm]').forEach(b => b.onclick = () => {
      B.main[slot].splice(+b.dataset.rmm, 1);
      renank(B, slot); drawMains(B, prefix);
    });
  });
}
function renank(B, slot) { (B || curBuild()).main[slot].forEach((m, i) => { m.rank = i + 1; }); }

function bindDragSort(box, rowSelector, getIndex, move) {
  box.querySelectorAll('.drag-handle').forEach(handle => {
    let drag = null;
    const clear = () => {
      if (!drag) return;
      drag.row.classList.remove('dragging');
      box.querySelectorAll('.drag-over').forEach(row => row.classList.remove('drag-over'));
      drag = null;
    };
    handle.onpointerdown = event => {
      if (event.button !== 0) return;
      const row = handle.closest(rowSelector);
      drag = { row, from: getIndex(row), target: null };
      row.classList.add('dragging');
      handle.setPointerCapture(event.pointerId);
      event.preventDefault();
    };
    handle.onpointermove = event => {
      if (!drag) return;
      const target = [...box.querySelectorAll(rowSelector)].find(row => {
        const rect = row.getBoundingClientRect();
        return event.clientY >= rect.top && event.clientY <= rect.bottom;
      });
      box.querySelectorAll('.drag-over').forEach(row => row.classList.remove('drag-over'));
      if (target && target !== drag.row) {
        target.classList.add('drag-over');
        drag.target = target;
      }
    };
    handle.onpointerup = () => {
      if (!drag) return;
      const target = drag.target;
      if (target) {
        const from = drag.from;
        const to = getIndex(target);
        if (from !== to) move(from, to);
      }
      clear();
    };
    handle.onpointercancel = clear;
  });
}

/* 追加属性：与主要属性一致的「排序」编辑器，外加 ★必选 开关 */
function drawSubs(B, prefix) {
  if (!B) B = curBuild();
  prefix = prefix || 'ed';
  const box = $('#' + prefix + 'Subs');
  if (!box) return;
  const subs = B.subs;
  box.innerHTML = subs.map((s, i) => `
    <div class="ms-item" data-si="${i}">
      ${i === 0
        ? '<span class="ord">最优</span>'
        : `<button type="button" class="op-btn ${s.op === '=' ? 'eq' : ''}" data-op="${i}" title="与上一条的重要度关系：= 同为最想要，> 较次之">${s.op === '=' ? '=' : '>'}</button>`}
      <select data-ssel="${i}">${SUB_STATS.map(t =>
        `<option value="${t.id}"${t.id === s.id ? ' selected' : ''}>${t.name}</option>`).join('')}</select>
      <span class="ms-ops">
        <button type="button" class="star-btn ${s.req ? 'on' : ''}" data-st="${i}" title="★必须（游戏内锁定方案的「必须」）">${s.req ? '★' : '☆'}</button>
        <button type="button" class="opt-btn ${s.opt ? 'on' : ''}" data-so="${i}"
          title="${s.opt ? esc(optTooltip(s.optNote)) : esc(t('标记为条件词条：将弹窗让你填写前提理由'))}">◇</button>
        <button type="button" class="drag-handle" title="拖动调整顺序" aria-label="拖动调整顺序">☷</button>
        <button type="button" class="rm" data-sr="${i}">×</button>
      </span>
    </div>`).join('') || '<p class="muted small">未设置，可在下方添加</p>';

  // 已选的追加属性也能直接换（与主要属性一致），换到重复项会回滚提示
  box.querySelectorAll('[data-ssel]').forEach(sel => {
    sel.onchange = () => {
      const i = +sel.dataset.ssel;
      if (subs.some((x, j) => j !== i && x.id === sel.value)) {
        toast('该追加属性已在列表中');
        drawSubs(B, prefix);
        return;
      }
      subs[i].id = sel.value;
      drawSubs(B, prefix);
    };
  });
  box.querySelectorAll('[data-st]').forEach(b => b.onclick = () => {
    const i = +b.dataset.st;
    subs[i].req = !subs[i].req;
    if (subs[i].req) { subs[i].opt = false; subs[i].optNote = ''; }   // ★ 与 ◇ 互斥：必选就不可能是条件项
    drawSubs(B, prefix);
  });
  box.querySelectorAll('[data-so]').forEach(b => b.onclick = () => {
    const i = +b.dataset.so;
    if (subs[i].opt) {
      // 取消「可选」：清除标记与理由；再次点开时不保留上一次的理由
      subs[i].opt = false;
      subs[i].optNote = '';
      drawSubs(B, prefix);
    } else {
      // 添加「可选」：弹窗填写前提理由（不再从出厂 subRules.optional 自动带出）
      openReasonModal({
        title: t('条件词条的前提理由'),
        initial: subs[i].optNote || '',
        placeholder: t('例如：携带西风秘典时需要 / 六命可选防御力'),
        confirmText: t('标记为可选'),
        onConfirm: (v) => {
          subs[i].opt = true;
          subs[i].req = false;   // ◇ 与 ★ 互斥：条件项不可能是必选
          subs[i].optNote = v;   // 空字符串也接受（悬停回退通用说明）
          drawSubs(B, prefix);
        },
        // 取消：保持 opt=false，不写理由
      });
    }
  });
  box.querySelectorAll('[data-op]').forEach(b => b.onclick = () => {
    const i = +b.dataset.op;
    subs[i].op = subs[i].op === '=' ? '>' : '=';
    drawSubs(B, prefix);
  });
  bindDragSort(box, '.ms-item', row => +row.dataset.si, (from, to) => {
    const [item] = subs.splice(from, 1);
    subs.splice(to, 0, item);
    drawSubs(B, prefix);
  });
  box.querySelectorAll('[data-sr]').forEach(b => b.onclick = () => {
    subs.splice(+b.dataset.sr, 1);
    drawSubs(B, prefix);
  });
  const add = $('#' + prefix + 'AddSub');
  if (add) add.value = '';
}

/* 一组空的配装（默认双暴输出词条需求） */
function freshBuild(priority) {
  return {
    sets: [],
    priority: priority || 'main',
    roles: [],
    own: true,                 // 用户新建的配装组：默认没有出厂身份
    main: { sands: [], goblet: [], circlet: [] },
    subs: [],
  };
}

function saveChar() {
  const c = editing;
  if (!c.name.trim()) return toast('请填写角色名称');
  c.name = c.name.trim();
  const before = c.builds.length;
  c.builds = c.builds
    .filter(b => b.sets && b.sets.length)
    .map(b => normalizeBuild(b, c));
  if (before !== c.builds.length) toast(`已忽略 ${before - c.builds.length} 组未选套装的配装`);
  if (!c.builds.length) {
    // 兜底：优先用出厂第 1 组（带 bkey，之后还能「还原这一组」），没有就用空白组
    const fc = factoryCharOf(c);
    c.builds = fc && fc.builds && fc.builds.length
      ? [factoryBuildCopy(fc.builds[0], c)]
      : [freshBuild()];
  }
  if (!c.builds.some(b => b.priority === 'main')) c.builds[0].priority = 'main';
  c.src = (c.src || []).map(normSrcItem).filter(x => x && x.url)   // 去空 + 转对象
    .filter((v, i, a) => a.findIndex(z => z.url === v.url) === i);  // 按 url 去重
  delete c.main; delete c.subs;   // 词条需求已完全下沉到配装组

  const i = state.characters.findIndex(x => x.id === c.id);
  if (i >= 0) state.characters[i] = c;
  else state.characters.push(c);
  save(); showDrawer(false);
  renderChars(); renderPlan(); renderSubs();
  toast('已保存 ' + c.name);
}

/* ============================================================
 * 页面 ②：锁定方案
 * ============================================================ */
function tierLabel(t) {
  return t === 'keep' ? '必留' : (t === 'trans' ? '过渡' : '低优先');
}
function tierClass(t) {
  return t === 'keep' ? 'keep' : (t === 'trans' ? 'trans' : 'fodder');
}

function renderPlan() {
  closeStatTip();   // 方案页重渲染后旧的属性小窗会指向已经不存在的 chip，先收起
  closeCharTip();   // 需求角色弹窗同理：它挂在 body 上，重渲染后必须收起
  closeCharAttr();  // 第二层的角色属性小窗也一起收（它引用的是重渲染前的角色）
  const includeAlt = $('#planAltBuild').checked;
  const hideUnused = $('#planHideUnused').checked;
  const plan = computePlan(includeAlt);
  const starFilter = state.planStar || 'all';   // 星级档：all / 5 / 4
  const slotFilter = $('#planSlotFilter').value;

  // 星级切换按钮态与 state 同步（备份恢复、切页回来也要一致）
  const starSeg = $('#planStarSeg');
  if (starSeg) starSeg.querySelectorAll('.seg-btn').forEach(x =>
    x.classList.toggle('active', (x.dataset.star || 'all') === starFilter));

  // 下拉：只列当前星级档的套装；切档后旧的选中项若不在档内，回落「全部套装」
  const sel = $('#planSetFilter');
  const cur = sel.value;
  const starSets = allSets().filter(n => starFilter === 'all' || String(setRarityOf(n)) === starFilter);
  sel.innerHTML = '<option value="all">全部套装</option>' +
    starSets.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
  sel.value = (cur && starSets.indexOf(cur) >= 0) ? cur : 'all';
  const setFilter = sel.value || 'all';

  const enabled = state.characters.filter(c => c.enabled).length;
  const psb = $('#planSortBar');
  if (psb) psb.innerHTML = sortBtnHtml('plan', true);

  if (!enabled) {
    $('#planBody').innerHTML = '<div class="card"><p class="muted">请先在「① 角色配置」页勾选你要养的角色，这里会自动生成锁定方案。</p></div>';
    $('#planSummary').innerHTML = '';
    $('#pickInfo').innerHTML = '';
    return;
  }

  // 星级档在源头过滤：下方区块列表与顶部汇总（涉及套装 / 采纳方案总数）都跟着变
  let blocks = Array.from(plan.entries())
    .filter(([name]) => starFilter === 'all' || String(setRarityOf(name)) === starFilter);
  // 统计
  let usedSets = 0, fodderSets = 0, planCount = 0, overSets = 0;
  blocks.forEach(([name, b]) => {
    const has = b.users.size > 0;
    if (has) usedSets++; else fodderSets++;
  });

  renderKeepRules();   // 规则面板：启用状态 + 计数

  // 套装块顺序：图鉴 = 套装库顺序，推荐 = 用的人多在前；再按偏好决定正序 / 倒序
  const ordered = applySort(
    blocks.filter(([name]) => setFilter === 'all' || name === setFilter)
          .filter(([name, b]) => !hideUnused || b.users.size > 0),
    'plan', cmpPlanSets());
  const html = ordered.map(([name, b]) => renderSetBlock(name, b, slotFilter)).join('');

  blocks.forEach(([name, b]) => {
    if (!b.users.size) return;
    const chars = state.characters.filter(c => c.enabled && b.users.has(c.name));
    const res = adoptedPlans(chars, name);
    planCount += res.length;
    if (res.length > GAME_MAX_PRESET) overSets++;
  });

  const overTip = overSets
    ? `<div class="pick-warn" data-en="⚠️ <b>${overSets}</b> set(s) adopted more than ${GAME_MAX_PRESET} plans (${planCount} in total). A set holds <b>at most ${GAME_MAX_PRESET} custom presets</b> in game — untick some below or compress them with &quot;Merge into&hellip;&quot;.">⚠️ 有 <b>${overSets}</b> 个套装采纳了超过 ${GAME_MAX_PRESET} 套方案（当前共 ${planCount} 套）。
       游戏内每种套装<b>至多 ${GAME_MAX_PRESET} 个自定义预设</b>，请在下方取消勾选或用「并入…」压缩到 ${GAME_MAX_PRESET} 套以内。</div>`
    : '';
  $('#pickInfo').innerHTML = overTip;

  $('#planSummary').innerHTML = `
    <div class="stat-box"><div class="sv">${enabled}</div><div class="sl">启用角色</div></div>
    <div class="stat-box"><div class="sv">${usedSets}</div><div class="sl">涉及套装</div></div>
    <div class="stat-box"><div class="sv">${planCount}</div><div class="sl">采纳方案总数</div></div>
    <div class="stat-box"><div class="sv">${fodderSets}</div><div class="sl">可整套清理的套装</div></div>`;

  // 页眉是 JS 拼出来的整串，applyI18n 的「文本节点精确整串匹配」永远命中不了，
  // 必须生成时就翻：模板走 tf()，角色名逐个走 t()（导出/复制文本另算，那侧保持中文）。
  $('#printMeta').textContent =
    tf('启用角色：{names}', { names: state.characters.filter(c => c.enabled).map(c => t(c.name)).join('、') }) +
    '　|　' + tf('生成时间：{time}', { time: new Date().toLocaleString(isUiEn() ? 'en-US' : 'zh-CN') });

  $('#planBody').innerHTML = html || '<div class="card"><p class="muted">没有符合条件的套装。</p></div>';
  fitPieceBoardGroups($('#planBody'));
}

const ELEM_DMG_STATS = ['pyro', 'hydro', 'cryo', 'electro', 'anemo', 'geo', 'dendro', 'phys'];

/* 渲染「散件 / 过渡 保留规则」面板：开关 + 编辑
 *   内置规则也能改：改动存进 overrides 覆盖层，标「已修改」，可一键「恢复默认」。
 *   启用后每条规则会生成一份候选方案，与角色聚类结果同权出现在候选区 */
function renderKeepRules() {
  const wrap = $('#keepRuleList');
  if (!wrap || !state || !state.keepRules) return;
  const active = activeKeepRules();

  wrap.innerHTML = allKeepRules().map(r => {
    const on = keepRuleEnabled(r.id);
    const slotTxt = slotName(r.slot) || '';
    const mainsTxt = (r.mains || []).map(id => mainStatName(r.slot, id)).join(' / ') || '不限';
    const poolTxt = (r.pool || []).map(id => subStatName(id)).join('、');
    const reqTxt = (r.required || []).map(id => '★' + subStatName(id)).join('、');
    const modified = !!r.builtin && !!keepRuleOverride(r.id);
    return `
      <label class="kr-item${on ? ' on' : ''}">
        <input type="checkbox" data-kr-toggle="${esc(r.id)}"${on ? ' checked' : ''}>
        <span class="kr-name">${esc(keepRuleName(r.name))}</span>
        <span class="kr-slot">${esc(slotTxt)}</span>
        ${modified ? `<span class="kr-mod" title="${t('已改过，点「恢复默认」可还原')}">${t('已修改')}</span>` : ''}
        <span class="kr-cond">${esc(mainsTxt)}${poolTxt ? `　·　${t('追加属性：')}${esc(poolTxt)}` : ''}${reqTxt ? `　·　${t('★必需：')}${esc(reqTxt)}` : ''}</span>
        ${r.desc ? `<span class="kr-desc">${esc(r.desc)}</span>` : ''}
        <span class="kr-btns">
          <button type="button" class="kr-edit" data-kr-edit="${esc(r.id)}" title="修改这条规则">编辑</button>
          ${modified ? `<button type="button" class="kr-reset" data-kr-reset="${esc(r.id)}" title="放弃修改，恢复出厂设置">恢复默认</button>` : ''}
          ${r.builtin ? '' : `<button type="button" class="kr-del" data-kr-del="${esc(r.id)}" title="删除该自定义规则">删除</button>`}
        </span>
      </label>`;
  }).join('');

  const cnt = $('#krCount');
  if (cnt) {
    cnt.textContent = active.length
      ? tf('已启用 {n} 条 · 生成 {n} 个候选方案', { n: active.length })
      : t('未启用');
  }
}

function renderSetBlock(name, b, slotFilter) {
  const bonusRaw = allSetBonus()[name] || '';
  // 内置 2 件套说明跟着数据语言走；你自己改过的那条原样显示
  const bonus = (SET_BONUS[name] && SET_BONUS[name] === bonusRaw) ? setBonusText(name) : bonusRaw;
  const bonus4 = allSetBonus4()[name] || '';
  const users = Array.from(b.users.entries());
  const unused = users.length === 0;

  // 游戏内锁定方案：先把该套装下的角色按追加属性需求聚成若干候选，
  // 散件 / 过渡规则也作为候选加入，再由用户手动合并 / 勾选采纳
  const charsForPlan = state.characters.filter(c => c.enabled && b.users.has(c.name));
  const cands = charsForPlan.length
    ? setCandidates(charsForPlan, name) : [];
  const gpHtml = cands.length ? renderGamePlans(name, cands, slotFilter, b) : '';

  return `
  <div class="set-block ${unused ? 'unused' : ''}">
    <div class="set-head">
      <h3>${esc(setName(name))}</h3>
      <span class="set-bonus">${esc(bonus)}</span>
      ${bonus4 ? `<span class="set-bonus4" title="${esc(bonus4)}">4件套：${esc(briefSetBonus4(bonus4))}</span>` : ''}
      ${unused
        ? '<span class="set-none"><span class="tier-tag fodder">无角色需要 · 可整套清理</span></span>'
        : ''}
    </div>
    ${gpHtml}
  </div>`;
}

/* 渲染「游戏内锁定方案」候选区
 *   设计要点：
 *   ① 没有槽位上限，列出全部候选（角色聚类 + 散件 / 过渡规则），由用户勾选「采纳」
 *   ② 每个方案的【五个部位共用同一份追加属性条件】，所以副属性只在卡片标题下写一次
 *   ③ 每个方案给出「并入…」下拉，可与任意其它候选合并；合并后的方案可「拆回」
 *   ④ 采纳数 > 游戏上限（3）时提示用户自行收敛
 */
function renderGamePlans(setName, cands, slotFilter = 'all', b = null) {
  const cfg = (state.planCfg && state.planCfg[setName]) || { merge: [], hide: [], minHit: {} };
  const hidden = new Set(cfg.hide || []);
  const slotsTodo = SLOTS.filter(sd => slotFilter === 'all' || sd.id === slotFilter);

  const cards = cands.map((p, i) => {
    const off = hidden.has(p.key);
    // 「并入…」的候选目标：除自己以外的其它候选；组号 = 卡片左上角的序号（同一份排序）
    const opts = cands.map((q, j) => (j === i ? null :
      `<option value="${esc(q.key)}">${esc(mergeTargetLabel(q, j + 1))}</option>`))
      .filter(Boolean).join('');

    const rows = slotsTodo.map(sd => `
      <div class="gp-mini">
        <span class="gp-slot">${sd.name}</span>
        <span class="gp-cell">${mainCondText(sd.id, p.mains[sd.id], p, setName)}</span>
      </div>`).join('');

    const subTxt = planSubText(p, setName);
    /* 命中条数：系统按组内支持度给出的推荐值【即最终值】——
     * 页面上只做只读展示（不再是可改的下拉），需要更细 / 更宽的筛选请到游戏内自行调整 */
    const poolN = (p.sub && p.sub.pool) || [];
    const hitN = Math.min((p.sub && p.sub.minHit) || SUB_MIN_HIT_MIN, SUB_MIN_HIT_MAX);
    const hitView = poolN.length
      ? `<span class="gp-fixed gp-hit-ro" title="${esc(t('追加属性池里命中任意 N 条就锁定（★计入）。N 由系统按组内支持度推荐，即为该方案的最终值；如需更细 / 更宽的筛选请在游戏内自行调整'))}">${esc(hitLabel(hitN))}</span>`
      : '<span class="gp-fixed">不限</span>';

    return `
    <div class="gp-card${p.kind === 'rule' ? ' gp-card-rule' : ''}${off ? ' gp-card-off' : ''}">
      <div class="gp-ctitle">
        <span class="gp-idx">${i + 1}</span>
        <label class="gp-adopt" title="取消勾选＝不采纳，不计入游戏内设置与导出">
          <input type="checkbox" data-gp-adopt="${esc(setName)}|${esc(p.key)}"${off ? '' : ' checked'}>
          <span>采纳</span>
        </label>
        <span class="gp-acts${opts ? ' gp-acts-merge' : ''}">
          ${opts
            ? `<select class="gp-mergesel" data-gp-merge="${esc(setName)}|${esc(p.key)}" title="把本方案并入另一个方案">
                 <option value="">并入…</option>${opts}
               </select>`
            : ''}
          ${p.mergedCount
            ? `<button class="btn sm gp-split" data-gp-split="${esc(setName)}|${esc(p.key)}" title="还原为合并前的各个候选">拆回</button>`
            : ''}
        </span>
        <button class="btn sm gp-copy" data-gp-copy="${esc(setName)}|${esc(p.key)}">复制</button>
        ${planForText(p, b)}
        ${p.mergedCount ? `<span class="gp-badge">已合并 ${p.mergedCount} 组</span>` : ''}
      </div>
      ${p.kind === 'rule' ? '' : `<div class="gp-boardrow">${pieceBoardHTML(setName, b, p, [p])}</div>`}
      ${(p.kind === 'rule' && p.ruleDesc) ? `<div class="gp-rule-desc">${esc(p.ruleDesc)}</div>` : ''}
      <div class="gp-subline">
        <span class="gp-lab">追加属性（五部位相同）</span>
        <span class="gp-val">${subTxt}</span>
        <span class="gp-lab">包含（★计入）</span>
        <span class="gp-val">${hitView}</span>
      </div>
      <div class="gp-mains">${rows}</div>
    </div>`;
  }).join('');

  const picked = cands.filter(p => !hidden.has(p.key)).length;
  const over = picked > GAME_MAX_PRESET;
  const ruleCnt = cands.filter(p => p.kind === 'rule').length;
  const charCnt = cands.length - ruleCnt;

  const metaTxt = tf('共 {n} 个候选（角色组 {c} · 散件规则 {r}）', {
    n: cands.length, c: charCnt, r: ruleCnt,
  });
  const pickTxt = t('已采纳 {p} / 游戏上限 {m}')
    .split('{p}').join('<b>' + picked + '</b>')
    .split('{m}').join(String(GAME_MAX_PRESET));

  return `
  <div class="gp-wrap">
    <div class="gp-head">
      <span class="gp-title">${t('🎮 游戏内锁定方案候选')}</span>
      <span class="gp-meta${over ? ' warn' : ''}">${metaTxt}　· ${pickTxt}${over ? ' ⚠️' : ''}</span>
    </div>
    <div class="gp-cards">${cards}</div>
  </div>`;
}

/* 「并入…」下拉里的目标名：组号 + 人名（规则则用规则名）。
 *   no = 该候选在卡片列表里的序号（从 1 起），与卡片左上角 gp-idx 一致。 */
function mergeTargetLabel(q, no) {
  const head = no ? tf('第 {n} 组', { n: no }) + ' · ' : '';
  if (q.kind === 'rule') return head + '🧩 ' + keepRuleName(q.ruleName);
  const names = (q.chars || []).map(n => t(n));   // 组号 + 人名拼成一串，角色名必须在这里翻
  const txt = names.length > 3 ? `${names.slice(0, 3).join('、')} ${tf('等 {n} 人', { n: names.length })}` : names.join('、');
  return head + (q.mergedCount ? `[${tf('合并 {n}', { n: q.mergedCount })}] ` : '') + (txt || t('（空）'));
}

/* 导出：游戏内锁定方案（可照搬进游戏） */
/* GOOD 标准 statKey 映射（项目 id → GOOD key）。
 * yas-lock / Genshin Optimizer 导出的 good.json 用 GOOD 标准 key，不是本项目的内部 id，
 * 例如暴击率是 critRate_、攻击力% 是 atk_、元素精通是 eleMas。 */
const GOOD_STAT_KEY = {
  cr: 'critRate_', cd: 'critDMG_', atkP: 'atk_', hpP: 'hp_', defP: 'def_',
  em: 'eleMas', er: 'enerRech_', atk: 'atk', hp: 'hp', def: 'def',
  heal: 'healing_',
  pyro: 'pyro_dmg_', hydro: 'hydro_dmg_', cryo: 'cryo_dmg_', electro: 'electro_dmg_',
  anemo: 'anemo_dmg_', geo: 'geo_dmg_', dendro: 'dendro_dmg_', phys: 'physical_dmg_',
};
/* 官方英文名 → GOOD setKey：去空格 / 撇号 / 连字符后各单词首字母大写
 * （Gladiator's Finale → GladiatorsFinale，Emblem of Severed Fate → EmblemOfSeveredFate） */
function goodSetKeyOf(name) {
  const en = SET_EN[name];
  if (!en) return null;
  return en.replace(/[^A-Za-z0-9\s'-]/g, '').split(/[\s'-]+/).filter(Boolean)
    .map(w => w[0].toUpperCase() + w.slice(1)).join('');
}

/* 导出机器可读的「规则包」：与「复制游戏内方案」同口径（已采纳方案 + 启用的散件保留规则），
 * 另附散件索引的启用方向，供 yas-lock 离线判定器与移动端执行器消费。
 * 规则包只含条件，不含背包实例；逐件判定要配 good.json 一起跑。 */
function planRulesJson() {
  const includeAlt = $('#planAltBuild') ? $('#planAltBuild').checked : true;
  const plan = computePlan(includeAlt);
  const setPlans = {};

  Array.from(plan.entries())
    .filter(([, b]) => b.users.size > 0)
    .sort((a, b) => (b[1].users.size - a[1].users.size) || a[0].localeCompare(b[0], 'zh'))
    .forEach(([name, b]) => {
      const chars = state.characters.filter(c => c.enabled && b.users.has(c.name));
      const plans = adoptedPlans(chars, name).map(p => ({
        id: p.key,
        kind: p.kind === 'rule' ? 'rule' : 'char',
        label: p.kind === 'rule' ? (p.ruleName || '散件规则') : (p.chars || []).map(c => c.name).join('、'),
        sub: {
          required: ((p.sub && p.sub.required) || []).slice(),
          pool: ((p.sub && p.sub.pool) || []).slice(),
          opt: ((p.sub && p.sub.opt) || []).map(x => Array.isArray(x) ? x[0] : x),
          minHit: (p.sub && p.sub.minHit) || 0,
        },
        mains: Object.fromEntries(SLOTS.map(sd => [sd.id,
          (p.mains && p.mains[sd.id] != null) ? (p.mains[sd.id] || []).slice() : null])),
      }));
      if (plans.length) {
        setPlans[name] = { goodSetKey: goodSetKeyOf(name), need2: !!b.need2, plans };
      }
    });

  const banned = new Set([FIXED_MAIN.flower, FIXED_MAIN.plume]);
  const looseRules = activeKeepRules().map(r => {
    const required = (r.required || []).filter(id => !banned.has(id)).slice(0, SUB_REQ_MAX);
    const pool = (r.pool || []).filter(id => !banned.has(id));
    return {
      id: r.id, name: r.name, slot: r.slot, mains: (r.mains || []).slice(),
      required, pool, minHit: Math.min(SUB_MIN_HIT_MIN, pool.length),
    };
  });

  const looseIndex = [];
  loosePageGroups().forEach(g => g.entries.forEach(entry => {
    const { scope, directions } = looseBuildDirections(entry.slots, entry.mainId, includeAlt, {});
    const off = looseOffSet(scope);
    const keys = looseTraitKeys(directions);
    directions.forEach((d, i) => {
      if (off.has(keys[i])) return;
      const core = d.stats.filter(s => s.count / d.members.length >= 0.7).map(s => s.id);
      looseIndex.push({
        mainId: entry.mainId,
        slots: entry.slots,
        name: looseDirectionName(d),
        core: core.length ? core : d.stats.map(s => s.id),
        chars: d.members.map(m => m.name),
      });
    });
  }));

  return {
    format: 'GAL_RULES',
    version: 1,
    generatedAt: new Date().toISOString(),
    appVersion: APP_VERSION,
    options: { includeAlt },
    dict: {
      slots: Object.fromEntries(SLOTS.map(s => [s.id, s.name])),
      stats: { ...GOOD_STAT_KEY },
      sets: Object.fromEntries(SET_NAMES.filter(n => goodSetKeyOf(n)).map(n => [n, goodSetKeyOf(n)])),
    },
    setPlans,
    looseRules,
    looseIndex,
  };
}

function gamePlansToText() {
  const includeAlt = $('#planAltBuild').checked;
  const plan = computePlan(includeAlt);
  const L = ['原神 · 圣遗物套装锁定方案（游戏内照此设置）',
    '说明：每个方案的【五个部位共用同一份追加属性条件】，照下方逐套设置即可。',
    '形态：【单套】= 穿满 4 件；【任选2套】= 2+2 散搭 —— 候选里的每个套装各有一份方案，',
    '      游戏里任选其中两套、各穿 2 件即可（同一套不可重复用两次），选哪两套由你自己定。',
    ''];
  let total = 0, setCount = 0, over = 0;

  Array.from(plan.entries())
    .filter(([, b]) => b.users.size > 0)
    .sort((a, b) => (b[1].users.size - a[1].users.size) || a[0].localeCompare(b[0], 'zh'))
    .forEach(([name, b]) => {
      const chars = state.characters.filter(c => c.enabled && b.users.has(c.name));
      // 与页面完全一致：角色聚类候选 + 散件 / 过渡规则，套用手工合并，只导出「已采纳」的
      const plans = adoptedPlans(chars, name);
      if (!plans.length) return;
      setCount++;
      if (plans.length > GAME_MAX_PRESET) over++;
      L.push('━━━━━━━━━━━━━━━━━━━━━━━━');
      L.push(`【${name}】${setFormNote(name, b)}${plans.length} 个预设${plans.length > GAME_MAX_PRESET ? '（⚠️ 超过游戏上限 ' + GAME_MAX_PRESET + '）' : ''}`);
      plans.forEach((p, i) => L.push(planCopyText(name, p, i, b)));
      L.push('');
      total += plans.length;
    });

  L.push(`合计：${setCount} 个套装、${total} 个锁定方案`);
  if (over) L.push(`⚠️ 其中 ${over} 个套装超过 ${GAME_MAX_PRESET} 套，游戏内放不下，请在页面裡用「并入…」或取消勾选收敛后再复制。`);
  L.push(`提示：每种套装在游戏内至多 ${GAME_MAX_PRESET} 个自定义预设，多个预设共同生效；`);
  L.push('      「推荐至少 N 条」由工具按组内支持度自动给出，即该方案的最终命中条数（如需更细 / 更宽请在游戏内自行调整）。');
  return L.join('\n');
}

/* 导出：纯文本清单 */
function planToText() {
  const includeAlt = $('#planAltBuild').checked;
  const plan = computePlan(includeAlt);
  const lines = [];
  lines.push('原神圣遗物锁定清单');
  lines.push('生成时间：' + new Date().toLocaleString('zh-CN'));
  lines.push('启用角色：' + state.characters.filter(c => c.enabled).map(c => c.name).join('、'));
  lines.push('');

  Array.from(plan.entries())
    .filter(([, b]) => b.users.size > 0)
    .sort((a, b) => (b[1].users.size - a[1].users.size) || a[0].localeCompare(b[0], 'zh'))
    .forEach(([name, b]) => {
      lines.push('【' + name + '】' + setFormNote(name, b) + (allSetBonus()[name] ? '（' + allSetBonus()[name] + '）' : ''));
      SLOTS.forEach(sd => {
        const rows = b.slots[sd.id] || [];
        if (!rows.length) { lines.push('  ' + sd.name + '：无需求，可全喂'); return; }
        if (sd.id === 'flower' || sd.id === 'plume') {
          lines.push(`  ${sd.name}：${FIXED_MAIN_LABEL[sd.id] || '主要属性固定'}，建议保留 ${rows[0].keep} 件（${rows[0].charsArr.map(x => x.name).join('、')}）`);
          return;
        }
        const parts = rows.map(r =>
          `${statLabel(sd.id, r)}${isSwap(r) ? '(二选一)' : ''}[${tierLabel(r.tier)}·留${r.keep}件：${r.charsArr.map(x => x.name + (x.rank > 1 ? '(次选)' : '') + (x.alt ? '(备选)' : '')).join('/')}]`
        );
        lines.push(`  ${sd.name}：${parts.join('  |  ')}`);
      });
      lines.push('');
    });
  return lines.join('\n');
}

/* 导出：CSV */
function planToCsv() {
  const includeAlt = $('#planAltBuild').checked;
  const plan = computePlan(includeAlt);
  const rows = [['套装', '部位', '主要属性', '分级', '建议保留件数', '需求角色', '形态备注']];
  Array.from(plan.entries())
    .filter(([, b]) => b.users.size > 0)
    .sort((a, b) => (b[1].users.size - a[1].users.size) || a[0].localeCompare(b[0], 'zh'))
    .forEach(([name, b]) => {
      const note = setFormNote(name, b);
      SLOTS.forEach(sd => {
        (b.slots[sd.id] || []).forEach(r => {
          const statName = statLabel(sd.id, r) + (isSwap(r) ? '(二选一)' : '');
          const who = r.charsArr.map(x => x.name + (x.rank > 1 ? '(次选)' : '') + (x.alt ? '(备选)' : '')).join(' / ');
          rows.push([name, sd.name, statName, tierLabel(r.tier), r.keep, who, note]);
        });
      });
    });
  const csv = rows.map(r => r.map(v => '"' + String(v).replace(/"/g, '""') + '"').join(',')).join('\r\n');
  return '\ufeff' + csv;
}

function download(filename, content, mime) {
  const blob = new Blob([content], { type: mime || 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* ============================================================
 * 页面 ③：散件需求索引
 * ------------------------------------------------------------
 * 结构（2026.12.31 改版）：不再按部位分页签，改为按主属性分组 ——
 *   ① 通用主属性：时之沙 / 空之杯 / 理之冠 共有（攻% 生% 防% 精通），取三部位并集；
 *   ② 各部位特有主属性：时之沙（充能）/ 空之杯（元素伤、物伤）/ 理之冠（暴击率、暴击伤害、治疗加成）；
 *   ③ 固定主属性：花 / 羽（主属性游戏内恒定，不参与筛选，纯按追加属性聚合，整组默认折叠）。
 * 追加属性口径与改版前一致：取配装 subs、剔除当前主属性本身；通用格只是在多个部位命中时
 * 同一「角色 × 配装」只收一次、主属性名次取跨部位最小。
 * ============================================================ */
let looseMemberSeq = 0;
let looseMemberData = new Map();
let looseStatSeq = 0;
let looseStatData = new Map();

function looseScopeKey(slot, mainId, includeAlt) {
  return JSON.stringify([slot, mainId, !!includeAlt]);
}

const LOOSE_COMMON_SLOTS = ['sands', 'goblet', 'circlet'];   // 通用主属性的来源部位（并集）
const LOOSE_FIXED_KEY = 'fixed';                             // 花 / 羽：主属性固定，纯按追加属性聚合

/* 通用主属性 = 时之沙 / 空之杯 / 理之冠 三者共有的主属性（保持时之沙列表的声明顺序） */
function looseCommonMainIds() {
  const lists = LOOSE_COMMON_SLOTS.map(s => (MAIN_STATS[s] || []).map(m => m.id));
  return lists[0].filter(id => lists.every(l => l.includes(id)));
}

/* 页面分组配置：通用主属性 → 各部位特有主属性 → 固定主属性（花 / 羽）。
 * 只做配置，不算数据；renderLooseIndex 对每个 entry 调 looseBuildDirections。 */
function loosePageGroups() {
  const common = looseCommonMainIds();
  const groups = [{
    key: 'common',
    title: t('通用主属性'),
    hint: t('时之沙 / 空之杯 / 理之冠 通用'),
    entries: common.map(id => ({
      mainId: id,
      slots: LOOSE_COMMON_SLOTS,
      label: mainStatName('sands', id),
    })),
  }];
  LOOSE_COMMON_SLOTS.forEach(slot => {
    const ids = (MAIN_STATS[slot] || []).map(m => m.id).filter(id => !common.includes(id));
    if (!ids.length) return;
    groups.push({
      key: slot,
      title: tf('{slot} · 特有主属性', { slot: slotName(slot) }),
      entries: ids.map(id => ({
        mainId: id,
        slots: [slot],
        label: mainStatName(slot, id),
      })),
    });
  });
  groups.push({
    key: LOOSE_FIXED_KEY,
    title: t('固定主属性'),
    fixed: true,
    entries: [{
      mainId: LOOSE_FIXED_KEY,
      slots: [LOOSE_FIXED_KEY],
      label: t('花 / 羽'),
      hint: t('主属性固定'),
    }],
  });
  return groups;
}

function looseGroupKey(roles) {
  return clusterKey({ roles });
}

function looseMergedKey(keys) {
  return JSON.stringify(keys.slice().sort());
}

function applyLooseMerges(groups, merges) {
  const base = groups.map(roles => ({ roles, key: looseGroupKey(roles), baseKeys: null }));
  const byKey = new Map(base.map(group => [group.key, group]));
  const consumed = new Set();
  const merged = [];
  (merges || []).forEach(keys => {
    const members = keys.map(key => byKey.get(key));
    if (members.length < 2 || members.some((member, i) => !member || consumed.has(keys[i]))) return;
    keys.forEach(key => consumed.add(key));
    merged.push({ roles: members.flatMap(member => member.roles), key: looseMergedKey(keys), baseKeys: keys.slice() });
  });
  return merged.concat(base.filter(group => !consumed.has(group.key)));
}

/* 某格的方向需求计算。
 *   slots：部位数组（通用主属性传三部位 → 并集；特有主属性传单部位），或 LOOSE_FIXED_KEY（花 / 羽，恒命中全部配装）；
 *   mainId：该格的主属性（固定格无意义，调用方传 LOOSE_FIXED_KEY）；
 *   同一「角色 × 配装」在多个部位命中只收一次，主属性名次取跨部位最小（`slots` 记录命中的部位，供浮窗展示）。 */
function looseBuildDirections(slots, mainId, includeAlt, opts) {
  // 散件索引聚类以「前 3 条普通追加属性」为基准（锁定方案页仍保持 2 条）；opts.base 仅用于实验对比
  const base = opts && opts.base != null ? opts.base : 3;
  const slotList = Array.isArray(slots) ? slots : [slots];
  const fixed = slotList.length === 1 && slotList[0] === LOOSE_FIXED_KEY;
  const matched = [];
  state.characters.filter(c => c.enabled).forEach((c, charIndex) => {
    (c.builds || []).forEach((b, buildIndex) => {
      if (!includeAlt && b.priority === 'alt') return;
      let hits;
      if (fixed) {
        hits = [{ slot: 'flower', rank: 1 }, { slot: 'plume', rank: 1 }];
      } else {
        hits = slotList.map(s => {
          const list = (b.main && b.main[s]) || [];
          const i = list.findIndex(m => m.stat === mainId);
          return i < 0 ? null : { slot: s, rank: i + 1 };
        }).filter(Boolean);
        if (!hits.length) return;
      }
      const mainRank = Math.min(...hits.map(h => h.rank));

      const subList = [];
      let crossedLowerRank = false;
      (b.subs || []).forEach(item => {
        // 花 / 羽固定主属性：不剔除任何追加属性（主属性是固定值，与追加属性词条不冲突，纯按追加属性聚合）
        if (!fixed && item.id === mainId) {
          if (subList.length && item.op !== '=') crossedLowerRank = true;
          return;
        }
        subList.push(crossedLowerRank && item.op === '=' ? { ...item, op: '>' } : item);
        crossedLowerRank = false;
      });
      matched.push({
        name: c.name,
        subs: subWeights(subList),
        subList,
        req: reqSubs(subList),
        subRuleSource: (b.subRules && b.subRules.source) || 'unset',
        mainRank,
        slots: hits.map(h => h.slot),
        priority: b.priority,
        build: b,
        buildIndex,
        order: charIndex * 1000 + buildIndex,
      });
    });
  });

  const withSubs = matched.filter(r => r.subList.length);
  const withoutSubs = matched.filter(r => !r.subList.length);
  const groups = withSubs.length ? naturalClusters(withSubs, base) : [];
  if (withoutSubs.length) groups.push(withoutSubs);
  // scope：通用格 = [common, 主属性, alt]；固定格 = [fixed, fixed, alt]；特有格保持旧键 [部位, 主属性, alt]（旧存档状态沿用）
  const scopeSlot = fixed ? LOOSE_FIXED_KEY : (slotList.length > 1 ? 'common' : slotList[0]);
  const scope = looseScopeKey(scopeSlot, mainId, includeAlt);
  const mergedGroups = applyLooseMerges(groups, (state.looseMerge || {})[scope]);

  return {
    scope,
    characterCount: new Set(matched.map(r => r.name)).size,
    directions: mergedGroups.map(group => {
      const { roles } = group;
      const people = new Map();
      roles.forEach(role => {
        let person = people.get(role.name);
        if (!person) {
          person = {
            name: role.name,
            order: role.order,
            mainRank: role.mainRank,
            priorities: new Set(),
            buildCount: 0,
            builds: [],
            subs: new Map(),
          };
          people.set(role.name, person);
        }
        person.mainRank = Math.min(person.mainRank, role.mainRank);
        person.priorities.add(role.priority);
        person.buildCount++;
        person.builds.push(role);
        role.subList.forEach(item => {
          let stat = person.subs.get(item.id);
          if (!stat) {
            stat = { weight: 0, required: false, conditional: false };
            person.subs.set(item.id, stat);
          }
          stat.weight = Math.max(stat.weight, role.subs[item.id] || 0);
          stat.required = stat.required || !!item.req;
          stat.conditional = stat.conditional || !!item.opt;
        });
      });

      const members = [...people.values()].sort((a, b) => a.order - b.order);
      const stats = SUB_STATS.map((stat, index) => {
        const users = members.filter(person => person.subs.has(stat.id));
        if (!users.length) return null;
        return {
          id: stat.id,
          count: users.length,
          weight: users.reduce((sum, person) => sum + person.subs.get(stat.id).weight, 0) / users.length,
          required: users.filter(person => person.subs.get(stat.id).required).length,
          conditional: users.filter(person => person.subs.get(stat.id).conditional).length,
          index,
        };
      }).filter(Boolean).sort((a, b) =>
        (b.count - a.count) || (b.weight - a.weight) || (a.index - b.index));

      return {
        roles,
        members,
        stats,
        score: stats.length ? stats[0].weight : 0,
        key: group.key,
        baseKeys: group.baseKeys,
      };
    }).sort((a, b) =>
      (b.members.length - a.members.length) || (b.score - a.score) || a.key.localeCompare(b.key)),
  };
}

/* 方向组展示名：列出**全部**核心词条（≥70% 组内人数），不再截前 2 个。
 *   2026.12.31 拍板：组名更贴近「这组共有哪些词条」——如 花/羽 的 99 人组「暴击率 + 暴击伤害 + 攻击力%」；
 *   同时把「核心词条相同但成员不同」的两组（花/羽 em+er 14 人 vs 4 人）在名字上分开（4 人组多了 暴击率 / 生命值%）。
 *   注意：身份串 looseTraitKey 仍只用前 2 个核心词条（短、抗漂移），只有展示名变全。 */
function looseDirectionName(direction) {
  const core = direction.stats.filter(stat => stat.count / direction.members.length >= 0.7);
  const names = (core.length ? core : direction.stats).map(stat => subStatName(stat.id));
  return names.join(' + ');
}

function looseMemberId(person) {
  if (person.looseId) return person.looseId;
  const id = String(++looseMemberSeq);
  looseMemberData.set(id, person);
  person.looseId = id;
  return person.looseId;
}

/* 散件索引浮窗：在「部位 × 主属性」这一格里，只看这套散件的**追加属性需求**——
 * 不看原套装、不看名次先后（`=` / `>` 与排列顺序），也不看其它部位的主属性：
 * 各套在当前主属性下的追加属性需求（含 ★ / ◇）集合一样，就并成一张卡，
 * 卡片直接按序号标「配装 1 / 2 …」；该主属性在这些配装里只是次选时，卡头才标「备选」。 */
function looseBuildSubsOf(role) {
  return (role && (role.subList || (role.build && role.build.subs))) || [];
}

function looseBuildProfile(role) {
  const subStats = looseBuildSubsOf(role)
    .map(item => [item.id, !!item.req, !!item.opt])
    .sort((x, y) => x[0].localeCompare(y[0]));
  return JSON.stringify(subStats);
}

function looseBuildGroups(roles) {
  const map = new Map();
  (roles || []).forEach(role => {
    const key = looseBuildProfile(role);
    let group = map.get(key);
    if (!group) { group = { key, roles: [] }; map.set(key, group); }
    group.roles.push(role);
  });
  return [...map.values()]
    .map(group => {
      const order = Math.min(...group.roles.map(role => role.buildIndex || 0));
      return { ...group, order };
    })
    .sort((a, b) => (a.order - b.order) || a.key.localeCompare(b.key));
}

/* 合并卡展示：只列当前主属性下的追加属性需求（按首套的原顺序起底，其余套里多出的词条补在后面；
 * ★ / ◇ 取并集）；该主属性在合并的每一套里都是次选时才标「备选」。 */
function looseBuildHtml(group, index = 0) {
  const roles = group.roles.slice()
    .sort((a, b) => (a.buildIndex || 0) - (b.buildIndex || 0));
  const subOrder = [];
  const marks = new Map();
  roles.forEach(role => {
    looseBuildSubsOf(role).forEach(item => {
      if (!marks.has(item.id)) {
        subOrder.push(item.id);
        marks.set(item.id, { req: false, opt: false });
      }
      const mark = marks.get(item.id);
      mark.req = mark.req || !!item.req;
      mark.opt = mark.opt || !!item.opt;
    });
  });
  const subs = subOrder.map(id => {
    const mark = marks.get(id);
    return (mark.req ? '★' : (mark.opt ? '◇' : '')) + subStatName(id);
  }).join(' / ');
  const alt = roles.length > 0 && roles.every(role => role.mainRank > 1);
  // 命中的部位（通用主属性取并集后，同一张配装卡可能跨沙 / 杯 / 冠；固定格恒为 花 / 羽）。
  // 卡面不标角标，只在角色详情浮窗里按配装卡列出部位；按部位固定顺序排列，避免受角色顺序影响。
  const slotIds = [];
  roles.forEach(role => (role.slots || []).forEach(s => { if (!slotIds.includes(s)) slotIds.push(s); }));
  slotIds.sort((a, b) => SLOTS.findIndex(x => x.id === a) - SLOTS.findIndex(x => x.id === b));
  const slotTxt = slotIds.map(slotName).join(' / ');
  return `
    <article class="loose-build-card">
      <div><b>${esc(t('配装') + ' ' + (index + 1))}</b>${slotTxt
        ? `<span class="loose-build-slot">${esc(slotTxt)}</span>` : ''}${alt
        ? `<span class="loose-build-alt">${esc(t('备选'))}</span>` : ''}</div>
      ${subs ? `<p>${esc(t('追加属性：'))}${esc(subs)}</p>` : ''}
    </article>`;
}

function renderLooseDirection(direction, index, directions, offSet) {
  // `_trait`：renderLooseIndex 预先按「同格撞串加 #n 后缀」算好的持久化键（见 looseTraitKeys）；没有就退回裸特征串
  const trait = direction._trait || looseTraitKey(direction);
  const off = !!(offSet && offSet.has(trait));
  const { members, stats, roles } = direction;
  const coreIds = new Set(stats
    .filter(stat => stat.count / members.length >= 0.7)
    .map(stat => stat.id));
  const preferenceGroups = minorPreferenceGroups(roles);
  const assigned = new Set();
  const memberGroups = (preferenceGroups || [{ roles }]).map(group => {
    const names = new Set(group.roles.map(role => role.name));
    const groupMembers = members.filter(person => names.has(person.name) && !assigned.has(person.name));
    groupMembers.forEach(person => assigned.add(person.name));
    return { members: groupMembers };
  }).filter(group => group.members.length);
  const unassigned = members.filter(person => !assigned.has(person.name));
  if (unassigned.length) memberGroups.push({ color: null, members: unassigned });
  memberGroups.sort((a, b) => b.members.length - a.members.length);
  memberGroups.forEach((group, index) => {
    if (preferenceGroups && group.color !== null) group.color = GROUP_COLORS[index % GROUP_COLORS.length];
  });

  const colorOf = new Map();
  memberGroups.forEach(group => group.members.forEach(person => {
    if (group.color) colorOf.set(person.name, group.color);
  }));

  const memberDetails = person => {
    // 展开后的名单只标「主属性次选 / 仅备选」这类例外信息；不再显示匹配了几组配装。
    const notes = [];
    if (person.mainRank > 1) notes.push(t('主属性次选'));
    if (!person.priorities.has('main')) notes.push(t('仅备选'));
    return notes.map(note => `<small>${esc(note)}</small>`).join('');
  };
  const memberChip = person => {
    const id = looseMemberId(person);
    const color = colorOf.get(person.name);
    return `<button type="button" class="loose-char"${color ? ` style="--tc:${color}"` : ''} data-loose-member="${id}" aria-haspopup="dialog" aria-controls="charTipBox">${esc(charName(person.name))}</button>`;
  };
  const groupNames = memberGroups.map(group => {
    const color = group.color;
    const fullNames = group.members.map(person => charName(person.name)).join('、');
    const names = group.members.map(person => {
      const id = looseMemberId(person);
      return `<button type="button" class="loose-group-name pb-item"${color ? ` style="--tc:${color}"` : ''}` +
        ` data-loose-member="${id}" aria-haspopup="dialog" aria-controls="charTipBox"` +
        ` aria-label="${esc(charName(person.name))} · ${esc(t('配装推荐'))}">${esc(charName(person.name))}</button>`;
    }).join('');
    const name = `<span class="loose-group-summary pb-grp"${color ? ` style="--tc:${color}"` : ''}` +
      ` title="${esc(fullNames)}">${names}</span>`;
    const people = group.members.map(person =>
      `<span class="loose-person">${memberChip(person)}${memberDetails(person)}</span>`
    ).join('');
    return {
      summary: name,
      detail: `<section class="loose-group-detail"${color ? ` style="--tc:${color}"` : ''}>` +
        `<strong>${tf('{n} 名角色', { n: group.members.length })}</strong>` +
        `<div class="loose-group-people">${people}</div></section>`,
    };
  });

  const statId = stat => {
    const id = String(++looseStatSeq);
    looseStatData.set(id, { direction, stat, memberGroups });
    return id;
  };
  const statTag = stat => {
    const owners = memberGroups.filter(group =>
      group.members.some(person => person.subs.has(stat.id)));
    const hasPartial = owners.length > 0 && owners.length < memberGroups.length;
    const dots = hasPartial
      ? owners.map(group => group.color
        ? `<i class="loose-submark" style="--tc:${group.color}"></i>`
        : '').join('')
      : '';
    const color = hasPartial && owners.length === 1 ? owners[0].color : null;
    const id = statId(stat);
    return `<button type="button" class="loose-subtag${coreIds.has(stat.id) ? ' core' : ''}${color ? ' grouped' : ''}"` +
      `${color ? ` style="--tc:${color}"` : ''} data-loose-stat="${id}" aria-haspopup="true" aria-controls="statTipBox">` +
      `${dots}<span>${esc(subStatName(stat.id))}</span>` +
      `<small>${tf('{n} 人', { n: stat.count })}</small>` +
      `${stat.required ? `<i class="req" title="${esc(t('标为必需的人数'))}">★${stat.required}</i>` : ''}` +
      `${stat.conditional ? `<i class="cond" title="${esc(t('标为条件词条的人数'))}">◇${stat.conditional}</i>` : ''}</button>`;
  };
  const subTags = stats.length
    ? stats.map(statTag).join('')
    : `<span class="muted small">${t('未设置追加属性偏好')}</span>`;
  const summaries = groupNames.map(group => group.summary).join('');
  const details = groupNames.map(group => group.detail).join('');
  const options = directions.map((target, i) => i === index ? '' :
    `<option value="${i}">${esc(tf('第 {n} 组', { n: i + 1 }) + ' · ' +
      (looseDirectionName(target) || t('未设置追加属性偏好')))}</option>`).join('');

  return `
    <section class="loose-direction${off ? ' loose-off' : ''}">
      <div class="loose-direction-head">
        <label class="gp-adopt" title="${esc(t('取消勾选＝不启用这一方向：只留标题行，不删任何数据，随时勾回'))}">
          <input type="checkbox" data-loose-off="${esc(trait)}"${off ? '' : ' checked'}>
          <span>${t('启用')}</span>
        </label>
        <strong>${esc(tf('第 {n} 组', { n: index + 1 }))} · ${esc(looseDirectionName(direction) || t('未设置追加属性偏好'))}</strong>
        <span class="muted small">${tf('{n} 名角色', { n: members.length })}</span>
      </div>
      <div class="loose-direction-actions">
        ${options ? `<select class="gp-mergesel" data-loose-merge="${index}" aria-label="${esc(t('并入…'))}"><option value="">${esc(t('并入…'))}</option>${options}</select>` : ''}
        ${direction.baseKeys ? `<button type="button" class="btn sm gp-split" data-loose-split="${index}">${esc(t('拆回'))}</button>` : ''}
      </div>
      <div class="loose-section">
        <div class="loose-subtags">${subTags}</div>
      </div>
      <div class="loose-section loose-members">
        <div class="loose-preview">
          <button type="button" class="loose-more" aria-expanded="false"></button>
          <div class="loose-group-summaries">${summaries}</div>
          <div class="loose-group-details">${details}</div>
        </div>
      </div>
    </section>`;
}

function fitLoosePreviews(box) {
  box.querySelectorAll('.loose-preview').forEach(preview => {
    const more = preview.querySelector('.loose-more');
    const expanded = preview.classList.contains('expanded');
    more.textContent = expanded ? t('收起') : t('展开');
    more.setAttribute('aria-expanded', String(expanded));
    if (expanded) { more.hidden = false; return; }
    // 先让「展开」参与排版再量：否则按钮隐藏后可用宽度变大，量出来的结果不准
    more.hidden = false;
    let clipped = false;
    preview.querySelectorAll('.loose-group-summary').forEach(group => {
      const names = [...group.querySelectorAll('.loose-group-name')];
      names.forEach(name => { name.hidden = false; });
      let remainder = group.querySelector('.pb-plus');
      if (remainder) remainder.remove();
      if (!names.length) return;

      const fits = () => group.scrollWidth <= group.clientWidth;
      if (fits()) return;
      clipped = true;
      if (names.length === 1) return;

      remainder = document.createElement('span');
      remainder.className = 'pb-plus';
      group.appendChild(remainder);
      let hidden = 0;
      for (let i = names.length - 1; i > 0; i--) {
        names[i].hidden = true;
        hidden++;
        remainder.textContent = `+${hidden}`;
        remainder.title = tf('本组还有 {n} 人', { n: hidden });
        if (fits()) break;
      }
    });
    // 角色都在显示范围内（没有任何人被 +N 收起）时，不需要「展开」按钮
    more.hidden = !clipped;
  });
}

function openLooseStatTip(chip, toggle = false) {
  const box = $('#statTipBox');
  const id = chip && chip.dataset ? chip.dataset.looseStat : '';
  const data = looseStatData.get(id);
  if (!box || !data) return;
  const key = 'loose|' + id;
  if (box.dataset.for === key && !box.classList.contains('hidden')) {
    if (toggle) closeStatTip();
    return;
  }
  const { direction, stat, memberGroups } = data;
  const tiers = [
    { key: 'req', tag: t('★必需'), cls: 'stt-tag-req' },
    { key: 'need', tag: t('需要') },
    { key: 'opt', tag: t('◇条件'), cls: 'stt-tag-opt' },
  ];
  const rows = memberGroups.map(group => {
    const parts = tiers.map(tier => {
      const names = group.members.filter(person => {
        const item = person.subs.get(stat.id);
        if (!item) return false;
        const status = item.required ? 'req' : (item.conditional ? 'opt' : 'need');
        return status === tier.key;
      }).map(person => person.name);
      return names.length ? { tag: tier.tag, cls: tier.cls || '', names } : null;
    }).filter(Boolean);
    return parts.length ? { color: group.color, parts } : null;
  }).filter(Boolean);
  box.dataset.for = key;
  box.innerHTML = statTipHTML({
    kind: 'sub',
    stat: subStatName(stat.id),
    slot: '',
    level: statHotLevel(stat.count, direction.members.length),
    need: stat.count,
    total: direction.members.length,
    first: 0,
    rows,
    opt: false,
    optNote: '',
    rule: false,
  });
  box.classList.remove('hidden');

  const rect = chip.getBoundingClientRect();
  const width = box.offsetWidth, height = box.offsetHeight;
  const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
  const viewportHeight = document.documentElement.clientHeight || window.innerHeight;
  let left = rect.left + rect.width / 2 - width / 2;
  left = Math.max(8, Math.min(left, viewportWidth - width - 8));
  let top = rect.bottom + 6;
  if (top + height > viewportHeight - 8) {
    const above = rect.top - height - 6;
    top = above >= 8 ? above : Math.max(8, viewportHeight - height - 8);
  }
  box.style.left = left + 'px';
  box.style.top = top + 'px';
}

function openLooseBuildTip(button) {
  const box = $('#charTipBox');
  const id = button && button.dataset.looseMember;
  const person = looseMemberData.get(id);
  if (!box || !person) return;
  if (box.dataset.for === 'loose|' + id && !box.classList.contains('hidden')) {
    closeCharTip();
    return;
  }
  closeCharAttr();
  box.dataset.for = 'loose|' + id;
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-label', `${charName(person.name)} · ${t('配装推荐')}`);
  box.innerHTML = `
    <div class="ct-head">
      <span class="ct-title">${esc(charName(person.name))} · ${esc(t('配装推荐'))}</span>
      <button type="button" class="ct-x" data-char-tip-close="1" aria-label="${esc(t('关闭'))}">×</button>
    </div>
    <div class="loose-build-list">${looseBuildGroups(person.builds).map((group, i) => looseBuildHtml(group, i)).join('')}</div>`;
  box.classList.remove('hidden');

  const rect = button.getBoundingClientRect();
  const width = box.offsetWidth;
  const height = box.offsetHeight;
  const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
  const viewportHeight = document.documentElement.clientHeight || window.innerHeight;
  let left = rect.left + rect.width / 2 - width / 2;
  left = Math.max(8, Math.min(left, viewportWidth - width - 8));
  let top = rect.bottom + 6;
  if (top + height > viewportHeight - 8) {
    const above = rect.top - height - 6;
    top = above >= 8 ? above : Math.max(8, viewportHeight - height - 8);
  }
  box.style.left = left + 'px';
  box.style.top = top + 'px';
}

function renderLooseIndex(openMainId) {
  const box = $('#looseIndex');
  if (!box) return;
  const includeAlt = $('#looseIncludeAlt').checked;

  if (!state.characters.some(c => c.enabled)) {
    box.innerHTML = `<p class="muted small">${t('启用角色后，这里会列出散件需求。')}</p>`;
    return;
  }

  // 按分组配置算每一格：通用主属性（三部位并集）→ 各部位特有主属性 → 固定主属性（花 / 羽）
  const entries = [];
  const groups = loosePageGroups().map(group => {
    const list = group.entries.map(spec => {
      const entry = { ...spec, ...looseBuildDirections(spec.slots, spec.mainId, includeAlt) };
      entry.uid = group.key + '/' + spec.mainId;        // data-loose-entry 用，跨组不重名
      entry.openKey = spec.mainId;                      // 重渲染后保持展开的那一格（openMainId 与之比较）
      entries.push(entry);
      return entry;
    }).filter(entry => entry.characterCount);
    return { ...group, entries: list };
  }).filter(group => group.entries.length);

  if (!groups.length) {
    box.innerHTML = `<p class="muted small">${t('当前没有启用配装需要这个部位的主属性。')}</p>`;
    return;
  }

  looseMemberSeq = 0;
  looseMemberData = new Map();
  looseStatSeq = 0;
  looseStatData = new Map();
  // 每格各取一次未启用集合 + 方向组持久化键（同格撞串时带 #n 后缀），渲染与事件绑定共用
  entries.forEach(entry => {
    entry.offSet = looseOffSet(entry.scope);
    const traits = looseTraitKeys(entry.directions);
    entry.directions.forEach((direction, i) => { direction._trait = traits[i]; });
  });

  const entryHtml = entry => {
    const offCount = entry.directions.filter(d => entry.offSet.has(d._trait)).length;
    return `
    <details class="loose-main" data-loose-entry="${esc(entry.uid)}"${entry.openKey === openMainId ? ' open' : ''}>
      <summary>
        <strong>${esc(entry.label)}</strong>
        <span class="muted small">${tf('{n} 名角色 · {k} 类需求', {
          n: entry.characterCount,
          k: entry.directions.length,
        })}${offCount ? ' · ' + tf('已启用 {k} 类', { k: entry.directions.length - offCount }) : ''}</span>
      </summary>
      <div class="loose-directions">
        ${entry.directions.map((direction, index) => renderLooseDirection(direction, index, entry.directions, entry.offSet)).join('')}
      </div>
    </details>`;
  };

  // 固定主属性（花 / 羽）整组即一格：<details> 默认收起，headings 之外收成一行摘要
  box.innerHTML = groups.map(group => `
    <section class="loose-group" data-loose-group="${esc(group.key)}">
      <h4 class="loose-group-title">${esc(group.title)}${group.hint
        ? `<span class="loose-group-hint">${esc(group.hint)}</span>` : ''}</h4>
      ${group.entries.map(entryHtml).join('')}
    </section>`).join('');
  box.querySelectorAll('.loose-main').forEach(main => {
    const entry = entries.find(item => item.uid === main.dataset.looseEntry);
    if (!entry) return;
    const scope = entry.scope;
    main.querySelectorAll('[data-loose-merge]').forEach(select => {
      select.onchange = () => {
        if (select.value === '') return;
        const source = entry.directions[Number(select.dataset.looseMerge)];
        const target = entry.directions[Number(select.value)];
        if (!source || !target || source === target) return;
        const keys = [...(source.baseKeys || [source.key]), ...(target.baseKeys || [target.key])];
        const replaced = new Set([source.key, target.key]);
        const merges = ((state.looseMerge || {})[scope] || []).filter(group =>
          !replaced.has(looseMergedKey(group)));
        state.looseMerge = { ...(state.looseMerge || {}), [scope]: [...merges, keys] };
        save(); closeStatTip(); closeCharTip(); closeCharAttr();
        renderLooseIndex(entry.openKey);
      };
    });
    main.querySelectorAll('[data-loose-split]').forEach(button => {
      button.onclick = () => {
        const direction = entry.directions[Number(button.dataset.looseSplit)];
        if (!direction || !direction.baseKeys) return;
        state.looseMerge[scope] = state.looseMerge[scope].filter(group =>
          looseMergedKey(group) !== direction.key);
        save(); closeStatTip(); closeCharTip(); closeCharAttr();
        renderLooseIndex(entry.openKey);
      };
    });
    main.querySelectorAll('[data-loose-off]').forEach(input => {
      input.onchange = () => {
        looseToggleOff(scope, input.dataset.looseOff, !input.checked);
        save();
        renderLooseIndex(entry.openKey);
      };
    });
    main.addEventListener('toggle', () => {
      if (main.open) setTimeout(() => fitLoosePreviews(main), 0);
    });
    main.querySelector('summary').onclick = () => {
      setTimeout(() => { if (main.open) fitLoosePreviews(main); }, 0);
    };
    if (main.open) setTimeout(() => fitLoosePreviews(main), 0);
  });
  box.querySelectorAll('.loose-more').forEach(button => {
    button.onclick = () => {
      const preview = button.closest('.loose-preview');
      if (!preview) return;
      preview.classList.toggle('expanded');
      fitLoosePreviews(box);
    };
  });
}

function renderSubs() {
  const altInput = $('#looseIncludeAlt');
  if (!altInput) return;
  altInput.checked = $('#planAltBuild').checked;
  altInput.onchange = () => {
    $('#planAltBuild').checked = altInput.checked;
    renderPlan();
    renderSubs();
  };
  if ($('#tab-subs').classList.contains('active')) renderLooseIndex();
}

/* ============================================================
 * 套装管理（数据管理页浮窗，点「打开套装管理」弹出）
 * ============================================================ */
/* 定位编辑块：2 件套 / 4 件套各占一块（块内固定两行：大类 1 行、关键词 1 行）。
 * 旧写法把 4 行直接丢进一个 auto-fit 网格，换行位置随宽度漂移 —— 4 件套关键词会被挤到
 * 2 件套大类旁边、甚至跑到大类上方；同一「件套」的大类与关键词还被拆到两列。
 * 现在每块自己带标题 + 状态徽标 + 一键重置，同一件套的大类 / 关键词永远同块相邻。 */
function posBlockHtml(s, i, part) {
  const four = part === 4;
  const f = factoryPosOf(s);                 // 自定义套装 = null：没有内置基线，不给重置入口
  const dirty = posPartDirty(s, part);
  const cats = four ? s.pos4 : s.pos2;
  const kws = four ? s.pos4kw : s.pos2kw;
  const badge = f
    ? `<span class="sm-badge ${dirty ? 'cu' : 'bi'}" title="${esc(t(dirty ? '已改：与系统内置不一致' : '与系统内置一致'))}">${t(dirty ? '已修改' : '内置')}</span>`
    : '';
  const reset = f
    ? `<button class="btn sm sm-rreset" data-smposreset="${i}" data-smpospart="${part}" title="${esc(t('把这一件套的定位（大类 + 关键词）还原为系统内置'))}"${dirty ? '' : ' disabled'}>↺</button>`
    : '';
  return `
        <div class="sm-rblock${dirty ? ' dirty' : ''}">
          <div class="sm-rhead">
            <span class="sm-rtitle">${t(four ? '4 件套定位' : '2 件套定位')}</span>
            ${badge}${reset}
          </div>
          <div class="sm-rrow">
            <span class="sm-rlabel">${t('大类')}</span>
            <span class="role-chips" data-${four ? 'smpos4' : 'smpos2'}="${i}">${tagChipsHtml(cats, 'smrole', catPoolOf())}</span>
          </div>
          <div class="sm-rrow sm-rkw">
            <span class="sm-rlabel">${t('关键词')}</span>
            <span class="role-chips" data-${four ? 'smpos4kw' : 'smpos2kw'}="${i}">${tagChipsHtml(kws, 'smrolekw', kwPoolOf(kws))}</span>
          </div>
        </div>`;
}

function renderSets() {
  const box = $('#setManager');
  if (!box) return;
  const showHidden = $('#setShowHidden') && $('#setShowHidden').checked;
  const hiddenCount = state.sets.filter(s => s.hidden).length;

  const rows = state.sets
    .map((s, i) => ({ s, i }))
    .filter(x => showHidden || !x.s.hidden)
    .map(({ s, i }) => `
      <div class="sm-row ${s.hidden ? 'off' : ''}">
        <span class="sm-no">${i + 1}</span>
        <input type="text" class="sm-name" data-smname="${i}" data-smdisplay="${esc(s.builtin ? setName(s.name) : s.name)}" value="${esc(s.builtin ? setName(s.name) : s.name)}"${s.builtin ? ` title="${esc(t('内置套装'))}"` : ''}>
        <span class="sm-shortwrap">
          <input type="text" class="sm-short${shortOverrideOf(s.name) ? ' over' : ''}" data-smshort="${i}" data-smdisplay="${esc(shortOverrideOf(s.name) || setShortDefault(s.name))}" value="${esc(shortOverrideOf(s.name) || setShortDefault(s.name))}" placeholder="${esc(t('简称'))}" title="${esc(t('套装简称（角色卡片显示用，留空即跟随系统自带）'))}">
          <button class="btn sm" data-smshortreset="${i}" title="${esc(t('还原系统简称'))}"${shortOverrideOf(s.name) ? '' : ' disabled'}>↺</button>
        </span>
        <input type="text" class="sm-bonus" data-smbonus="${i}" data-smdisplay="${esc(s.builtin && SET_BONUS[s.name] === s.bonus ? setBonusText(s.name) : (s.bonus || ''))}" value="${esc(s.builtin && SET_BONUS[s.name] === s.bonus ? setBonusText(s.name) : (s.bonus || ''))}" placeholder="${esc(t('2 件套效果'))}">
        <span class="sm-ops">
          <span class="sm-badge ${s.builtin ? 'bi' : 'cu'}">${s.builtin ? t('内置') : t('自定义')}</span>
          <button class="btn sm" data-smup="${i}" title="${esc(t('上移'))}">↑</button>
          <button class="btn sm" data-smdown="${i}" title="${esc(t('下移'))}">↓</button>
          ${s.hidden
            ? `<button class="btn sm" data-smshow="${i}">${t('恢复')}</button>`
            : `<button class="btn sm ${s.builtin ? '' : 'danger'}" data-smhide="${i}">${s.builtin ? t('隐藏') : t('删除')}</button>`}
        </span>
        <textarea class="sm-bonus4" data-smbonus4="${i}" placeholder="${esc(t('4 件套效果'))}">${esc(s.bonus4 || '')}</textarea>
        <div class="sm-roles">
          ${posBlockHtml(s, i, 2)}
          ${posBlockHtml(s, i, 4)}
          <div class="sm-infer">
            <button class="btn sm" data-sminfer="${i}">${t('按效果文本自动推导')}</button>
            ${factoryPosOf(s) ? `<button class="btn sm" data-smposreset="${i}" data-smpospart="0" title="${esc(t('把 2 / 4 件套的定位一起还原为系统内置'))}">↺ ${t('全部重置为内置')}</button>` : ''}
            <span class="muted small">${t('点选即保存；大类表配装方向，关键词可跨大类组合（如「辅助+攻击」=给队友加攻击）；角色配装的定位只读引用这里的结果。')}</span>
          </div>
        </div>
      </div>`).join('');

  box.innerHTML = `
    <div class="sm-row sm-head">
      <span class="sm-no">#</span><span>${t('套装名称')}</span><span>${t('简称')}</span><span>${t('2 / 4 件套效果与定位')}</span><span class="sm-ops">${t('操作')}</span>
    </div>
    ${rows || `<p class="muted small">${t('没有可显示的套装。')}</p>`}
    <p class="muted small" style="margin-top:10px">
      ${tf('共 {n} 个套装', { n: state.sets.length })}${hiddenCount ? `（${tf('已隐藏 {n} 个', { n: hiddenCount })}）` : ''}；${t('改名会自动同步到所有角色的配装。')} ${t('简称只影响角色卡片上显示的名字，其他页面与导出仍是全称。')}
    </p>`;

  // 改名（同步到角色配装）
  box.querySelectorAll('[data-smname]').forEach(inp => {
    inp.onchange = () => {
      if (inp.value === inp.dataset.smdisplay) return;
      renameSet(+inp.dataset.smname, inp.value);
    };
  });
  // 改简称（只存用户数据层；留空 / 与系统自带相同 = 跟随系统）
  box.querySelectorAll('[data-smshort]').forEach(inp => {
    inp.onchange = () => {
      if (inp.value.trim() === inp.dataset.smdisplay) return;
      setSetShort(+inp.dataset.smshort, inp.value);
    };
  });
  box.querySelectorAll('[data-smshortreset]').forEach(b => b.onclick = () => {
    const i = +b.dataset.smshortreset;
    const s = state.sets[i];
    if (!s) return;
    if (!shortOverrideOf(s.name)) return;
    setSetShort(i, '');
  });
  // 改 2 件套效果
  box.querySelectorAll('[data-smbonus]').forEach(inp => {
    inp.onchange = () => {
      const s = state.sets[+inp.dataset.smbonus];
      if (!s) return;
      if (inp.value === inp.dataset.smdisplay) return;
      s.bonus = inp.value.trim();
      save(); renderPlan();
    };
  });
  // 改 4 件套效果
  box.querySelectorAll('[data-smbonus4]').forEach(inp => {
    inp.onchange = () => {
      const s = state.sets[+inp.dataset.smbonus4];
      if (!s) return;
      s.bonus4 = inp.value.trim();
      save(); renderPlan(); renderSets();
    };
  });
  // 上移 / 下移
  box.querySelectorAll('[data-smup]').forEach(b => b.onclick = () => moveSet(+b.dataset.smup, -1));
  box.querySelectorAll('[data-smdown]').forEach(b => b.onclick = () => moveSet(+b.dataset.smdown, 1));
  // 隐藏 / 删除
  box.querySelectorAll('[data-smhide]').forEach(b => b.onclick = () => hideSet(+b.dataset.smhide));
  box.querySelectorAll('[data-smshow]').forEach(b => b.onclick = () => {
    const s = state.sets[+b.dataset.smshow];
    if (!s) return;
    s.hidden = false;
    save(); afterSetsChange();
    toast('已恢复：' + s.name);
  });

  // 定位点选：大类 / 关键词两行，点一下即保存，并联动刷新角色卡 / 方案页（那里都是只读派生展示）
  const togglePos = (chip, key) => {
    const holder = chip.closest('[data-smpos2],[data-smpos2kw],[data-smpos4],[data-smpos4kw]');
    if (!holder) return;
    const raw = holder.getAttribute('data-' + key);
    const s = state.sets[+raw];
    if (!s) return;
    const role = chip.getAttribute(key.endsWith('kw') ? 'data-smrolekw' : 'data-smrole');
    if (!role) return;
    const cur = normRoleTags(s[key]);
    const at = cur.indexOf(role);
    if (at >= 0) cur.splice(at, 1); else cur.push(role);
    s[key] = sortBuildRoles(cur);
    save(); afterSetsChange();
    const isKw = key.endsWith('kw');
    toast(`「${s.name}」${key.startsWith('pos2') ? '2' : '4'} 件套${isKw ? '关键词' : '定位'}：${(s[key] || []).join('·') || '（空）'}`);
  };
  [['smpos2', 'pos2'], ['smpos2kw', 'pos2kw'], ['smpos4', 'pos4'], ['smpos4kw', 'pos4kw']].forEach(([attr, key]) => {
    box.querySelectorAll(`[data-${attr}] .role-chip`).forEach(c => c.onclick = () => togglePos(c, key));
  });
  // 一键按 2 / 4 件套效果文本推导初值（推导完仍可继续点选修改）
  box.querySelectorAll('[data-sminfer]').forEach(b => b.onclick = () => {
    const s = state.sets[+b.dataset.sminfer];
    if (!s) return;
    const inf = inferSetRoles(s);
    s.pos2 = (inf.pos2 || []).slice(); s.pos2kw = (inf.pos2kw || []).slice();
    s.pos4 = (inf.pos4 || []).slice(); s.pos4kw = (inf.pos4kw || []).slice();
    save(); afterSetsChange();
    toast(`已按效果文本推导「${s.name}」的定位与关键词（可继续点选微调）`);
  });
  // 一键重置为系统内置：data-smpospart = 2 / 4 只还原那一件套，= 0（「全部重置为内置」）两件套一起还原。
  // 还原目标恒为图鉴 SETS 的出厂 pos2 / pos2kw / pos4 / pos4kw（不是「当前档案的初次值」），
  // 所以用户自己加的关键词会被删掉、自己取消的内置项会回来 —— 与按钮文案一致。
  box.querySelectorAll('[data-smposreset]').forEach(b => b.onclick = () => {
    const s = state.sets[+b.dataset.smposreset];
    if (!s) return;
    const f = factoryPosOf(s);
    if (!f) return toast(t('自定义套装没有系统内置定位，无法重置'));
    const part = +b.dataset.smpospart;
    if (part === 2) { s.pos2 = f.pos2.slice(); s.pos2kw = f.pos2kw.slice(); }
    else if (part === 4) { s.pos4 = f.pos4.slice(); s.pos4kw = f.pos4kw.slice(); }
    else { s.pos2 = f.pos2.slice(); s.pos2kw = f.pos2kw.slice(); s.pos4 = f.pos4.slice(); s.pos4kw = f.pos4kw.slice(); }
    save(); afterSetsChange();
    toast(`「${s.name}」${t('定位已还原为系统内置')}`);
  });

  const cnt = $('#statSetCount');
  if (cnt) cnt.textContent = state.sets.filter(s => !s.hidden).length;
}

/* 套装改名：同步替换所有角色配装里的引用 */
function renameSet(idx, newName) {
  const s = state.sets[idx];
  if (!s) return;
  const nn = (newName || '').trim();
  if (!nn) { renderSets(); return toast('套装名称不能为空'); }
  if (nn === s.name) return;
  if (state.sets.some((x, i) => i !== idx && x.name === nn)) {
    renderSets();
    return toast('已存在同名套装');
  }
  const old = s.name;
  let n = 0;
  state.characters.forEach(c => c.builds.forEach(b => {
    b.sets = (b.sets || []).map(x => { if (x === old) { n++; return nn; } return x; });
  }));
  s.name = nn;
  // planCfg 以套装名为键，改名后把旧键的配置（手动合并/隐藏候选）迁到新键，
  // 否则记录变孤儿键：方案页既看不见也不生效——视图与后台脱节（同类于之前的 buildView）。
  if (state.planCfg && Object.prototype.hasOwnProperty.call(state.planCfg, old)) {
    state.planCfg[nn] = state.planCfg[old];
    delete state.planCfg[old];
  }
  // 简称覆盖以套装名为键，改名后跟着迁移，别把用户改过的简称丢成孤儿键
  ['zh', 'en'].forEach(lang => {
    const slot = state.setShort && state.setShort[lang];
    if (slot && Object.prototype.hasOwnProperty.call(slot, old)) {
      if (!Object.prototype.hasOwnProperty.call(slot, nn)) slot[nn] = slot[old];
      delete slot[old];
    }
  });
  syncSetShorts();
  save(); afterSetsChange();
  toast(`已改名为「${nn}」${n ? `，同步更新 ${n} 处配装引用` : ''}`);
}

function moveSet(i, dir) {
  const j = i + dir;
  if (i < 0 || j < 0 || i >= state.sets.length || j >= state.sets.length) return;
  [state.sets[i], state.sets[j]] = [state.sets[j], state.sets[i]];
  save(); afterSetsChange();
}

function hideSet(i) {
  const s = state.sets[i];
  if (!s) return;
  if (s.builtin) {
    s.hidden = true;
    save(); afterSetsChange();
    return toast('已隐藏：' + s.name + '（角色配装引用保留）');
  }
  const used = state.characters.filter(c => (c.builds || []).some(b => (b.sets || []).includes(s.name)));
  if (!confirm(`删除自定义套装「${s.name}」？${used.length ? `\n有 ${used.length} 个角色的配装用到了它，会一并移除。` : ''}`)) return;
  state.characters.forEach(c => c.builds.forEach(b => {
    b.sets = (b.sets || []).filter(x => x !== s.name);
  }));
  state.sets.splice(i, 1);
  if (state.planCfg) delete state.planCfg[s.name];   // 连同该套装的手动合并记录一起清理
  save(); afterSetsChange();
  toast('已删除：' + s.name);
}

/* 套装列表变动后的联动刷新 */
function afterSetsChange() {
  renderSets(); renderChars(); renderPlan(); renderSubs();
}

/* 套装管理浮窗的开关（入口在数据管理页） */
function openSetMgr() {
  renderSets();
  $('#setMgrBox').classList.remove('hidden');
  $('#setMgrMask').classList.remove('hidden');
}
function closeSetMgr() {
  $('#setMgrBox').classList.add('hidden');
  $('#setMgrMask').classList.add('hidden');
}
function openSetAdd() {
  ['newSetName', 'newSetBonus', 'newSetBonus4'].forEach(id => { $('#' + id).value = ''; });
  $('#setAddBox').classList.remove('hidden');
  $('#setAddMask').classList.remove('hidden');
  $('#newSetName').focus();
}
function closeSetAdd() {
  $('#setAddBox').classList.add('hidden');
  $('#setAddMask').classList.add('hidden');
}

/* 散件 / 过渡规则的新增 / 编辑浮窗开关（表单 DOM 一次性建好，只切换显示） */
function openKrForm() {
  $('#krBox').classList.remove('hidden');
  $('#krMask').classList.remove('hidden');
}
function closeKrForm() {
  $('#krBox').classList.add('hidden');
  $('#krMask').classList.add('hidden');
}

/* ============================================================
 * 更新公告与更新日志
 * ------------------------------------------------------------
 * 已读标记用独立的 localStorage key：点「恢复内置默认库」会整个重建
 * state，把标记存在 state 里会被一起清掉，导致公告反复弹。
 *
 * 版本模型：大版本 = 日期 YYYY.MM.DD；同一自然日内每次发布 = 该日大版本
 * 下的子版本 .n。CHANGELOG 每次发布各记一条（不再做同日合并）。
 * 界面按大版本聚合：数据管理页整表每天一块（块内合并当天各子版本的
 * items 并去重），更新公告只弹「最新的未看过的大版本」。
 * ============================================================ */
const NOTICE_KEY = 'genshin_artifact_lock_notice';
function noticeRead() {
  try { return localStorage.getItem(NOTICE_KEY) || ''; } catch (e) { return ''; }
}
function markNoticeRead(v) {
  try { localStorage.setItem(NOTICE_KEY, v); } catch (e) { /* 隐私模式下写不进就算了 */ }
}
/* 大版本 = 版本号的前三段日期，子版本 .n 不参与 */
function majorVersion(v) {
  return String(v == null ? '' : v).split('.').slice(0, 3).join('.');
}

/* 按大版本把日志条目分组（新的在前）：[{ v:'2026.09.18', date, title, items:[...] }]
 * 组头（版本号 / 日期）与组标题取该组最新的一条；组内 items 按新→旧拼接，
 * 完全相同的文本只留最新一次出现的（当天多版本重复描述不会重复展示）。*/
function groupByMajorVersion(list) {
  const groups = [];
  const index = {};
  (list || []).forEach(it => {
    if (!it) return;
    const key = majorVersion(it.v);
    let g = index[key];
    if (!g) {
      g = index[key] = { v: key, date: it.date, title: it.title, items: [], seen: new Set() };
      groups.push(g);
    }
    (it.items || []).forEach(txt => {
      if (g.seen.has(txt)) return;
      g.seen.add(txt);
      g.items.push(txt);
    });
  });
  groups.forEach(g => { delete g.seen; });
  return groups;
}

/* 未看过的条目 = CHANGELOG 里排在「已读版本号」之前的那些（新在前，取前缀）。
 * 已读版本号在 CHANGELOG 里找不到（首次使用 / 清过缓存 / 版本号回退）时视为全部未看过。*/
function unreadEntries() {
  const read = noticeRead();
  const at = read ? CHANGELOG.findIndex(it => it.v === read) : -1;
  if (at < 0) return CHANGELOG.slice();
  return CHANGELOG.slice(0, at);
}

/* 只在版本变化后弹一次（当天再发新子版本时已读版本号不等于 APP_VERSION，会再弹一次） */
function maybeShowNotice() {
  if (noticeRead() === APP_VERSION) return;
  showNotice('auto');
}

/* mode='auto'：自动弹出，渲染「最新的未看过的大版本」里还没看过的条目；
 * mode='all' ：手动点「查看更新公告」，渲染同一个大版本的全部条目（不过滤已读）。
 * 没有未看过的大版本时退回最新一天，保证弹窗不会空白。*/
function showNotice(mode) {
  const manual = (mode === 'all');
  const groups = groupByMajorVersion(manual ? CHANGELOG : unreadEntries());
  const g = groups[0] || groupByMajorVersion(CHANGELOG.slice(0, 1))[0];
  renderChangelog($('#noticeBody'), g ? [g] : []);
  $('#noticeMask').classList.remove('hidden');
  $('#noticeBox').classList.remove('hidden');
  markNoticeRead(APP_VERSION);   // 打开即写：就算后面出异常也不会反复弹
}
function closeNotice() {
  $('#noticeMask').classList.add('hidden');
  $('#noticeBox').classList.add('hidden');
}

/* 渲染日志：list 是「已按大版本分组好的列表」（见 groupByMajorVersion）；
 * 不传则把整份 CHANGELOG 按大版本聚合后渲染（每天一块）。
 * DOM 结构沿用 .chg-item / .chg-v / .chg-date / .chg-title + ul>li，不新增样式。*/
function renderChangelog(box, list) {
  if (!box) return;
  const items = list || groupByMajorVersion(CHANGELOG);
  box.innerHTML = items.map(it => `
    <div class="chg-item">
      <div><span class="chg-v">${esc(it.v)}</span><span class="chg-date">${esc(it.date)}</span>
        <span class="chg-title">${esc(it.title)}</span></div>
      <ul>${(it.items || []).map(txt => `<li>${esc(txt)}</li>`).join('')}</ul>
    </div>`).join('');
}
/* 数据管理页：版本号 + 全部日志（按大版本分块） */
function renderDataChangelog() {
  const v = $('#appVersion');
  if (v) v.textContent = t('当前版本') + ' ' + APP_VERSION;
  renderChangelog($('#chgLog'));
}

/* ============================================================
 * 页面 ④：数据管理
 * ============================================================ */

/* ============================================================
 * 事件绑定
 * ============================================================ */
/* 分段筛选按钮通用绑定：点谁谁高亮，值写进 ui[key] 并重绘 */
function bindSegFilter(sel, key, attr) {
  const box = $(sel);
  if (!box) return;
  box.querySelectorAll('.seg-btn').forEach(b => {
    b.onclick = () => {
      box.querySelectorAll('.seg-btn').forEach(x => x.classList.remove('active'));
      b.classList.add('active');
      ui[key] = b.dataset[camelOf(attr)];
      renderChars();
    };
  });
}
function camelOf(attr) { return attr.replace(/^data-/, '').replace(/-([a-z])/g, (m, s) => s.toUpperCase()); }

/* 事件委托兜底：点击文本节点时 event.target 可能不是 Element，
   统一提升到可用元素后再做 closest，避免角色 chip 点击偶发失效。 */
function eventTargetEl(target) {
  if (!target) return null;
  return target.nodeType === 1 ? target : (target.parentElement || null);
}

/* 国度下拉：按 REGIONS 顺序填充（含「全部国度」） */
function fillRegionFilter() {
  const sel = $('#regionFilter');
  if (!sel) return;
  sel.innerHTML = '<option value="all">全部国度</option>' +
    REGIONS.map(r => `<option value="${r.id}">${esc(r.name)}</option>`).join('');
}

function bind() {
  // Tab
  $$('.tab').forEach(t => t.onclick = () => {
    closeStatTip(); closeCharTip(); closeCharAttr();   // 换页时三个浮层都别赖在别的页面上
    $$('.tab').forEach(x => x.classList.toggle('active', x === t));
    $$('.tabpane').forEach(p => p.classList.toggle('active', p.id === 'tab-' + t.dataset.tab));
    if (t.dataset.tab === 'plan') renderPlan();
    if (t.dataset.tab === 'subs') renderSubs();
  });

  // 列表排序：三处共用一套控件（角色页 / 方案页 / 追加属性表格）
  // 「图鉴 / 推荐」两档 = [data-sortby] 容器里的 [data-by] 按钮；「正序 / 倒序」= [data-sort]
  document.addEventListener('click', e => {
    const t = eventTargetEl(e.target);
    if (!t) return;
    const byBtn = t.closest('[data-by]');
    const seg = byBtn && byBtn.closest('[data-sortby]');
    if (seg && byBtn) { setSortBy(seg.dataset.sortby, byBtn.dataset.by); return; }
    const b = t.closest('[data-sort]');
    if (b) toggleSort(b.dataset.sort);
  });

  // 语言切换：顶栏单个按钮，按钮上的文字即「当前语言」；
  // 点击即切到另一种，并一次把「界面文案」和「数据名」都切过去
  // （后端仍保留 setLang('ui'/'data') 两个独立入口）
  const langBtn = $('#btnLang');
  if (langBtn) {
    langBtn.onclick = () => {
      const next = langOf('ui') === 'en' ? 'zh' : 'en';
      setLanguagePair(next);
      syncLangBtn();
      fitPieceBoardGroups(document);
    };
    syncLangBtn();
  }

  // 角色页筛选
  $('#charSearch').oninput = e => { ui.search = e.target.value; renderChars(); };
  $('#onlyEnabled').onchange = e => { ui.onlyEnabled = e.target.checked; renderChars(); };
  $('#regionFilter').onchange = e => { ui.region = e.target.value; renderChars(); };
  bindSegFilter('#elemFilter', 'elem', 'data-elem');
  bindSegFilter('#roleFilter', 'role', 'data-role');
  $('#btnAddChar').onclick = openNewChar;

  // 角色编辑浮窗
  $('#btnCloseDrawer').onclick = () => showDrawer(false);
  $('#btnCancelEdit').onclick = () => showDrawer(false);
  $('#modalMask').onclick = () => showDrawer(false);
  $('#btnRestoreChar').onclick = () => {
    if (!editing) return;
    if (!confirm('确定把这个角色（名字 / 元素 / 国度 / 定位 / 备注 / 来源 / 全部配装）还原成内置数据吗？')) return;
    if (!restoreChar(editing)) return toast('这个角色没有内置数据可还原');
    persistEditingChar();     // 立即落盘 + 重渲染，避免关窗丢弃
    drawDrawer();
    syncRestoreCharBtn();     // 还原后重算（出厂还有没用上的配装组时仍可继续「从预置添加」）
    toast('已还原为内置数据');
  };

  /* 配装编辑：二层浮窗 */
  $('#bmX').onclick = cancelBuildModal;
  $('#bmCancel').onclick = cancelBuildModal;
  $('#buildMask').onclick = cancelBuildModal;
  $('#bmSave').onclick = saveBuildModal;
  $('#bmRestore').onclick = () => {
    if (!bmDraft) return;
    const f = factoryBuildOf(editing, bmDraft);
    if (!f) return toast('这一组没有内置原样可还原');
    const copy = factoryBuildCopy(f, editing);
    copy.priority = bmDraft.priority;
    bmDraft = copy;
    drawBuildForm();
    toast('已还原为内置原样，点「保存」后生效');
  };

  /* 属性选择（三层浮窗） */
  $('#pickX').onclick = closePicker;
  $('#pickCancel').onclick = closePicker;
  $('#pickMask').onclick = closePicker;

  /* 更新公告：手动查看 = 该大版本的全部条目（不过滤已读，也不清已读标记） */
  $('#btnCloseNotice').onclick = closeNotice;
  $('#btnNoticeOk').onclick = closeNotice;
  $('#noticeMask').onclick = closeNotice;
  $('#btnShowNotice').onclick = () => showNotice('all');
  renderDataChangelog();
  $('#btnDeleteChar').onclick = () => {
    if (!editing || editingIsNew) return;
    if (!confirm('确定删除角色「' + editing.name + '」？')) return;
    state.characters = state.characters.filter(c => c.id !== editing.id);
    save(); showDrawer(false); renderChars(); renderPlan(); renderSubs();
    toast('已删除');
  };

  // 方案页
  // 星级一键筛选：全部 / 五星 / 四星（选择记进 state，下次打开保持）
  const planStarSeg = $('#planStarSeg');
  if (planStarSeg) planStarSeg.querySelectorAll('.seg-btn').forEach(b => {
    b.onclick = () => {
      state.planStar = b.dataset.star || 'all';
      save();
      renderPlan();
    };
  });
  $('#planSetFilter').onchange = renderPlan;
  $('#planSlotFilter').onchange = renderPlan;
  $('#planHideUnused').onchange = renderPlan;
  $('#planAltBuild').onchange = () => { renderPlan(); if ($('#tab-subs').classList.contains('active')) renderSubs(); };

  /* ---- 散件 / 过渡 保留规则面板 ---- */
  /* 三组多选框都可传「已选集合」回填（编辑态用），不传就是全空的新建态 */
  const krChk = (w, list, checked) => {
    if (!w) return;
    const set = new Set(checked || []);
    w.innerHTML = list.map(s =>
      `<label class="kr-chk-item"><input type="checkbox" value="${esc(s.id)}"${set.has(s.id) ? ' checked' : ''}> ${esc(s.name)}</label>`).join('');
  };
  function renderKrMains(checked) {
    const slot = $('#krSlot') ? $('#krSlot').value : 'goblet';
    krChk($('#krMains'), MAIN_STATS[slot] || [], checked);
  }
  function renderKrPool(checked) { krChk($('#krPool'), SUB_STATS, checked); }
  function renderKrRequired(checked) { krChk($('#krRequired'), SUB_STATS, checked); }

  /* 进入「编辑某条规则」模式：弹出浮窗并回填该规则当前值（内置规则同样可编辑） */
  function editKeepRule(id) {
    const r = allKeepRules().find(x => x.id === id);
    if (!r) return;
    $('#krEditing').value = id;
    $('#krName').value = r.name || '';
    $('#krDesc').value = r.desc || '';
    $('#krSlot').value = r.slot || 'goblet';
    renderKrMains(r.mains); renderKrPool(r.pool); renderKrRequired(r.required);
    $('#krFormTitle').textContent = t('✏️ 正在编辑：') + r.name;
    $('#btnKrAdd').textContent = t('保存修改');
    $('#btnKrCancel').hidden = false;
    openKrForm();
    const nm = $('#krName');
    if (nm) nm.focus();
  }
  /* 退出编辑态，回到新建（不动浮窗本身的开合，由调用方决定） */
  function resetKrForm() {
    $('#krEditing').value = '';
    $('#krName').value = '';
    $('#krDesc').value = '';
    $('#krSlot').value = 'goblet';
    renderKrMains(); renderKrPool(); renderKrRequired();
    $('#krFormTitle').textContent = '＋ 新增自定义规则';
    $('#btnKrAdd').textContent = '添加规则';
    $('#btnKrCancel').hidden = true;
  }
  renderKrMains(); renderKrPool(); renderKrRequired();
  // 换部位要重渲染「主要属性」候选（各部位可选主要属性不同），此时清空已选
  if ($('#krSlot')) $('#krSlot').onchange = () => renderKrMains();
  // 模块整体的收起 / 展开
  if ($('#krFold')) $('#krFold').onclick = () => setKrCollapsed(!state.keepRules.collapsed);
  // 「＋ 新增自定义规则」→ 先清干净再开浮窗
  if ($('#btnKrNew')) $('#btnKrNew').onclick = () => { resetKrForm(); openKrForm(); $('#krName').focus(); };
  // 浮窗右上角 × 与点遮罩关闭时，同时把表单退回新建态，避免下次打开留着上一次的草稿
  const cancelKr = () => { resetKrForm(); closeKrForm(); };
  cancelKrHook = cancelKr;   // 供 ESC 分层表调用（分层表在模块作用域）
  if ($('#btnKrX')) $('#btnKrX').onclick = cancelKr;
  if ($('#krMask')) $('#krMask').onclick = cancelKr;

  const krList = $('#keepRuleList');
  if (krList) {
    krList.addEventListener('change', e => {
      const cb = e.target.closest('[data-kr-toggle]');
      if (!cb) return;
      const set = new Set(state.keepRules.enabled);
      if (cb.checked) set.add(cb.dataset.krToggle); else set.delete(cb.dataset.krToggle);
      state.keepRules.enabled = [...set];
      save(); renderKeepRules(); renderPlan();
    });
    krList.addEventListener('click', e => {
      const del = e.target.closest('[data-kr-del]');
      if (del) {
        const id = del.dataset.krDel;
        const rule = allKeepRules().find(r => r.id === id);
        if (!confirm(`删除自定义规则「${rule ? rule.name : id}」？`)) return;
        state.keepRules.custom = state.keepRules.custom.filter(r => r.id !== id);
        state.keepRules.enabled = state.keepRules.enabled.filter(x => x !== id);
        if ($('#krEditing').value === id) cancelKr();
        save(); renderKeepRules(); renderPlan();
        toast('已删除规则');
        return;
      }
      const ed = e.target.closest('[data-kr-edit]');
      if (ed) { editKeepRule(ed.dataset.krEdit); return; }
      const rs = e.target.closest('[data-kr-reset]');
      if (rs) {
        const id = rs.dataset.krReset;
        delete krOverrides()[id];            // 删掉覆盖层 = 恢复出厂设置
        if ($('#krEditing').value === id) cancelKr();
        save(); renderKeepRules(); renderPlan();
        toast('已恢复默认设置');
      }
    });
  }
  if ($('#btnKrCancel')) $('#btnKrCancel').onclick = cancelKr;

  if ($('#btnKrAdd')) $('#btnKrAdd').onclick = () => {
    const name = ($('#krName').value || '').trim();
    const desc = ($('#krDesc').value || '').trim();
    const slot = $('#krSlot').value;
    const mains = [...document.querySelectorAll('#krMains input:checked')].map(i => i.value);
    const pool = [...document.querySelectorAll('#krPool input:checked')].map(i => i.value);
    const required = [...document.querySelectorAll('#krRequired input:checked')].map(i => i.value);
    if (!name) return toast('请填写规则名称');
    if (!mains.length) return toast('请至少勾选一个要留的主要属性');

    const editingId = $('#krEditing').value;
    const fields = { name, desc, slot, mains, required, pool };

    if (editingId) {
      const builtin = KEEP_RULES.find(r => r.id === editingId);
      if (builtin) {
        // 内置规则：只把「与出厂值不同的字段」写进覆盖层，其余保持出厂
        const patch = {};
        KR_EDITABLE.forEach(k => {
          if (JSON.stringify(fields[k]) !== JSON.stringify(builtin[k])) patch[k] = fields[k];
        });
        if (Object.keys(patch).length) krOverrides()[editingId] = patch;
        else delete krOverrides()[editingId];
        toast(`已修改内置规则：${name}`);
      } else {
        // 自定义规则：就地更新
        const r = state.keepRules.custom.find(x => x.id === editingId);
        if (r) Object.assign(r, fields);
        toast(`已保存规则：${name}`);
      }
      cancelKr();
    } else {
      const id = 'custom_' + Date.now().toString(36);
      state.keepRules.custom.push({ id, builtin: false, ...fields });
      state.keepRules.enabled.push(id);
      resetKrForm();               // 浮窗不关，方便连着加下一条
      toast('已添加规则：' + name);
    }
    // 新加的规则可能落在收起的模块里，这里顺手展开，别让主人以为没生效
    if (state.keepRules.collapsed) setKrCollapsed(false);
    save(); renderKeepRules(); renderPlan();
  };
  renderKeepRules();
  applyKrFold();

  /* 复制 / 导出一律走中文：游戏内的锁定界面是中文，照抄的清单得跟着游戏走，
   * 不能因为界面切了 English 就变成一串英文。 */
  $('#btnCopyGame').onclick = async () => {
    const txt = withZh(() => gamePlansToText());
    try { await navigator.clipboard.writeText(txt); toast('游戏内方案已复制'); }
    catch (e) { fallbackCopy(txt); }
  };
  /* ---- 候选方案的手动整理：采纳勾选 / 并入… / 拆回 / 复制 ---- */
  /* 取某套装的候选（按当前界面参数重算，保证与页面展示一致） */
  const candsOf = candsOfSet;

  $('#planBody').addEventListener('change', e => {
    const t = eventTargetEl(e.target);
    if (!t) return;
    // ① 采纳勾选
    const cb = t.closest('[data-gp-adopt]');
    if (cb) {
      const setName = cb.dataset.gpAdopt.split('|')[0];
      const key = cb.dataset.gpAdopt.slice(setName.length + 1);
      const cfg = planCfgOf(setName);
      const set = new Set(cfg.hide);
      if (cb.checked) set.delete(key); else set.add(key);
      cfg.hide = [...set];
      save(); renderPlan();
      toast(cb.checked ? '已采纳该方案' : '已取消采纳');
      return;
    }
    // ② 并入…
    const sel = t.closest('[data-gp-merge]');
    if (sel && sel.value) {
      const raw = sel.dataset.gpMerge;
      const setName = raw.split('|')[0];
      const key = raw.slice(setName.length + 1);
      const targetKey = sel.value;
      sel.value = '';
      const cands = candsOf(setName);
      const src = cands.find(p => p.key === key);
      const dst = cands.find(p => p.key === targetKey);
      if (!src || !dst) return;
      const cfg = planCfgOf(setName);
      // 先把两边「原有的合并」都拆掉（含以它们为产物的组），再把成员摊平后作为一个新组，
      // 这样「已合并过的方案」也能继续往里并，且拆回时能一步还原
      const dropKeys = new Set([key, targetKey]);
      cfg.merge = cfg.merge.filter(g =>
        !dropKeys.has(mergeResultKey(g)) && !g.some(k => dropKeys.has(k)));
      cfg.merge.push([...baseKeysOf(src), ...baseKeysOf(dst)]);
      cfg.hide = cfg.hide.filter(k => k !== key && k !== targetKey);
      // 两边都成了新方案的成员，各自的命中条数调整随之作废
      cfg.minHit = Object.fromEntries(
        Object.entries(cfg.minHit).filter(([k]) => !dropKeys.has(k)));
      save(); renderPlan();
      toast('已合并为一个方案');
      return;
    }
    /* ③ 命中条数（包含任意 N 条）：页面已改为只读展示系统推荐值，
     *    下拉入口与这里的事件监听一并移除；历史存档里的旧覆盖值由 applyMinHit 忽略。 */
  });

  $('#planBody').addEventListener('click', e => {
    const t = eventTargetEl(e.target);
    if (!t) return;
    const copy = t.closest('[data-gp-copy]');
    if (copy) { copyOnePlan(copy.dataset.gpCopy); return; }

    const split = t.closest('[data-gp-split]');
    if (split) {
      const raw = split.dataset.gpSplit;
      const setName = raw.split('|')[0];
      const key = raw.slice(setName.length + 1);
      const cfg = planCfgOf(setName);
      // key 是「合并产物」的 key，而 cfg.merge 里存的是成员 → 用复算的产物 key 去匹配
      cfg.merge = cfg.merge.filter(g => mergeResultKey(g) !== key);
      delete cfg.minHit[key];   // 产物已不存在，它的命中条数调整随之作废
      save(); renderPlan();
      toast('已拆回为合并前的候选');
      return;
    }
  });

  /* 属性 chip：点一下展开小窗（手机端点按同样生效）。
   *   捕获阶段监听，免得被卡片上的其它点击代理（复制 / 拆分 / 采纳）抢走；
   *   点空白 / 再点同一个 chip / Esc / 滚动 / 缩放窗口都会收起。 */
  document.addEventListener('click', e => {
    const tgt = eventTargetEl(e.target);
    const closest = (tgt && tgt.closest) ? tgt.closest.bind(tgt) : null;
    if (!closest) return;
    /* 第二层小窗（#charAttrBox）自己也是一汪：点里面不做任何事（不穿透到下面的列表弹窗） */
    if (closest('#charAttrBox')) return;
    const looseStat = closest('[data-loose-stat]');
    if (looseStat) {
      e.stopImmediatePropagation();
      closeCharTip();
      closeCharAttr();
      openLooseStatTip(looseStat, true);
      return;
    }
    const looseMember = closest('[data-loose-member]');
    if (looseMember) {
      e.stopImmediatePropagation();
      closeStatTip();
      closeCharAttr();
      openLooseBuildTip(looseMember);
      return;
    }
    /* 需求角色窗内的角色：捕获阶段独占处理，避免后续监听又把刚开的窗关掉。 */
    if (closest('#charTipBox')) {
      const cc = closest('[data-char-tip]');
      if (cc) {
        e.stopImmediatePropagation();
        openCharAttr(cc);
        return;
      }
      if (closest('[data-char-tip-close]')) { closeCharAttr(); closeCharTip(); return; }
      closeCharAttr();
      return;
    }
    /* 方案卡片里的角色 / 件数分栏也在捕获阶段独占处理。 */
    const cchip = closest('[data-char-tip]');
    if (cchip) {
      e.stopImmediatePropagation();
      closeStatTip();
      closeCharTip();
      openCharAttr(cchip);
      return;
    }
    const board = closest('[data-piece-board]');
    if (board) {
      e.stopImmediatePropagation();
      closeStatTip();
      openCharTip(board);
      return;
    }
    const chip = closest('[data-stat-tip]');
    if (chip) { closeCharTip(); closeCharAttr(); openStatTip(chip); return; }
    closeCharTip();
    closeCharAttr();
    if (!closest('#statTipBox')) closeStatTip();
  }, true);
  document.addEventListener('keydown', e => {
    /* 分栏块与角色 chip 各自绑定键盘唤起；这里只处理属性 chip 与 Escape。 */
    if (e.key === 'Enter' || e.key === ' ') {
      const el = document.activeElement;
      const ds = el && el.dataset;
      if (ds && ds.looseStat) { e.preventDefault(); openLooseStatTip(el, true); return; }
      if (ds && ds.statTip) { e.preventDefault(); closeCharTip(); closeCharAttr(); openStatTip(el); return; }
    }
    if (e.key !== 'Escape') return;
    const chip = document.querySelector('[data-stat-tip]:focus');
    if (chip) chip.blur();
    const cchip = document.querySelector('[data-char-tip]:focus');
    if (cchip) cchip.blur();
    closeStatTip();
    closeCharTip();
    closeCharAttr();
  });
  /* 滚动 / 缩放窗口收起浮层；浮层内部滚动不触发关闭。 */
  const onAnyScroll = e => {
    const t2 = e.target;
    if (t2 && typeof t2.closest === 'function'
      && (t2.closest('#statTipBox') || t2.closest('#charTipBox') || t2.closest('#charAttrBox'))) return;
    closeStatTip();
    closeCharTip();
    closeCharAttr();
  };
  const onAnyResize = () => {
    closeStatTip(); closeCharTip(); closeCharAttr();
    fitPieceBoardGroups(document);
    if ($('#tab-subs').classList.contains('active')) fitLoosePreviews($('#looseIndex'));
    // 名段是否折行取决于卡片实际宽度 —— 窗口一变就得重算 .nmwrap，
    // 否则从宽屏拖到窄屏（或旋转手机）后标记停留在旧值，定位标签版式会错。
    resetWrappedBuildNames(document); markWrappedBuildNames(document); markWrappedBuildNames(document);
  };
  window.addEventListener('resize', onAnyResize);
  window.addEventListener('scroll', onAnyScroll, true);
  /* 字体就绪后重测一次：字体未加载时量到的是回退字体行高，会把「已折行」误判成「未折行」，
     窄屏下就退化成定位挤在右侧折行。document.fonts 在老浏览器上不存在，用 load 兜底。 */
  if (document.fonts && document.fonts.ready && document.fonts.ready.then) {
    document.fonts.ready.then(() => { resetWrappedBuildNames(document); markWrappedBuildNames(document); markWrappedBuildNames(document); });
  } else {
    window.addEventListener('load', () => { resetWrappedBuildNames(document); markWrappedBuildNames(document); markWrappedBuildNames(document); });
  }

  function copyOnePlan(raw) {
    const setName = raw.split('|')[0];
    const key = raw.slice(setName.length + 1);
    const list = candsOf(setName);
    const idx = list.findIndex(p => p.key === key);
    if (idx < 0) return;
    // 单方案复制：件数需求要按套装查桶（与页面同一份 3+2 开关状态，保证与页面一致）
    const altEl = $('#planAltBuild');
    const bucket = computePlan(altEl ? altEl.checked : true).get(setName) || null;
    const txt = withZh(() => `【${setName}】\n` + planCopyText(setName, list[idx], idx, bucket));
    navigator.clipboard.writeText(txt)
      .then(() => toast(`已复制「${setName}」的该方案`))
      .catch(() => fallbackCopy(txt));
  }

  $('#btnCopyPlan').onclick = async () => {
    const txt = withZh(() => planToText());
    try { await navigator.clipboard.writeText(txt); toast('清单已复制到剪贴板'); }
    catch (e) { fallbackCopy(txt); }
  };
  $('#btnCsvPlan').onclick = () => {
    download('圣遗物锁定方案.csv', withZh(() => planToCsv()), 'text/csv;charset=utf-8');
    toast('CSV 已导出（Excel 可直接打开）');
  };
  $('#btnRulesJson').onclick = () => {
    const rules = withZh(() => planRulesJson());   // 规则包恒中文名，与 good.json 映射及游戏内界面一致
    download('plan-rules.json', JSON.stringify(rules, null, 2), 'application/json;charset=utf-8');
    toast(`规则 JSON 已导出（${Object.keys(rules.setPlans).length} 套方案 / ${rules.looseIndex.length} 类散件需求）`);
  };
  $('#btnPrint').onclick = () => window.print();

  // 数据页
  $('#btnExportJson').onclick = () => {
    download('圣遗物用户数据备份.json', JSON.stringify(userBackup(), null, 2), 'application/json');
    toast('已导出用户数据（不含系统内置库）');
  };
  $('#btnImportJson').onclick = () => $('#fileImport').click();
  $('#fileImport').onchange = e => {
    const f = e.target.files[0];
    if (!f) return;
    const r = new FileReader();
    r.onload = () => {
      try {
        const o = JSON.parse(r.result);
        restoreUserBackup(o);
        save();
        renderChars(); renderPlan(); renderSubs(); renderSets();
        toast('用户数据导入成功：' + state.characters.length + ' 个角色');
      } catch (err) { toast('导入失败：文件格式不正确'); }
    };
    r.readAsText(f);
    e.target.value = '';
  };
  $('#btnClearEnabled').onclick = () => {
    if (!confirm('清空所有角色的启用状态？（配装数据保留）')) return;
    state.characters.forEach(c => { c.enabled = false; });
    save(); renderChars(); renderPlan(); renderSubs();
    toast('已清空启用状态');
  };
  $('#btnReset').onclick = () => {
    if (!confirm('恢复内置默认角色库与套装列表、清除你的全部自定义修改（相当于硬刷新）？\n\n提示：浏览器普通「刷新」不会清本地存档，所以旧数据 / 乱码会一直留着；这个按钮能彻底重置。')) return;
    state = normalize({ characters: freshDefaultCharacters(), sets: defaultSets(), planCfg: {}, setShort: {},
                         _subEpoch: SUB_EPOCH, _metaEpoch: META_EPOCH, _srcMigrated: true,
                         _setOrderEpoch: SET_ORDER_EPOCH });
    syncSetShorts();
    save(); renderChars(); renderPlan(); renderSubs(); renderSets();
    toast('已恢复默认库');
  };
  $('#btnConfirmSetAdd').onclick = () => {
    const n = $('#newSetName').value.trim();
    const b = $('#newSetBonus').value.trim();
    const b4 = $('#newSetBonus4').value.trim();
    if (!n) return toast('请输入套装名称');
    if (allSets().includes(n)) return toast('该套装已存在');
    state.sets.unshift({ skey: '', name: n, bonus: b, bonus4: b4, builtin: false, hidden: false });
    closeSetAdd();
    save(); renderSets(); renderPlan(); renderChars();
    toast('已添加套装：' + n);
  };
  $('#btnAddSet').onclick = openSetAdd;
  $('#setShowHidden').onchange = renderSets;
  $('#btnRestoreSets').onclick = () => {
    let n = 0;
    SETS.forEach(s => {
      const cur = state.sets.find(x => x.builtin && (x.skey === s.name || x.name === s.name));
      if (cur) { if (cur.hidden) { cur.hidden = false; n++; } }
      else { insertBuiltinByCatalog(state.sets, { skey: s.name, name: s.name, bonus: s.bonus, bonus4: s.bonus4 || '', builtin: true, hidden: false }); n++; }
    });
    save(); renderSets(); renderPlan(); renderChars();
    toast(n ? `已恢复 ${n} 个内置套装` : '内置套装已全部在列表中');
  };
  // 简称：一次把所有用户改过的简称还原成系统自带（含中英两门）
  $('#btnRestoreSetShorts').onclick = () => {
    const n = ['zh', 'en'].reduce((a, lang) => a + Object.keys((state.setShort && state.setShort[lang]) || {}).length, 0);
    if (!n) return toast(t('没有改过的简称'));
    if (!confirm(t('把改过的套装简称全部还原成系统自带？角色卡片会立刻跟着变。'))) return;
    state.setShort = { zh: {}, en: {} };
    syncSetShorts();
    save(); renderPlan(); renderSets();
    toast(tf('已还原 {n} 个简称', { n }));
  };
  $('#btnRestoreSetOrder').onclick = () => {
    const custom = state.sets.filter(s => !s.builtin);
    const builtins = SETS.map(def => state.sets.find(s =>
      s.builtin && (s.skey === def.name || s.name === def.name))).filter(Boolean);
    state.sets = custom.concat(builtins);
    save(); renderSets(); renderPlan(); renderChars();
    toast('已恢复内置套装顺序，自定义套装置于前面');
  };
  // 套装管理浮窗
  $('#btnOpenSetMgr').onclick = openSetMgr;
  $('#btnCloseSetMgr').onclick = closeSetMgr;
  $('#setMgrMask').onclick = closeSetMgr;
  $('#btnCloseSetAdd').onclick = closeSetAdd;
  $('#btnCancelSetAdd').onclick = closeSetAdd;
  $('#setAddMask').onclick = closeSetAdd;

  // 帮助
  $('#btnHelp').onclick = openHelp;
  $('#btnCloseHelp').onclick = closeHelp;
  $('#helpMask').onclick = closeHelp;

  /* ESC 分层：从最上层往下找，一次只关一层（连按可逐层退出） */
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    const layer = MODAL_LAYERS.find(l => !$(l.box).classList.contains('hidden'));
    if (!layer) return;
    e.preventDefault();
    layer.close();
  });
}

let cancelKrHook = null;   // 由 bind() 赋值：散件规则浮窗的「取消并复位」回调
const MODAL_LAYERS = [
  { box: '#pickBox',    close: () => closePicker() },
  { box: '#buildBox',   close: () => cancelBuildModal() },
  { box: '#charDrawer', close: () => showDrawer(false) },
  { box: '#noticeBox',  close: () => closeNotice() },
  { box: '#helpBox',    close: () => closeHelp() },
  { box: '#setMgrBox',  close: () => closeSetMgr() },
  { box: '#krBox',      close: () => { if (cancelKrHook) cancelKrHook(); } },
];

function openHelp() { $('#helpBox').classList.remove('hidden'); $('#helpMask').classList.remove('hidden'); }
function closeHelp() { $('#helpBox').classList.add('hidden'); $('#helpMask').classList.add('hidden'); }

/* ============================================================
 * 浮窗滚动锁：只允许浮窗自己滚，主页面不跟着动
 * ============================================================ */
/* 浮窗（角色编辑 / 配装编辑 / 各层弹窗）打开后，手指在主页面一侧继续滑会带着后面整页滚
 * ——这就是「滚动穿透」：关掉浮窗常常找不回原来的位置。两层兜底：
 * ① <html> 挂 .lock-scroll（见 styles.css）：主页面 overflow:hidden，滚动位置原地不动，
 *    关掉浮窗还停在原处（比 position:fixed 那套负 top 补偿稳，不会跳位）；
 * ② 下面那条 touchmove 拦截：iOS 上 overflow:hidden 挡不住手指拖动，而且浮窗内滚到顶 / 底
 *    之后手势会顺着手继续把主页面带走 —— 只有「落在浮窗内的滚动容器、且这个方向还能滚」才放行。 */
function syncScrollLock() {
  /* 任一层遮罩可见就算「有浮窗」，二层（.mask-l2）/ 三层（.mask-l3）都一起算进去 */
  const open = $$('.modal-mask').some(m => !m.classList.contains('hidden'));
  document.documentElement.classList.toggle('lock-scroll', open);
}

function initScrollLock() {
  /* 浮窗是散在各处 open / close 里成对 toggle 'hidden' 的：与其在每个开关里手工同步一次，
     不如盯着遮罩的 class 自动跟 —— 新增浮窗、动态生成的浮窗（如属性选择原因）都不用再记得这把锁。 */
  new MutationObserver(syncScrollLock).observe(document.body, {
    childList: true, subtree: true, attributes: true, attributeFilter: ['class'],
  });
  syncScrollLock();

  /* 从落点往上找「真正能上下滚」的那一层：横向条（元素 / 页签）和没超高的容器都会被跳过，
     所以抽屉正文、弹窗正文、备注框、长列表都能各自滚，不用维护一串白名单。 */
  const findScroller = node => {
    for (let n = node; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
      const ov = getComputedStyle(n).overflowY;
      if (ov !== 'auto' && ov !== 'scroll') continue;
      if (n.scrollHeight > n.clientHeight + 1) return n;
    }
    return null;
  };
  let y0 = 0;
  document.addEventListener('touchstart', e => {
    y0 = e.touches.length === 1 ? e.touches[0].clientY : 0;
  }, { passive: true });
  document.addEventListener('touchmove', e => {
    if (e.touches.length > 1 || !e.cancelable) return;      // 双指缩放 / 已经不可取消的手势不碰
    if (!document.documentElement.classList.contains('lock-scroll')) return;
    const t = e.target;
    if (!t || typeof t.closest !== 'function') return;
    if (t.closest('#statTipBox') || t.closest('#charTipBox')) return;   // 属性小窗 / 需求角色弹窗自成一层，不吃这把锁
    const dy = e.touches[0].clientY - y0;
    const scroller = findScroller(t);
    if (scroller) {
      const atTop = scroller.scrollTop <= 0;
      const atBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1;
      if (dy > 0 ? !atTop : (dy < 0 && !atBottom)) return;  // 这一下确实还能滚 → 放行
    }
    e.preventDefault();                                     // 其余（遮罩 / 浮窗头脚 / 已到顶底）一律拦住
  }, { passive: false });
}

function fallbackCopy(txt) {
  const ta = document.createElement('textarea');
  ta.value = txt;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand('copy'); toast('清单已复制到剪贴板'); }
  catch (e) { toast('复制失败，请手动选择文本'); }
  document.body.removeChild(ta);
}

/* ============================================================
 * 启动
 * ============================================================ */
/* 顶栏高度会随视口宽度变化（手机端会隐藏副标题），
 * 用 CSS 变量同步给 sticky 的标签栏，避免硬编码偏移导致重叠或空隙 */
function syncTopbarHeight() {
  const tb = document.querySelector('.topbar');
  if (tb) document.documentElement.style.setProperty('--tbh', tb.offsetHeight + 'px');
}

/* 启用区下方的长说明（.foot-more）：桌面端展开常显，窄屏默认收起成一行入口。
 * 说明整段偏长，窄屏常显时会把「新增角色」和角色卡整个顶到第一屏之外，
 * 收成一行后点一下就能展开，信息量不变。宽度跨过断点（旋转 / 缩放窗口）时再同步一次，
 * 平时用户手动展开 / 收起的状态不干预。 */
function initFootMore() {
  const box = document.querySelector('.foot-more');
  if (!box) return;
  const mq = window.matchMedia('(max-width:560px)');
  const sync = () => { box.open = !mq.matches; };
  if (mq.addEventListener) mq.addEventListener('change', sync);
  else if (mq.addListener) mq.addListener(sync);
  sync();
}

function initBackToTop() {
  const button = $('#backToTop');
  const sync = () => { button.hidden = window.scrollY < 300; };
  window.addEventListener('scroll', sync, { passive: true });
  button.addEventListener('click', () => {
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: 0, behavior: reducedMotion ? 'instant' : 'smooth' });
  });
  sync();
}

(function init() {
  state = load();
  if (pendingMigrate) { save(); pendingMigrate = null; }   // 固化从默认数据的回填
  pushLang();                     // 语言开关同步给 data.js 的取值函数
  document.documentElement.lang = (langOf('ui') === 'en' ? 'en' : 'zh-CN');
  bind();
  initScrollLock();               // 浮窗打开时锁住主页面滚动（防滚动穿透）
  initFootMore();                 // 窄屏把启用区下方的长说明收成一行
  initBackToTop();
  // 先按 fcanon 修复 bkey 漂移（内置数据增删/重排组后仍能找回正确基线），
  // 再给老存档补 bkey，最后让没动过的组自动跟上新版出厂
  const rpN = repairBkeysByFcanon();
  const bfN = backfillBkeys();
  const syN = syncFactoryUpdates();
  if (rpN || bfN || syN) save();
  renderBatchBar();
  fillRegionFilter();
  renderChars();
  renderPlan();
  renderSubs();
  renderSets();
  renderDataChangelog();
  maybeShowNotice();
  applyI18n();                    // 按当前语言把整页文案过一遍
  refreshStatCounts();            // applyI18n 会重置带 data-en 元素里的计数，这里补回真实值
  startI18nObserver();            // 之后动态插入的内容自动跟着走
  syncTopbarHeight();
  window.addEventListener('resize', syncTopbarHeight);
  window.addEventListener('resize', () => fitNote());   // 备注框高度取决于宽度：窗口尺寸一变就要重算
  window.addEventListener('orientationchange', () => setTimeout(syncTopbarHeight, 120));

  /* 可视区高度 / 起点同步给 CSS（浮窗按它封顶，底部按钮才不会被地址栏挡住）：
     有手机浏览器把地址栏、工具栏做成盖在页面上的浮层——布局视口不跟着缩，100dvh 也测不到，
     整屏浮窗的底部「保存 / 取消」就被压在地址栏下面。这里用 visualViewport 取「真正看得见的
     那块」写进 --vvh（高度）/ --vvt（起点），只在这块确实比布局视口矮时才写；
     没写时 CSS 回落到 100dvh / 原百分比上限，行为与改动前一致。
     双指缩放会让 visualViewport 整体变小，那不是「被挡住」，不接管。 */
  (function syncVisibleHeight() {
    const el = document.documentElement;
    const vv = window.visualViewport;
    if (!vv) return;
    let raf = 0;
    const apply = () => {
      raf = 0;
      if (vv.scale > 1.01 || window.innerHeight - vv.height <= 1) {
        el.style.removeProperty('--vvh');
        el.style.removeProperty('--vvt');
        return;
      }
      el.style.setProperty('--vvh', Math.round(vv.height) + 'px');
      el.style.setProperty('--vvt', Math.round(vv.offsetTop) + 'px');
    };
    const schedule = () => { if (!raf) raf = requestAnimationFrame(apply); };
    vv.addEventListener('resize', schedule);   // 地址栏 / 工具栏伸缩、软键盘弹出
    vv.addEventListener('scroll', schedule);   // 地址栏伸缩时 offsetTop 也跟着变
    window.addEventListener('orientationchange', schedule);
    apply();
  })();
})();
