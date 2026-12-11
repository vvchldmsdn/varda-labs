import assert from 'node:assert/strict';
import { it } from 'node:test';
import { researchAllocation } from '../src/lib/cairn-v2/research-allocation.ts';

it('groups the same listing across accounts and retains explicit zero and missing targets', () => {
  const row = {key:'first', name:'Alpha', ticker:'AAA', market:'us', account:'first', nativeCurrency:'USD', weight:30, target:null, gold:false};
  const positions = [row,
    {...row, key:'second', account:'second', weight:20, target:0},
    {...row, key:'gold', name:'금현물', ticker:'', market:'korea', gold:true, weight:25},
    {...row, key:'missing-market', market:null, account:null, weight:15},
    {...row, key:'krw', name:'Beta', ticker:'BBB', market:'korea', nativeCurrency:'KRW', weight:10},
    {...row, key:'missing-value', weight:null, target:70}];
  const result = researchAllocation(positions);
  assert.deepEqual(result.top.map(item => item.share), [50, 25, 15]);
  assert.equal(result.remainder, 10);
  const partial = researchAllocation(positions, false);
  assert.deepEqual(partial.top, result.top);
  assert.deepEqual(partial.differences, []);
  assert.equal(result.topShare, 90);
  assert.deepEqual(result.markets.map(item => item.key), ['overseas','gold','unknown','domestic']);
  assert.deepEqual(result.differences.map(item => [item.key, item.target, item.difference]), [['second',0,20]]);
  assert.deepEqual(researchAllocation([...positions].reverse()), result);
});

it('has no invented allocation for unvalued positions', () => {
  assert.deepEqual(researchAllocation([]), {top:[],topShare:0,remainder:0,markets:[],differences:[]});
});
