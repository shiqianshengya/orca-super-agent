import test from 'node:test';import assert from 'node:assert/strict';import{discover}from './gap-tap.mjs';import{historicalSampleMatches}from './audit-gates.mjs';
test('Historical gap evidence rejects prefix-only names, extra passes and inconsistent TAP summaries',()=>{
 const titles=['full first','full second'],tap=['TAP version 13','# Subtest: full first','ok 1 - full first','# Subtest: full second','ok 2 - full second','1..2','# tests 2','# suites 0','# pass 2','# fail 0','# skipped 0','# cancelled 0','# todo 0'].join('\n');
 assert(discover(tap,titles).exact);
 for(const text of [tap+'\nTAP version 13',tap+'\nok - stray',tap+'\n# pass invalid',tap+'\n1..bad',tap.replaceAll('full first','full first extra'),tap.replace('ok 2 - full second','ok 2 - full second # SKIP'),tap.replace('# pass 2','# pass 1'),tap+'\n# pass 2',tap.replace('1..2','ok 3 - unsolicited\n1..3'),tap.replace('# cancelled 0','# cancelled 1'),tap.replace('1..2','1..1'),tap.replace('# suites 0','# suites 1')])assert(!discover(text,titles).exact);
});
test('Historical parameter witness requires original actual, expected and failure detail',()=>{
 const known={expected:'true',actual:'false',detailSHA256:'frozen'};assert(historicalSampleMatches(known,{...known}));for(const p of [{actual:null},{expected:'false'},{detailSHA256:'a different parameter'}])assert(!historicalSampleMatches(known,{...known,...p}));
});
