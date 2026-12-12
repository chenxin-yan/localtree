import { stripVTControlCharacters } from "node:util";

const MaxLineLength = 4000;

export class Tail {
  private readonly capacity;

  private lines: Array<string> = [];
  private pending = "";
  private endedWithCR = false;

  constructor(capacity = 40) {
    this.capacity = capacity;
  }

  write(chunk: string): Array<string> {
    const text = stripVTControlCharacters(chunk);
    if (!text) {
      return [];
    }
    const next = this.endedWithCR && text.startsWith("\n") ? text.slice(1) : text;
    this.endedWithCR = text.endsWith("\r");
    const parts = (this.pending + next).split(/\r\n|[\r\n]/u);

    this.pending = (parts.pop() ?? "").slice(-MaxLineLength);
    const completed = parts.map((line) => line.slice(-MaxLineLength));
    this.lines = [...this.lines, ...completed].slice(-this.capacity);

    return completed;
  }

  getLines(count: number): Array<string> {
    return [...this.lines, ...(this.pending ? [this.pending] : [])].slice(-count);
  }
}
