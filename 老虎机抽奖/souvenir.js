/* Local-only exports. No participant photo, raw ID or phone enters a public card. */
window.Souvenir = (() => {
    const gold="#f2cd83";
    function download(blob,name) {
        if(!blob?.size) throw new Error("导出内容为空");
        const a=document.createElement("a");
        a.href=URL.createObjectURL(blob);
        a.download=name;
        a.click();
        setTimeout(()=>URL.revokeObjectURL(a.href),60000);
    }
    function surface(width,height) {
        const canvas=document.createElement("canvas");
        canvas.width=width;
        canvas.height=height;
        return canvas.getContext("2d");
    }
    function text(ctx,s,y,size,color=gold) {
        ctx.font="700 "+size+"px system-ui, sans-serif";
        ctx.textAlign="center";
        ctx.fillStyle=color;
        ctx.fillText(s,ctx.canvas.width/2,y,ctx.canvas.width-160);
    }
    function backdrop(ctx,title,shift=0){
        const {width,height}=ctx.canvas;
        const g=ctx.createLinearGradient(0,0,width,height);
        g.addColorStop(0,"#27191c");g.addColorStop(.5,"#5b1921");g.addColorStop(1,"#1d1018");
        ctx.fillStyle=g;ctx.fillRect(0,0,width,height);
        ctx.strokeStyle="#ca985b";ctx.lineWidth=2;
        ctx.strokeRect(28,28,width-56,height-56);
        for(let i=1;i<=44;i++){
            const x=(i*227)%width, y=(height*i*.618+shift*120)%height;
            ctx.fillStyle="rgba(244,205,139,.3)";ctx.beginPath();ctx.arc(x,y,i%4+1,0,Math.PI*2);ctx.fill();
        }
        text(ctx,title,125,44);
    }
    function heading(state){return (state.mode==="rehearsal"?"彩排 · ":"")+state.customTitle;}
    async function poster(state,rows) {
        if(!rows.length) throw new Error("请先完成开奖");
        const single=rows.length===1;
        for(let first=0;first<rows.length;first+=60){
            const page=rows.slice(first,first+60);
            const ctx=surface(1080,single?1200:340+page.length*156);
            backdrop(ctx,heading(state));
            text(ctx,single?"幸 运 纪 念":"荣 誉 榜",single?324:215,58);
            page.forEach((r,i)=>{
                const y=single?620:330+156*i;
                text(ctx,r.winner.name,y,single?152:58,"#fff9ee");
                text(ctx,r.prizeName,y+(single?168:56),single?56:36);
            });
            text(ctx,single?"CONGRATULATIONS":"CONGRATULATIONS    /    "+(1+first/60),ctx.canvas.height-68,26);
            const blob=await new Promise(resolve=>ctx.canvas.toBlob(resolve));
            download(blob,(single?"幸运纪念":"中奖榜-"+(1+first/60))+".png");
        }
    }
    async function movie(state,status) {
        const rows=state.winners.slice();
        if(!rows.length)throw new Error("请先完成开奖");
        const ctx=surface(1280,720);
        const type=["video/webm;codecs=vp9","video/webm","video/mp4"].find(t=>window.MediaRecorder?.isTypeSupported(t));
        if(!type || !ctx.canvas.captureStream)throw new Error("此浏览器无法录制视频，可导出长图");
        const stream=ctx.canvas.captureStream(25);
        const recorder=new MediaRecorder(stream,{mimeType:type,videoBitsPerSecond:3500000});
        const chunks=[];
        const result=new Promise((resolve,reject)=>{
            recorder.ondataavailable=e=>{ if(e.data.size) chunks.push(e.data); };
            recorder.onerror=e=>reject(e.error);
            recorder.onstop=()=>resolve(new Blob(chunks,{type}));
        });
        const slides=[];
        for(let i=0;i<rows.length;){
            const group=[rows[i++]];
            while(i<rows.length && group.length<5 && rows[i].drawId===group[0].drawId) group.push(rows[i++]);
            slides.push(group);
        }
        try {
            recorder.start();
            for(let i=0;i<slides.length;i++){
                status("正在录制无声回顾 "+(i+1)+" / "+slides.length+" · 请保持页面可见");
                const start=performance.now();
                await new Promise(resolve=>{
                    function frame(now){
                        const t=Math.max(0,(now-start)/2600);
                        const group=slides[i];
                        backdrop(ctx,heading(state),i+t);
                        ctx.save();
                        ctx.globalAlpha=Math.max(0,Math.min(1,t*6,(1-t)*6));
                        text(ctx,group[0].prizeName,280,68);
                        const names=group.map(r=>r.winner.name);
                        text(ctx,names.slice(0,3).join("   "),460,group.length===1?132:82,"#fff");
                        if(group.length>3)text(ctx,names.slice(3).join("   "),566,82,"#fff");
                        ctx.restore();
                        text(ctx,"CONGRATULATIONS   /   "+(i+1),645,24);
                        if(t>=1)resolve();else requestAnimationFrame(frame);
                    }
                    requestAnimationFrame(frame);
                });
            }
            recorder.stop();
            download(await result,"年会回顾."+(type.includes("mp4")?"mp4":"webm"));
            status("回顾视频已生成 · "+slides.length+" 段");
        } finally {stream.getTracks().forEach(t=>t.stop());}
    }
    async function ticket(person,code) {
        // Numeric Code 39. The reader sends the eight digits as keyboard input.
        const patterns=["nnnwwnwnn","wnnwnnnnw","nnwwnnnnw","wnwwnnnnn","nnnwwnnnw",
            "wnnwwnnnn","nnwwwnnnn","nnnwnnwnw","wnnwnnwnn","nnwwnnwnn"];
        const ctx=surface(1080,488);
        ctx.fillStyle="#fff";ctx.fillRect(0,0,1080,488);
        text(ctx,person.name+" · 领奖核验",80,38,"#141414");
        let x=63;
        for(const c of "*"+code+"*"){
            const pattern=c==="*"?"nwnnwnwnn":patterns[Number(c)];
            for(let i=0;i<pattern.length;i++){
                const width=pattern[i]==="w"?18:6;
                if(i%2===0)ctx.fillRect(x,128,width,190);
                x+=width;
            }
            x+=6;
        }
        text(ctx,code,402,54,"#141414");
        const blob=await new Promise(resolve=>ctx.canvas.toBlob(resolve));
        download(blob,"领奖核验-"+code+".png");
    }
    return {download,poster,movie,ticket};
})();
