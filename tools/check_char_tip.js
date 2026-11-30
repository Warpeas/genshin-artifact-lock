// Focused checks for the character detail popup on the plan page.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'app.js'), 'utf8');
const statusStart = app.indexOf('function subStatusOf(');
const statusEnd = app.indexOf('\n/* 按「分组」', statusStart);
const tipStart = app.indexOf('function charTipData(');
const tipEnd = app.indexOf('\n/* 收起弹窗 */', tipStart);
assert(statusStart >= 0 && statusEnd > statusStart && tipStart >= 0 && tipEnd > tipStart);

const ctx = vm.createContext({});
vm.runInContext(`
const role = {
  name: 'A', mains: { sands: [{stat: 'atk'}] },
  subList: [
    {id: 'cr'}, {id: 'cd', req: true}, {id: 'atk'},
    {id: 'em', opt: true}, {id: 'er'}, {id: 'hp'},
  ],
  req: ['cd'],
};
const plans = [
  {key: 'other', chars: ['A'], _group: [{name: 'A', subList: [{id: 'other'}], req: []}]},
  {key: 'selected', chars: ['A', 'B'], _group: [role, {name: 'B', subList: [{id: 'def'}], req: []}]},
  {key: 'empty', chars: ['C'], _group: [{name: 'C', subList: [], req: []}]},
];
const SLOTS = [{id:'flower'}, {id:'plume'}, {id:'sands'}, {id:'goblet'}, {id:'circlet'}];
const statIdOf = x => typeof x === 'object' ? (x.id != null ? x.id : x.stat) : x;
const computePlan = () => new Map([['set', {users: new Map()}]]);
const planAltChecked = () => true;
const candsOfSet = () => plans;
const planColorGroups = () => [{names: ['A'], color: 'blue', minor: 'atk, em'}];
const fixedMainLabel = id => id;
const mainStatName = (slot, id) => id;
const slotName = id => id;
const subStatName = id => id;
const pieceNeedOf = () => 'four';
const charName = name => name;
const t = s => s;
const esc = s => String(s);
${app.slice(statusStart, statusEnd)}
${app.slice(tipStart, tipEnd)}
`, ctx);

const data = vm.runInContext("charTipData('set', 'A', 'selected')", ctx);
assert.deepEqual(Array.from(data.subs, s => s.name), ['cr', 'cd', 'atk', 'em', 'er', 'hp']);
assert.deepEqual(Array.from(data.subs, s => s.status), ['need', 'req', 'need', 'opt', 'need', 'need']);
const html = ctx.charTipHTML(data);
assert(html.includes('★cd') && html.includes('◇em'));
assert(!html.includes('次要属性偏好') && !html.includes('>def</span>'));
assert.equal(vm.runInContext("charTipData('set', 'C', 'empty').subs.length", ctx), 0);
assert(ctx.charTipHTML(vm.runInContext("charTipData('set', 'C', 'empty')", ctx)).includes('不限'));
console.log('PASS: character details show only the selected build’s complete substat preferences.');
