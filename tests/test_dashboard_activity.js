/* SPDX-License-Identifier: AGPL-3.0-only */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const scope = {window:{}};
vm.runInNewContext(fs.readFileSync(require('node:path').join(__dirname,'../payload/web/activity.js'),'utf8'), scope);
const A = scope.window.KinboActivity;
const translation={taskId:'1',fileName:'Lending & risk.pdf',startTime:'2026-01-01T12:30:00Z',
  endTime:'2026-01-01T12:40:00Z',service:'deepseek',status:'success',outputDir:'private',
  config:{backend:'api',apiKey:'private',modelName:'deepseek-flash',services:['术语提取 · DeepSeek']},
  error:'private',filePaths:['private'],fileList:['Lending & risk.LR_dual.pdf']};
const stored=A.stored(translation);
assert.doesNotMatch(JSON.stringify(stored),/private/);
const [saved]=A.collect([stored],[],[],[]);
assert.equal(saved.model,'deepseek-flash');
assert.equal(saved.backend,'api');
assert.equal(A.duration(saved),'10 分 0 秒');
assert.equal(A.description(saved).join(' '),'DeepSeek · API deepseek-flash');
assert.equal(A.description({backend:'api',provider:'OpenAI 兼容 API'})[0],'OpenAI 兼容 API');
const records=A.collect([stored],[{...translation,active:true,progress:12}],
  [{id:'r',filename:'旧文.pdf',created:'2026-02-01T10:00:00Z',state:'partial',backend:'api',
    model:'reader',webResearch:{protocol:'deepseek',model:'not-a-search-model',sourceCount:4}}],
  [{key:'c',state:'completed',created:'2026-01-30T07:18:00Z',backend:'codex',model:'model-a'}]);
assert.equal(records.length,3);
assert.equal(records[0].retrieval,'DeepSeek 搜索工具');
assert.equal(records[0].sources,4);
assert.equal(A.matches(records[0],'attention'),true);
assert.equal(A.matchesText(records[0],'深度阅读'),true);
assert.equal(A.matchesText(records[0],'not-a-search-model'),false);
assert.equal(A.matchesText(records[0],'DEEPSEEK'),true);
assert.equal(A.sort(records,'running')[0].progress,12);
assert.equal(A.matchesText(records[0],'进行中'),true);
assert.equal(A.attention({state:'completed',noteState:'error'}),true);
assert.equal(A.fileType('x.ZH-CN.LR_dual.pdf').value,'dual');
assert.equal(A.fileType('x.crop-compare.pdf').value,'cut');
assert.equal(A.fileType('x.Y.mono-cut.pdf').value,'cut');
assert.equal(A.fileType('风险-家庭.pdf').value,'origin');
assert.equal(A.tokens(), '未提供');
assert.equal(A.tokens({prompt_tokens:0,completion_tokens:0},false), '未提供');
assert.equal(A.tokens({prompt_tokens:0,completion_tokens:0}), '输入 0 · 输出 0');
assert.match(A.tokens({completion_tokens:3}), /输入 未提供/);
const usage={prompt_tokens:320,completion_tokens:20,reasoning_tokens:9};
const summary=A.usageSummary([{kind:'translation',usage},{kind:'reading',usage,searchCalls:1,searchUsage:usage},
  {kind:'chat',usage:{}},{kind:'reading',calls:0,searchCalls:1,searchComplete:false,searchUsage:usage}]);
assert.deepEqual({...summary},{reported:2,total:4,input:640,output:40});
const turns=A.collect([],[],[],[{key:'partial',usage,usageComplete:false},{key:'full',usage,usageComplete:true},
  {key:'negative',usage:{prompt_tokens:5,completion_tokens:-2}}]);
assert.deepEqual({...A.usageSummary(turns)},{reported:1,total:3,input:320,output:20});
console.log('Dashboard history, source attribution, search, file types and usage scopes passed');
