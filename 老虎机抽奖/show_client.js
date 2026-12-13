/* A tab never proposes live winners. A lost response is reconciled by operation ID. */
(() => {
    "use strict";
    const id = () => Array.from(crypto.getRandomValues(new Uint32Array(4)), x => x.toString(16).padStart(8,"0")).join("");
    const key = "v5.console";
    // An opener's sessionStorage may be cloned. Reuse the identity only for reloads.
    const control = (performance.getEntriesByType("navigation")[0]?.type === "reload" &&
        sessionStorage.getItem(key)) || id();
    sessionStorage.setItem(key,control);
    let book = null, busy = false, uncertain = false, ready = false;
    async function request(path, payload) {
        const response = await fetch("./api/show" + path, {
            method: payload ? "POST" : "GET", cache:"no-store",
            headers: {"Content-Type":"application/json","X-Control-Role":"console","X-Console":control,
                ...(book ? {"X-Show-Session":book.session} : {})},
            body: payload && JSON.stringify(payload), signal: AbortSignal.timeout(15000)
        });
        const data = await response.json();
        if (!response.ok) {
            const err = new Error(data.error || "服务异常");
            err.status = response.status;
            throw err;
        }
        return data;
    }
    function accept(result) {
        book = result?.exists ? result : null;
        uncertain = false;
        ready = true;
        return book;
    }
    async function send(action, fields={}) {
        if (busy || uncertain) throw new Error("正在核对本轮，请稍候");
        busy = true;
        const command = {action, control, op:id(), rev:book?.rev, session:book?.session, ...fields};
        try {
            try {
                return accept(await request("",command));
            } catch (error) {
                if (error.status < 500) {
                    if (error.status === 409) uncertain = true;
                    throw error;
                }
                // Same command, same op, same revision, even if the first write succeeded.
                uncertain = true;
                return accept(await request("",command));
            }
        } catch (error) {
            if (uncertain) throw new Error("正在核对本轮 · " + error.message);
            throw error;
        } finally { busy = false; }
    }
    async function sync(force=false) {
        if (busy) return false;
        const previous = book;
        if (!force && !uncertain && ready) {
            const status = await request("/status");
            if (busy || previous !== book || (status.session === book?.session && status.rev === book?.rev)) return false;
        }
        const result = await request("");
        if (busy || previous !== book) return false;
        accept(result);
        return true;
    }
    window.ShowClient = {
        control, send, sync, request, get book(){return book;}, get busy(){return busy;},
        get blocked(){return uncertain || busy || !!book && !book.isOwner;},
        get uncertain(){return uncertain;}, get owns(){return !!book && book.isOwner;},
        get ready(){return ready;}
    };
})();
