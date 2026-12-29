// Shared monotonic replay clock for Practice and Book result playback.
// Seeking, changing speed, and pausing all sample the same position.
export class ReplayClock {
    constructor(duration = 0, rates = [0.5, 1, 1.5, 2, 3]) {
        this.duration = Math.max(0, Number(duration) || 0);
        this.rates = rates;
        this.position = 0;
        this.speed = 1;
        this.playing = false;
        this.anchor = 0;
    }
    sample(now) {
        if (this.playing) {
            this.position = Math.min(this.duration, this.position + Math.max(0, now - this.anchor) * this.speed);
            this.anchor = Math.max(this.anchor, now);
            if (this.position >= this.duration) this.playing = false;
        }
        return this.position;
    }
    pause(now) {
        this.sample(now);
        this.playing = false;
    }
    play(now) {
        if (this.position >= this.duration) this.position = 0;
        this.anchor = now;
        this.playing = this.duration > 0;
    }
    seek(time) {
        this.playing = false;
        this.position = Math.max(0, Math.min(this.duration, Number(time) || 0));
        return this.position;
    }
    rate(speed, now) {
        this.sample(now);
        const next = Number(speed);
        if (this.rates.includes(next)) this.speed = next;
    }
}
