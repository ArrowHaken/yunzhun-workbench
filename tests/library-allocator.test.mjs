import test from 'node:test';
import assert from 'node:assert/strict';
import {libraryAllocator,labRules} from '../demo/lab-rules.mjs';
import {planRuns} from '../demo/run-plan.mjs';

test('20261010 编号规则第 7（15）条：10X Flex 固定为 Fix 加流水号',()=>{
  const state={seq:{seqno:260000},LIBRARIES:[],LD:{}};
  const assign=libraryAllocator(state);
  for(const id of ['Q04-A','Q04-B'])assign({kittype:'10X Flex'},id,'lib-'+id);
  assert.deepEqual(state.LIBRARIES.map(l=>l.no),['Fix260001','Fix260002']);
});

test('每条规则按执行行共用流水，所有前后缀与表单定义一致，未知服务不占号',()=>{
  const state={seq:{seqno:260000},LIBRARIES:[],LD:{}};
  const assign=libraryAllocator(state);
  assign({kittype:'未登记业务'},'unknown','not-issued');
  assert.equal(state.LIBRARIES.length,0);
  let last=260000;
  for(const [kittype,rule] of labRules().rules){
    const sid='s'+(++last);
    assign({kittype},sid,'lib-'+sid);
    assert.deepEqual(state.LIBRARIES.filter(l=>l.sid===sid).map(l=>l.no),
      rule.pre.map((prefix,i)=>prefix+last+(rule.suf?.[i]||'')),kittype);
  }
  assert.equal(state.seq.seqno,last);
  assert.equal(Object.keys(state.LD).length,state.LIBRARIES.length);
  assert.equal(new Set(state.LIBRARIES.map(l=>l.no)).size,state.LIBRARIES.length);
});

test('发计划时跳过零次行、避开撤销记录；重发及更正不重编已有编号',()=>{
  const state={rev:0,ORD:{o:{order:{kittype:'10X 3端 v4（GEMX）+表面蛋白'}}},
    SAMPLES:['a','b'].map(id=>({id,name:id,oid:'o',st:{}})),D:{a:{},b:{}},
    sampleLists:{o:{removed:{x:{libraries:[{lib:{no:'MA260050G'}}]}}}},
    LIBRARIES:[],LD:{},LOADPLAN:[]};
  const send=(from,a,b)=>planRuns(from,{id:'o',no:'PO-LOCAL'},['a','b'].map((name,i)=>({name,execCount:[a,b][i]})),
    from.LOADPLAN[0],{name:'销售'}).next;
  const first=send(state,1,0);
  assert.deepEqual(first.LIBRARIES.map(l=>l.no),['HX260051','PHX260051']);
  assert.ok(first.LIBRARIES.every(l=>l.sid==='a'));
  assert.deepEqual(send(first,1,0).LIBRARIES,first.LIBRARIES);
  const next=send(first,2,1);
  assert.deepEqual(next.LIBRARIES.slice(0,2),first.LIBRARIES);
  assert.deepEqual(next.LIBRARIES.slice(2).map(l=>l.no),['HX260052','PHX260052','HX260053','PHX260053']);
  assert.equal(state.LIBRARIES.length,0);
});
