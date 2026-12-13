/* The run sheet owns presentation only. It cannot create, replace or reserve a winner. */
window.createDirector = function createDirector(api) {
    "use strict";
    const {state,live,getPrizes,showToast,locked} = api;
    const $ = id=>document.getElementById(id);
    const root = $("studio");
    const actions = {
        pending: {present:"本人到场",proxy:"代领",absent:"缺席",waived:"放弃"},
        absent: {present:"到场",proxy:"代领"}, present:{verified:"确认身份",absent:"缺席"},
        proxy:{verified:"核验代领人"}, verified:{claimed:"确认已领取"}, claimed:{}
    };
    const labels = {pending:"待到场",present:"已到场",proxy:"代领",absent:"缺席",verified:"已核验",claimed:"已领",waived:"放弃"};
    let plan=[], cursor=0, cue="", dragIndex, replayTimer, replay=null, rush=false;
    let paused=0, offset=0, port, lastLED="", pressed=false, lastPress=0, lastGamepad=0;
    const storeKey="lottery.director.v5";
    const h = (tag,content,cls) => {
        const n=document.createElement(tag);
        n.textContent=content;
        if (cls) n.className=cls;
        return n;
    };
    const handle = f=>async (...args)=>{
        try { await f(...args); } catch(e){ showToast(e.message,"error",4400); }
    };
    const button=(text,handler)=>{
        const b=h("button",text);
        b.type="button";
        b.onclick=handle(handler);
        return b;
    };
    function save() {
        localStorage.setItem(storeKey,JSON.stringify({plan,start:$("cue-start").value}));
    }
    function restore(data={}) {
        const prizes=getPrizes();
        const ids=new Set(prizes.map(p=>p.id));
        const saved=Array.isArray(data.plan) ? data.plan : [];
        plan=saved.filter(c=>c && (c.pid===null || ids.delete(c.pid))).map(c=>({
            pid:c.pid, title:String(prizes.find(p=>p.id===c.pid)?.name || c.title || "过场").slice(0,100),
            mins:Math.min(180,Math.max(1,Math.floor(Number(c.mins)||3))), copy:String(c.copy || "").slice(0,600)
        }));
        for (const p of prizes) if (ids.has(p.id)) plan.push({pid:p.id,title:p.name,mins:p.isGrand?6:3,
            copy:"接下来揭晓"+p.name+"，共 "+p.totalCount+" 份。请听到名字的伙伴上台领奖。"});
        $("cue-start").value=data.start || "19:00";
        cursor=Math.max(0,plan.findIndex(c=>c.pid===api.current()?.id));
        renderPlan();
    }
    function load() {
        try {restore(JSON.parse(localStorage.getItem(storeKey)||"{}"));} catch {restore();}
    }
    const startMinutes=()=>{const [h,m]=($("cue-start").value||"19:00").split(":").map(Number);return h*60+m;};
    const at=idx=>startMinutes()+plan.slice(0,idx).reduce((t,c)=>t+c.mins,0);
    const hhmm=t=>[Math.trunc(t/60)%24,t%60].map(n=>String(n).padStart(2,"0")).join(":");
    function clock() {
        if (root.hidden) return;
        const date=new Date((paused || Date.now())-offset);
        const delta=date.getHours()*60+date.getMinutes()-at(cursor);
        $("studio-clock").textContent=(paused?"暂停 · ":"")+hhmm(date.getHours()*60+date.getMinutes())+
            " / 预计结束 "+hhmm(at(plan.length)+Math.max(0,delta));
        $("cue-hint").textContent=(delta>0 ? "比计划晚 "+delta+" 分钟"+(delta>=15?"，建议压缩动画。":"。") : "计划 "+hhmm(at(cursor))+" 开始。")+
            " 下段 · "+(plan[cursor+1]?.title || "收尾合影");
    }
    function move(i,j) {
        if (j<0 || j>=plan.length || i===j) return;
        plan.splice(j,0,plan.splice(i,1)[0]);
        cursor=j; save(); renderPlan();
    }
    function renderPlan(){
        const list=$("cue-list");
        list.replaceChildren();
        plan.forEach((c,i)=>{
            const li=document.createElement("li");
            li.draggable=true;
            li.ondragstart=()=>{dragIndex=i;};
            li.ondragover=e=>e.preventDefault();
            li.ondrop=e=>{e.preventDefault();if(Number.isInteger(dragIndex)) move(dragIndex,i);};
            li.ondragend=()=>{dragIndex=null;};
            const p=getPrizes().find(p=>p.id===c.pid);
            const select=button(c.title,()=>{cursor=i;renderPlan();});
            select.setAttribute("aria-pressed",String(cursor===i));
            li.append(h("time",hhmm(at(i))),select,h("span",p?p.count+"/"+p.totalCount:"过场"),
                button("↑",()=>move(i,i-1)),button("↓",()=>move(i,i+1)));
            if (!p) li.append(button("×",()=>{ plan.splice(i,1); cursor=Math.max(0,Math.min(cursor,plan.length-1));save();renderPlan(); }));
            list.append(li);
        });
        $("cue-copy").value=plan[cursor]?.copy || "";
        $("cue-mins").value=plan[cursor]?.mins || 3;
        $("cue-play").textContent=plan[cursor]?.pid==null ? "投放过场" : "切至本奖 · 返回舞台";
        clock();
    }
    function close(){
        root.hidden=true;
        $("monitor-slot").replaceChildren();
        api.setCue();
        $("director-open").focus();
    }
    function stopReplay(){
        clearTimeout(replayTimer);
        replay=null;
        api.broadcast();
    }
    function switchPane(pane) {
        root.querySelectorAll("[data-pane]").forEach(b=>{
            const selected=b.dataset.pane===pane;
            b.setAttribute("aria-pressed",String(selected));
            $("studio-"+b.dataset.pane).hidden=!selected;
        });
        if(pane==="desk") renderDesk();
        if(pane==="run" && !$("monitor-slot").children.length) {
            const screen=document.createElement("iframe");
            screen.title="观众实际画面";screen.src="stage.html?monitor=1";
            $("monitor-slot").append(screen);
        }
    }
    root.querySelectorAll("[data-pane]").forEach(b=>b.onclick=()=>switchPane(b.dataset.pane));
    $("studio-close").onclick=close;
    $("director-open").onclick=()=>{
        root.hidden=false;
        load(); update();
        switchPane(live.book && !live.owns ? "desk":"run");
        $("studio-close").focus();
    };
    root.onkeydown=e=>{if(e.key==="Escape"){e.stopPropagation();close();}};
    $("cue-start").onchange=()=>{save();renderPlan();};
    $("cue-add").onclick=()=>{
        const title=prompt("要显示给观众的过场文字","请欣赏下一个节目")?.trim();
        if(!title) return;
        cursor=Math.min(cursor+1,plan.length);
        plan.splice(cursor,0,{title:title.slice(0,100),mins:5,pid:null,copy:""});
        save();renderPlan();
    };
    $("cue-reset").onclick=()=>{if(confirm("用当前奖项顺序重建节目单？")) {restore();save();}};
    $("cue-copy").oninput=()=>{if(plan[cursor]) {plan[cursor].copy=$("cue-copy").value;save();}};
    $("cue-mins").onchange=()=>{
        if(plan[cursor]) plan[cursor].mins=Math.max(1,Math.min(180,Math.floor(Number($("cue-mins").value)||1)));
        save(); renderPlan();
    };
    $("cue-save").onclick=()=>{save();api.downloadJson(JSON.parse(localStorage.getItem(storeKey)),"节目单.json");};
    $("cue-file").onchange=handle(async e=>{
        const file=e.target.files[0];e.target.value="";
        if(!file) return;
        const data=JSON.parse(await file.text());
        if(!Array.isArray(data.plan)) throw new Error("请选择节目单模板");
        restore(data);save();
    });
    $("cue-next").onclick=()=>{if(cursor<plan.length-1) cursor++;renderPlan();};
    $("cue-skip").onclick=()=>{
        cue="";api.broadcast();
        while(plan[cursor]?.pid===null && cursor<plan.length-1) cursor++;
        renderPlan();
    };
    $("cue-play").onclick=()=>{
        const c=plan[cursor];
        if(!c || paused || locked() || live.blocked) return showToast("当前不可推进节目","warning");
        stopReplay();
        if(c.pid===null){cue=c.title;api.broadcast();return;}
        cue="";
        api.choose(getPrizes().findIndex(p=>p.id===c.pid));
        close();
    };
    $("cue-pause").onclick=()=>{
        if(paused){offset+=Date.now()-paused;paused=0;}
        else paused=Date.now();
        $("cue-pause").textContent=paused?"继续":"暂停";
        clock();
    };
    $("cue-rush").onclick=()=>{
        rush=!rush;
        $("cue-rush").setAttribute("aria-pressed",String(rush));
    };
    setInterval(clock,1000);

    function csv(name,rows) {
        const cell=value=>{
            let s=String(value??"");
            if(/^\s*[=+\-@]/.test(s)) s="'"+s;
            return '"'+s.replace(/"/g,'""')+'"';
        };
        const blob=new Blob(["\uFEFF"+rows.map(row=>row.map(cell).join(",")).join("\r\n")], {type:"text/csv;charset=utf-8"});
        window.Souvenir.download(blob,name+".csv");
    }
    function renderDesk(){
        const filter=$("scan").value.trim().toLowerCase();
        const rows=state.winners;
        const list=$("claim-list");
        list.replaceChildren();
        const claimed=rows.filter(w=>w.status==="claimed").length;
        $("claim-total").textContent=(live.book?"正式":"彩排 · 仅预览")+" · 中奖 "+rows.length+" 席 / 已领 "+claimed+" / 未领 "+(rows.length-claimed);
        $("issue-desk").hidden=!live.owns;
        $("desk-code").hidden=live.owns;
        for(const w of rows) {
            const person=w.winner, code=person.reelCode || window.LotteryBackend.normalizeIdTo8(person.id);
            if (/^[0-9]{8}$/.test(filter) ? code!==filter && person.id!==filter :
                ![person.name,person.id,person.department,code].some(v=>String(v).toLowerCase().includes(filter))) continue;
            const row=h("div","","desk-row");
            const status=w.status||"pending";
            row.append(h("strong",person.name),h("span",person.department || code),h("span",w.prizeName),
                h("span",labels[status]),button("核销码",()=>window.Souvenir.ticket(person,code)),button("纪念卡",()=>window.Souvenir.poster(state,[w])));
            for (const [target,label] of Object.entries(actions[status]||{})) {
                if(!live.book || (!live.owns && (!$("desk-code").value || ["absent","waived"].includes(target)))) continue;
                row.append(button(label,async ()=>{
                    if((["claimed","verified","waived"].includes(target)) && !confirm(person.name+" · "+w.prizeName+" · "+label+"？"))return;
                    const data={roundId:w.drawId,seatIndex:w.seatIndex,statusValue:target};
                    if(live.owns) await api.command("seat",data);
                    else {
                        await live.send("seat",{...data,deskCode:$("desk-code").value.trim()});
                        await api.refresh();
                    }
                }));
            }
            list.append(row);
        }
    }
    $("scan").oninput=renderDesk;
    $("desk-code").oninput=renderDesk;
    $("issue-desk").onclick=handle(async ()=>{
        const reply=await live.request("",{action:"desk",op:"desk",session:live.book.session,control:live.control});
        $("desk-grant").textContent="授权码 "+reply.code+" · 接管或重新生成后失效";
    });
    $("claim-export").onclick=()=>csv("领用清单",[["奖品","工号","姓名","部门","核销码","状态","轮次","席位"],
        ...state.winners.map(w=>[w.prizeName,w.winner.id,w.winner.name,w.winner.department,w.winner.reelCode,labels[w.status],w.drawId,w.seatIndex+1])]);
    $("stock-export").onclick=()=>csv("盘点与异常",[["奖品","总数","未抽","已领","未领","待跟进人员与状态"],
        ...getPrizes().map(p=>{
            const rows=state.winners.filter(w=>w.prizeId===p.id), pending=rows.filter(w=>w.status!=="claimed");
            return [p.name,p.totalCount,p.count,rows.length-pending.length,pending.length,pending.map(w=>w.winner.name+" "+(labels[w.status]||"彩排")).join(" / ")];
        })]);

    $("auto-test").onclick=async ()=>{
        const result=$("test-result");
        result.textContent="正在模拟整场…";
        $("auto-test").disabled=true;
        try {
            const report=await live.request("",{action:"rehearse",config:api.configuration()});
            result.textContent="内存彩排通过 · "+report.rounds+" 轮 / "+report.seats+" 席 / 余 "+report.remaining+" 份 · "+report.checks.join("、");
        } catch(e) { result.textContent="彩排未通过 · "+e.message; }
        finally {$("auto-test").disabled=false;}
    };
    $("audit-check").onclick=handle(async()=>{
        const result=await live.request("",{action:"verify",op:"check",control:live.control});
        $("test-result").textContent=result.valid?"逐轮重放一致，库存和当前记录相符":"复核失败或没有正式场次";
    });
    $("save-show").onclick=()=>$("export-btn").click();
    $("end-show").onclick=handle(async ()=>{
        if(!live.owns || locked()) return showToast("请由主控结束当前轮次后归档","warning");
        const pending=state.winners.filter(w=>w.status!=="claimed").length;
        const left=getPrizes().reduce((sum,p)=>sum+p.count,0);
        if(confirm("还有 "+left+" 份未抽、"+pending+" 席未领取。确认归档并返回彩排？")) await api.command("close");
    });
    $("poster").onclick=handle(()=>window.Souvenir.poster(state,state.winners));
    $("recap").onclick=handle(async()=>{
        $("recap").disabled=true;
        try {await window.Souvenir.movie(state,msg=>$("media-progress").textContent=msg);}
        finally {$("recap").disabled=false;}
    });
    $("replay").onclick=()=>{
        const r=live.book?.rounds.filter(r=>!r.undone && r.isGrand).at(-1);
        if (!r || locked() || !live.owns) return showToast("请先完成正式场压轴开奖","warning");
        cue="";
        clearTimeout(replayTimer);
        replay={phase:"spinning",pace:6,machineCount:r.seats.length,targets:r.winners.map(w=>w.reelCode),
            currentPrize:{name:"回放 · "+r.prizeName,isGrand:true},publicRuleSummary:"已开奖 · 仅重播"};
        api.broadcast();
        replayTimer=setTimeout(()=>{
            replay={...replay,phase:"awarding",seats:r.winners.map(w=>({displayName:w.name,code:w.reelCode}))};
            api.broadcast();
        },6200);
        $("media-progress").textContent="回放已投至观众屏，可随时结束";
    };
    $("stop-replay").onclick=stopReplay;

    function trigger() {
        if(!root.hidden || live.blocked || state.blackout || state.currentPage || state.phase==="awarding" ||
            paused || replay || cue || performance.now()-lastPress<600 ||
            document.querySelector(".sidebar.open, .confirm-modal:not([hidden]), .onboarding-overlay:not([hidden]), .about-modal:not([hidden])")) return;
        lastPress=performance.now(); api.play();
    }
    async function light(){
        const value=live.blocked || state.blackout ? "LOCK" : state.phase==="awarding" ? "WIN" :
            state.phase==="spinning" ? "SPIN" : "READY";
        if(!port?.writable || port.writable.locked || lastLED===value) return;
        const writer=port.writable.getWriter();
        try{await writer.write(new TextEncoder().encode(value+"\n"));lastLED=value;}
        catch {lastLED="";} finally {writer.releaseLock();}
    }
    $("serial-open").onclick=handle(async ()=>{
        if(!navigator.serial) throw new Error("浏览器未提供串口，可用 USB 键盘拉杆或手柄");
        if(port) return;
        port=await navigator.serial.requestPort();
        try{
            await port.open({baudRate:115200});
            $("serial-open").textContent="已连接 · 拉杆";
            await light();
            const reader=port.readable.getReader();
            const decoder=new TextDecoder();
            let line="";
            try{
                while(true){
                    const {value,done}=await reader.read();
                    if(done)break;
                    line+=decoder.decode(value,{stream:true});
                    const messages=line.split(/\r?\n/);
                    line=messages.pop().slice(-64);
                    for(const m of messages) {
                        if(m==="UP") pressed=false;
                        if(m==="DOWN" && !pressed){pressed=true;trigger();}
                    }
                }
            } finally {reader.releaseLock();}
        } finally {
            await port.close().catch(()=>{});
            port=null;pressed=false;lastLED="";
            $("serial-open").textContent="重新连接拉杆";
        }
    });
    setInterval(()=>{
        if(!$("gamepad-enable").checked || !navigator.getGamepads || document.hidden)return;
        const down=Array.from(navigator.getGamepads()).some(p=>p?.buttons[0]?.pressed);
        if(down && !lastGamepad) trigger();
        lastGamepad=down;
    },60);
    function update(){
        light();
        if(root.hidden) return;
        if(!$("studio-desk").hidden) renderDesk();
        $("end-show").disabled=!live.owns || locked();
        $("studio-digest").textContent=live.book ? "规则 "+live.book.fingerprint+"  ·  封存承诺 "+live.book.commitment+"  ·  当前记录 "+live.book.head : "彩排 · 无正式记录";
    }
    load();
    return {update,get order(){
        const ids=getPrizes().map(p=>p.id);
        const list=plan.map(c=>c.pid).filter(pid=>ids.includes(pid));
        return [...new Set([...list,...ids])];
    },get open(){return !root.hidden;},get cue(){return cue;},get rush(){return rush;},
        get replay(){return replay;},get paused(){return !!paused;}};
};
