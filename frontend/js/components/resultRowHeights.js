export class ResultRowHeights {
    constructor(count, estimate = 41) {
        this.count = count;
        this.estimate = estimate;
        this.heights = new Float64Array(count);
        // A one-based Fenwick tree stores only corrections to the estimate.
        // Its initial zeros already describe every unmeasured row.
        this.corrections = new Float64Array(count + 1);
    }

    measure(index, px) {
        if (!Number.isInteger(index) || index < 0 || index >= this.count ||
            !Number.isFinite(px) || px <= 0) return false;
        const previous = this.heights[index] || this.estimate;
        if (previous === px) return false;
        this.heights[index] = px;
        for (let i = index + 1; i <= this.count; i += i & -i) {
            this.corrections[i] += px - previous;
        }
        return true;
    }

    offset(index) {
        const end = Math.max(0, Math.min(this.count, Math.trunc(index)));
        let pixels = end * this.estimate;
        for (let i = end; i > 0; i -= i & -i) {
            pixels += this.corrections[i];
        }
        return pixels;
    }

    indexAt(y) {
        if (!this.count) return -1;
        // Find the last row whose top is at or above y.
        let low = 0;
        let high = this.count;
        while (low + 1 < high) {
            const mid = Math.floor((low + high) / 2);
            if (this.offset(mid) <= y) low = mid;
            else high = mid;
        }
        return low;
    }
}
