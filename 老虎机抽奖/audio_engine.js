(function (window) {
    "use strict";

    /**
     * LotteryAudioEngine v5.0
     * - Web Audio API 混音与 DynamicsCompressorNode 峰值限制（压缩混音）
     * - 独立 BGM 轨道 + 鸭子效应（揭晓自动压低 / 主持讲话键按压或切换压低）
     * - 并发回弹合并（80ms 窗口内五行同时落锁仅触发一次）
     * - 三段式悬念（开转 -> 持续 -> 末两位紧张棘轮 + 落锁前一拍短静默）
     * - 纯 Web Audio 合成机械棘轮与落锁声兜底（缺失 mp3 也不哑火）
     */
    class LotteryAudioEngine {
        constructor() {
            this.ctx = null;
            this.masterGain = null;
            this.limiter = null;
            this.bgmGain = null;
            this.bgmSourceNode = null;
            this.bgmElement = null;
            this.bgmObjectUrl = null;
            this.bgmPlaying = false;
            this.bgmDuckedByReveal = false;
            this.bgmDuckedByTalk = false;

            this.lastReboundAt = 0;
            this.REBOUND_COALESCE_MS = 85;
            this.fadeTimer = null;

            this.config = {
                masterEnabled: true,
                synthFallback: true,
                bgmEnabled: false,
                bgmVolume: 0.38,
                bgmDuckLevel: 0.14,
                enabled: { lever: true, spin: true, rebound: true, win: true },
                volume: { lever: 1.0, spin: 0.6, rebound: 0.8, win: 1.0 }
            };

            this.elements = {
                lever: this._createAudio("wav/拉杆声.mp3", false),
                spin: this._createAudio("wav/抽奖转盘声.mp3", true),
                rebound: this._createAudio("wav/回弹声.mp3", false),
                win: this._createAudio("wav/中奖音效.mp3", false)
            };
            this.loadFailed = { lever: false, spin: false, rebound: false, win: false };
            Object.entries(this.elements).forEach(([k, el]) => {
                el.addEventListener("error", () => {
                    this.loadFailed[k] = true;
                });
            });
        }

        _createAudio(src, loop) {
            const a = new Audio(src);
            a.loop = !!loop;
            a.preload = "auto";
            return a;
        }

        ensureContext() {
            if (!this.ctx) {
                const AudioCtx = window.AudioContext || window.webkitAudioContext;
                if (!AudioCtx) return null;
                this.ctx = new AudioCtx();
                // 峰值限制器：防止 5 行落锁或大音量组合削波（阈值 -1.5 dBFS）
                this.limiter = this.ctx.createDynamicsCompressor();
                this.limiter.threshold.setValueAtTime(-1.5, this.ctx.currentTime);
                this.limiter.knee.setValueAtTime(6, this.ctx.currentTime);
                this.limiter.ratio.setValueAtTime(12, this.ctx.currentTime);
                this.limiter.attack.setValueAtTime(0.002, this.ctx.currentTime);
                this.limiter.release.setValueAtTime(0.12, this.ctx.currentTime);

                this.masterGain = this.ctx.createGain();
                this.masterGain.gain.setValueAtTime(0.89, this.ctx.currentTime); // ~ -1 dBFS ceiling
                this.masterGain.connect(this.limiter);
                const ceiling = this.ctx.createWaveShaper();
                ceiling.curve = Float32Array.from({length:1025},(_,i)=>Math.max(-.89,Math.min(.89,(i-512)/512)));
                this.limiter.connect(ceiling);
                ceiling.connect(this.ctx.destination);
                for (const element of Object.values(this.elements)) {
                    this.ctx.createMediaElementSource(element).connect(this.masterGain);
                }

                this.bgmGain = this.ctx.createGain();
                this.bgmGain.gain.setValueAtTime(this.config.bgmVolume, this.ctx.currentTime);
                this.bgmGain.connect(this.masterGain);
            }
            if (this.ctx.state === "suspended") {
                this.ctx.resume().catch(() => {});
            }
            return this.ctx;
        }

        updateConfig(partial) {
            if (!partial || typeof partial !== "object") return;
            if (typeof partial.masterEnabled === "boolean") this.config.masterEnabled = partial.masterEnabled;
            if (typeof partial.synthFallback === "boolean") this.config.synthFallback = partial.synthFallback;
            if (typeof partial.bgmEnabled === "boolean") this.config.bgmEnabled = partial.bgmEnabled;
            if (Number.isFinite(partial.bgmVolume)) this.config.bgmVolume = Math.max(0, Math.min(1, partial.bgmVolume));
            if (Number.isFinite(partial.bgmDuckLevel)) this.config.bgmDuckLevel = Math.max(0, Math.min(0.6, partial.bgmDuckLevel));
            if (partial.enabled) {
                Object.assign(this.config.enabled, partial.enabled);
            }
            if (partial.volume) {
                Object.assign(this.config.volume, partial.volume);
            }
            this._applyElementVolumes();
            this._syncBgmGain(0.18);
            if (!this.config.masterEnabled) {
                this.stopSpin(true);
                this.pauseBgm();
            } else if (this.config.bgmEnabled && this.bgmElement) {
                this.playBgm();
            } else if (!this.config.bgmEnabled) {
                this.pauseBgm();
            }
        }

        _applyElementVolumes() {
            const ceiling = 0.89;
            Object.keys(this.elements).forEach((k) => {
                this.elements[k].volume = Math.max(0, Math.min(ceiling, (this.config.volume[k] ?? 0.8) * ceiling));
            });
        }

        canPlay(channel) {
            return !!this.config.masterEnabled && !!this.config.enabled[channel];
        }

        // ====== BGM 独立轨道与鸭子效应 ======
        loadBgmFile(file) {
            if (!file) return false;
            this.ensureContext();
            if (this.bgmObjectUrl) {
                URL.revokeObjectURL(this.bgmObjectUrl);
                this.bgmObjectUrl = null;
            }
            if (this.bgmElement) {
                this.bgmElement.pause();
            }
            this.bgmObjectUrl = URL.createObjectURL(file);
            this.bgmElement = new Audio(this.bgmObjectUrl);
            this.bgmElement.loop = true;
            this.bgmElement.crossOrigin = "anonymous";
            if (this.ctx && this.bgmGain) {
                try {
                    this.bgmSourceNode = this.ctx.createMediaElementSource(this.bgmElement);
                    this.bgmSourceNode.connect(this.bgmGain);
                } catch {
                    this.bgmElement.volume = this.config.bgmVolume;
                }
            }
            this.config.bgmEnabled = true;
            this.playBgm();
            return true;
        }

        playBgm() {
            if (!this.config.masterEnabled || !this.config.bgmEnabled || !this.bgmElement) return;
            this.ensureContext();
            this._syncBgmGain(0.35);
            this.bgmElement.play().then(() => {
                this.bgmPlaying = true;
            }).catch(() => {});
        }

        pauseBgm() {
            if (this.bgmElement) {
                this.bgmElement.pause();
            }
            this.bgmPlaying = false;
        }

        setTalkDuck(active) {
            this.bgmDuckedByTalk = !!active;
            this._syncBgmGain(0.16);
        }

        setRevealDuck(active) {
            this.bgmDuckedByReveal = !!active;
            this._syncBgmGain(active ? 0.14 : 0.65);
        }

        _syncBgmGain(rampSec = 0.2) {
            const target = (this.bgmDuckedByTalk || this.bgmDuckedByReveal)
                ? this.config.bgmVolume * this.config.bgmDuckLevel
                : this.config.bgmVolume;
            if (this.ctx && this.bgmGain) {
                const now = this.ctx.currentTime;
                this.bgmGain.gain.cancelScheduledValues(now);
                this.bgmGain.gain.setTargetAtTime(Math.max(0.0001, target), now, Math.max(0.03, rampSec / 3));
            } else if (this.bgmElement) {
                this.bgmElement.volume = Math.max(0, Math.min(1, target));
            }
        }

        // ====== Web Audio 合成机械棘轮与落锁兜底 ======
        playSynthRatchet(pitchHz = 620, volume = 0.26) {
            if (!this.config.masterEnabled || !this.config.synthFallback) return;
            const ctx = this.ensureContext();
            if (!ctx || !this.masterGain) return;
            const now = ctx.currentTime;
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = "triangle";
            osc.frequency.setValueAtTime(pitchHz, now);
            osc.frequency.exponentialRampToValueAtTime(pitchHz * 0.45, now + 0.045);

            gain.gain.setValueAtTime(Math.max(0.001, volume * 0.45), now);
            gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.055);

            osc.connect(gain);
            gain.connect(this.masterGain);
            osc.start(now);
            osc.stop(now + 0.06);
        }

        playSynthLock(isFinal = false, volume = 0.42) {
            if (!this.config.masterEnabled || !this.config.synthFallback) return;
            const ctx = this.ensureContext();
            if (!ctx || !this.masterGain) return;
            const now = ctx.currentTime;
            const freqs = isFinal ? [523.25, 659.25, 783.99] : [440];
            freqs.forEach((f, idx) => {
                const osc = ctx.createOscillator();
                const gain = ctx.createGain();
                osc.type = isFinal ? "sine" : "triangle";
                const t0 = now + idx * 0.035;
                osc.frequency.setValueAtTime(f, t0);
                gain.gain.setValueAtTime(Math.max(0.001, volume * (isFinal ? 0.35 : 0.4)), t0);
                gain.gain.exponentialRampToValueAtTime(0.0008, t0 + (isFinal ? 0.35 : 0.11));
                osc.connect(gain);
                gain.connect(this.masterGain);
                osc.start(t0);
                osc.stop(t0 + (isFinal ? 0.38 : 0.12));
            });
        }

        // ====== 四路主音效 ======
        playLever() {
            if (!this.canPlay("lever")) return;
            this.ensureContext();
            if (this.loadFailed.lever) {
                this.playSynthRatchet(320, this.config.volume.lever);
                return;
            }
            const el = this.elements.lever;
            el.currentTime = 0;
            this._applyElementVolumes();
            el.play().catch(() => this.playSynthRatchet(320, this.config.volume.lever));
        }

        playSpin() {
            if (!this.canPlay("spin")) return;
            this.ensureContext();
            if (this.fadeTimer) {
                clearInterval(this.fadeTimer);
                this.fadeTimer = null;
            }
            this.setRevealDuck(false);
            if (this.loadFailed.spin) {
                this.playSynthRatchet(520, this.config.volume.spin);
                return;
            }
            const el = this.elements.spin;
            el.currentTime = 0;
            this._applyElementVolumes();
            el.play().catch(() => this.playSynthRatchet(520, this.config.volume.spin));
        }

        stopSpin(immediate = false) {
            if (this.fadeTimer) {
                clearInterval(this.fadeTimer);
                this.fadeTimer = null;
            }
            const el = this.elements.spin;
            if (immediate || !this.canPlay("spin") || el.paused) {
                el.pause();
                el.currentTime = 0;
                this._applyElementVolumes();
                return;
            }
            this.fadeTimer = setInterval(() => {
                if (el.volume > 0.05) {
                    el.volume = Math.max(0, el.volume - 0.12);
                } else {
                    clearInterval(this.fadeTimer);
                    this.fadeTimer = null;
                    el.pause();
                    el.currentTime = 0;
                    this._applyElementVolumes();
                }
            }, 35);
        }

        /**
         * 并发回弹合并：85ms 内多行同时定格只触发一次，防止会场音箱削波刺耳
         */
        playRebound(options = {}) {
            if (!this.canPlay("rebound")) return false;
            const now = performance.now();
            if (!options.force && now - this.lastReboundAt < this.REBOUND_COALESCE_MS) {
                return false;
            }
            this.lastReboundAt = now;
            this.ensureContext();

            if (this.loadFailed.rebound) {
                this.playSynthLock(!!options.isFinal, this.config.volume.rebound);
                return true;
            }
            const clip = this.elements.rebound.cloneNode(true);
            if (this.ctx) this.ctx.createMediaElementSource(clip).connect(this.masterGain);
            clip.volume = Math.max(0, Math.min(0.89, (this.config.volume.rebound ?? 0.8) * 0.89));
            clip.play().catch(() => this.playSynthLock(!!options.isFinal, this.config.volume.rebound));
            return true;
        }

        playWin(isGrand = false) {
            if (!this.canPlay("win")) return;
            this.ensureContext();
            this.setRevealDuck(true);
            window.setTimeout(() => this.setRevealDuck(false), isGrand ? 4500 : 2800);

            if (this.loadFailed.win) {
                this.playSynthLock(true, this.config.volume.win);
                return;
            }
            const el = this.elements.win;
            el.currentTime = 0;
            this._applyElementVolumes();
            el.play().catch(() => this.playSynthLock(true, this.config.volume.win));
        }

        playPreview(channel) {
            this.ensureContext();
            if (channel === "five-lock") {
                // 试音：模拟 5 行同时落锁（验证合并与限幅）
                let fired = 0;
                for (let i = 0; i < 5; i++) {
                    if (this.playRebound({ isFinal: i === 4 })) fired++;
                }
                window.setTimeout(() => this.playWin(false), 180);
                return fired;
            }
            const base = this.elements[channel];
            if (!base || this.loadFailed[channel]) {
                this.playSynthLock(channel === "win", this.config.volume[channel] ?? 0.8);
                return 1;
            }
            const clip = base.cloneNode(true);
            clip.loop = false;
            clip.volume = Math.max(0, Math.min(0.89, (this.config.volume[channel] ?? 0.8) * 0.89));
            clip.play().catch(() => this.playSynthLock(channel === "win", 0.7));
            if (channel === "spin") {
                window.setTimeout(() => {
                    clip.pause();
                    clip.currentTime = 0;
                }, 1300);
            }
            return 1;
        }
    }

    window.LotteryAudioEngine = LotteryAudioEngine;
})(window);
