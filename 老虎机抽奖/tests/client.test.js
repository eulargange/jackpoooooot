// node --test tests/client.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
global.window = {crypto:globalThis.crypto};
require("../api_client.js");
const api = window.LotteryBackend;

test("numeric and alphanumeric codes match the server",()=>{
    assert.equal(api.normalizeIdTo8("123"),"00000123");
    assert.equal(api.normalizeIdTo8("EMP00020"),"27172578");
    assert.match(api.normalizeIdTo8("研发00008"),/^[0-9]{8}$/);
    const input="工号,姓名\n1,员工\n0001,另一位\n,缺工号\nEMP00020,姓名\nEMP00020,重复\n\n";
    const p=api.parseTextRoster(input);
    assert.equal(p.participants.length,2);
    assert.deepEqual(p.invalidRows,[4]);
    assert.deepEqual(p.collisions.map(c=>c.type),["reel-collision","dup-id"]);
});

test("real offline XLSX round trip keeps the string ID and masks the phone",()=>{
    const x=require("../vendor/xlsx.full.min.js");
    const sheet=x.utils.aoa_to_sheet([["姓名","部门","工号","手机","人员分组"],["测试","部门A","000034","13800000000",2]]);
    const book=x.utils.book_new();
    x.utils.book_append_sheet(book,sheet,"测试");
    const data=x.write(book,{bookType:"xlsx",type:"array"});
    const p=api.parseExcelBuffer(data,x,"test.xlsx").participants[0];
    assert.deepEqual(p,{name:"测试",department:"部门A",id:"000034",phoneMasked:"138****0000",group:2,reelCode:"00000034"});
});

test("v2 remaining counts convert once even after refresh and a renamed prize",()=>{
    const data=api.generateSampleParticipants(10);
    const backup={state:{participants:data.slice(2),prizes:[{id:1,name:"新版",count:3}],
        winners:[{prizeId:1,prizeName:"旧版",winner:data[0]},{prizeName:"新版",winner:data[1]}]},prizes:[{id:1,count:5}]};
    const snap=api.upgradeSnapshot(api.upgradeSnapshot(backup));
    assert.equal(snap.participants.length,10);
    assert.equal(snap.prizes[0].totalCount,5);
    assert.equal(snap.prizes[0].count,3);
    const afterUndo=api.reconcilePrizes(snap.prizes,[]).prizes;
    assert.equal(afterUndo[0].count,5);
    assert.deepEqual(api.upgradeSnapshot({participants:[],prizes:[]}).prizes,[]);
    assert.throws(()=>api.upgradeSnapshot({participants:data,prizes:[],winners:backup.state.winners}));
});

test("a replacement excludes the previous winner until that draw is undone",()=>{
    const people=api.generateSampleParticipants(3);
    const rounds=[{seats:[{redrawHistory:[{previousWinner:people[0]}]}]}];
    const records=[{winner:people[1]}];
    assert.deepEqual(api.computeEligiblePool(people,{},records,false,rounds).pool,people.slice(2));
    assert.deepEqual(api.computeEligiblePool(people,{},records,true,rounds).pool,people.slice(1));
    rounds[0].undone=true;
    assert.deepEqual(api.computeEligiblePool(people,{},[],false,rounds).pool,people);
});

test("same names use whole roster, and pool excludes matched IDs and groups",()=>{
    const p=api.parseTextRoster("工号,姓名,部门,人员分组\nX,同名,甲,A\nY,同名,乙,B\nZ,他人,丙,C").participants;
    assert.equal(api.formatWinnerDisplay(p[0],p).subtitle,"甲");
    const e=api.computeEligiblePool(p,{excludedGroups:["C"],excludedIds:["Y"]},[{winner:p[0]}],false);
    assert.deepEqual(e,{pool:[],excludedById:1,excludedByWon:1,excludedByGroup:1});
});
