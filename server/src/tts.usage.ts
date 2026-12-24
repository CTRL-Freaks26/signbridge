import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * How many characters went to Google this month, kept in a small file so a restart does not
 * forget it. Google bills every character sent, spaces included, so we count before we send.
 * Months are counted in UTC; the limit leaves a margin below Google's free million for the
 * few hours where Google's month (US Pacific time) and ours differ.
 */
export class MonthlyUsage {
  private month = "";
  private used = 0;

  constructor(private readonly file: string | null) {
    this.load();
  }

  static thisMonth(now = new Date()): string {
    return now.toISOString().slice(0, 7);
  }

  /** Characters counted so far in the current month. */
  count(now = new Date()): number {
    this.roll(now);
    return this.used;
  }

  /** Counts `chars` if that stays within `limit` and says whether it did. */
  take(chars: number, limit: number, now = new Date()): boolean {
    this.roll(now);
    if (this.used + chars > limit) return false;
    this.used += chars;
    this.save();
    return true;
  }

  private roll(now: Date) {
    const month = MonthlyUsage.thisMonth(now);
    if (month !== this.month) {
      this.month = month;
      this.used = 0;
      this.save();
    }
  }

  private load() {
    if (!this.file) return;
    try {
      const saved = JSON.parse(readFileSync(this.file, "utf8")) as { month?: unknown; used?: unknown };
      if (typeof saved.month === "string" && typeof saved.used === "number" && saved.used >= 0) {
        this.month = saved.month;
        this.used = saved.used;
      }
    } catch {
      /* no file yet, or unreadable: start counting from zero */
    }
  }

  private save() {
    if (!this.file) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      // Write then rename, so a crash never leaves half a file.
      const temp = `${this.file}.tmp`;
      writeFileSync(temp, JSON.stringify({ month: this.month, used: this.used }));
      renameSync(temp, this.file);
    } catch {
      /* a read-only disk keeps counting in memory; the margin still protects the month */
    }
  }
}
