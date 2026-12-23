/** Go's text/tabwriter as `oc describe` uses it (tab stops of 8), drawn with spaces; `pad` = columns padded by so many spaces instead (tkn). */
export function tabbed(text: string, pad = 0): string {
  const lines = text.split('\n').map((l) => l.split('\t'));
  const out = lines.map(() => '');
  const done = lines.map(() => 0);
  // A column is a run of consecutive lines that have a (tab-terminated) cell there; each run has its own width.
  const format = (from: number, to: number, col: number) => {
    for (let i = from; i < to; ) {
      if (lines[i].length - 1 <= col) {
        i++;
        continue;
      }
      let j = i;
      let width = 0;
      while (j < to && lines[j].length - 1 > col) {
        width = Math.max(width, lines[j][col].length);
        j++;
      }
      // A column of empty cells takes no room, except the leading indent.
      const w = pad ? (width === 0 ? 0 : width + pad) : width === 0 ? 8 : Math.ceil((width + 1) / 8) * 8;
      for (let l = i; l < j; l++) {
        out[l] += lines[l][col].padEnd(w);
        done[l] = col + 1;
      }
      format(i, j, col + 1);
      i = j;
    }
  };
  format(0, lines.length, 0);
  return lines.map((l, i) => (out[i] + l.slice(done[i]).join(' ')).trimEnd()).join('\n');
}
