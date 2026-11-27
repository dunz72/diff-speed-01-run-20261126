// Faster drop-in for makefun-diff 1.0.0.
//
// Same edit script and patch format, byte for byte; speed comes from
// implementation efficiency only, never from a different script or format:
//  - Lines are interned to integer ids (one Map lookup per line), so every
//    line comparison in the Myers search is a single integer compare, never
//    a string compare. The id packs (content id, newline flag), which is an
//    exact line identity: two lines are equal iff their ids are equal.
//  - The Myers path history lives in flat typed arrays (a component pool),
//    not in per-step objects, so the search allocates almost nothing and
//    the garbage collector stays idle.
//  - Tokenising never builds a "\n"-suffixed copy of a line; the text is
//    rebuilt from the interned part only when a patch line is written.
//  - The middle slices are Int32Array subarray views (zero copy), and the
//    per-diagonal best-path table is typed arrays, not a holey JS Array.

/** Run kinds, as numbers (the patch writes them as =, -, +). */
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** The patch's first word. */
export const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
export const CONTEXT = 3;

// ---------------------------------------------------------------------------
// Component pool: the Myers path history as flat typed arrays.
// A path is (oldPos, head) where head is the index of its last component.
// compKind[i]: 0 keep, 1 delete, 2 insert. compCount[i]: the run's length.
// compPrev[i]: index of the previous component, -1 for none.
let compKind = new Uint8Array(1 << 20);
let compCount = new Int32Array(1 << 20);
let compPrev = new Int32Array(1 << 20);
let compLen = 0;

function poolPush(kind, count, prev) {
  if (compLen === compKind.length) {
    const nk = new Uint8Array(compKind.length * 2);
    nk.set(compKind);
    compKind = nk;
    const nc = new Int32Array(compCount.length * 2);
    nc.set(compCount);
    compCount = nc;
    const np = new Int32Array(compPrev.length * 2);
    np.set(compPrev);
    compPrev = np;
  }
  compKind[compLen] = kind;
  compCount[compLen] = count;
  compPrev[compLen] = prev;
  return compLen++;
}

/** The runs of a path, from its head component: [{ kind, count }], in order. */
function runsOf(head) {
  const runs = [];
  for (let h = head; h >= 0; h = compPrev[h]) runs.push({ kind: compKind[h], count: compCount[h] });
  return runs.reverse();
}

// ---------------------------------------------------------------------------
// Tokenising: a text's lines as integer ids.
//
// text.split('\n') gives the parts; lines 0..last-1 are part + '\n', and the
// last part is a line too when it is not ''. A part's content id comes from
// one Map shared by both texts, so the same line in old and new gets the
// same id. The line id is contentId * 2 (+1 when it is the last line with
// no '\n'), which is exact: same id iff same content and same newline flag.
// partsById[contentId] is the part string, used to write patch lines.
function tokenizeIds(text, map, partsById) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const n = last + (parts[last] !== '' ? 1 : 0);
  const ids = new Int32Array(n);
  for (let i = 0; i < last; i++) {
    const part = parts[i];
    let cid = map.get(part);
    if (cid === undefined) {
      cid = partsById.length;
      map.set(part, cid);
      partsById.push(part);
    }
    ids[i] = cid * 2;
  }
  if (parts[last] !== '') {
    const part = parts[last];
    let cid = map.get(part);
    if (cid === undefined) {
      cid = partsById.length;
      map.set(part, cid);
      partsById.push(part);
    }
    ids[last] = cid * 2 + 1;
  }
  return ids;
}

// ---------------------------------------------------------------------------
// Myers's search (the header's rule, after jsdiff 9.0.0 base.js).
//
// oldT/newT are Int32Array views of the middle slices (after the common
// prefix and suffix are removed). Positions are jsdiff's: oldPos the last
// old line consumed (-1 for none), a diagonal's index offset by maxEdit.
// The per-diagonal best path is (oldPos, head) in typed arrays; a path is
// extended by one deletion or insertion, then along its diagonal over every
// line equal in both. The first path to reach both ends is the script.

/** The runs of the edit script of oldT into newT: [{ kind, count }], in order. */
function editRuns(oldT, newT) {
  const oldLen = oldT.length;
  const newLen = newT.length;
  const maxEdit = oldLen + newLen;
  const offset = maxEdit + 1;
  const size = 2 * maxEdit + 3;
  // Typed arrays are zero-filled. bestOld stores oldPos + 2, so 0 means "no
  // path" (a real oldPos is >= -1, hence >= 1 stored) and no separate
  // validity array is needed; bestHead stores the head component index.
  const bestOld = new Int32Array(size);
  const bestHead = new Int32Array(size);

  // d = 0: the path on diagonal 0, oldPos -1, no components yet; snake from it.
  let oldPos = -1;
  let head = -1;
  let newPos = -1;
  let common = 0;
  while (newPos + 1 < newLen && oldPos + 1 < oldLen && oldT[oldPos + 1] === newT[newPos + 1]) {
    newPos++;
    oldPos++;
    common++;
  }
  if (common > 0) head = poolPush(KEEP, common, head);
  if (oldPos + 1 >= oldLen && newPos + 1 >= newLen) return runsOf(head);
  bestOld[offset] = oldPos + 2;
  bestHead[offset] = head;

  for (let d = 1; d <= maxEdit; d++) {
    for (let k = -d; k <= d; k += 2) {
      const idx = offset + k;
      const rIdx = idx - 1;
      const aIdx = idx + 1;
      const rRaw = bestOld[rIdx];
      const aRaw = bestOld[aIdx];
      const removeValid = rRaw !== 0;
      const addValid = aRaw !== 0;
      const removeOld = rRaw - 2;
      const addOld = aRaw - 2;
      const removeHead = removeValid ? bestHead[rIdx] : -1;
      const addHead = addValid ? bestHead[aIdx] : -1;
      // Nothing else reads diagonal k - 1 at this d (k - 2 read it as its
      // insertion's path already), so it is cleared once read.
      if (removeValid) bestOld[rIdx] = 0;
      const canRemove = removeValid && removeOld + 1 < oldLen;
      const canAdd = addValid && addOld - k < newLen;
      if (!canRemove && !canAdd) {
        bestOld[idx] = 0;
        continue;
      }
      // make.fun's tie-break: the candidate further into the old text, and
      // the deletion when both reach one point.
      const byDeletion = canRemove ? removeOld + 1 : -2;
      const byInsertion = canAdd ? addOld : -2;
      let newOld;
      let newHead;
      if (byDeletion >= byInsertion) {
        newOld = removeOld + 1;
        if (removeHead >= 0 && compKind[removeHead] === DELETE) {
          newHead = poolPush(DELETE, compCount[removeHead] + 1, compPrev[removeHead]);
        } else {
          newHead = poolPush(DELETE, 1, removeHead);
        }
      } else {
        newOld = addOld;
        if (addHead >= 0 && compKind[addHead] === INSERT) {
          newHead = poolPush(INSERT, compCount[addHead] + 1, compPrev[addHead]);
        } else {
          newHead = poolPush(INSERT, 1, addHead);
        }
      }
      // The snake: every line equal in both, as far as it goes.
      let np = newOld - k;
      let c = 0;
      while (np + 1 < newLen && newOld + 1 < oldLen && oldT[newOld + 1] === newT[np + 1]) {
        np++;
        newOld++;
        c++;
      }
      if (c > 0) newHead = poolPush(KEEP, c, newHead);
      if (newOld + 1 >= oldLen && np + 1 >= newLen) return runsOf(newHead);
      bestOld[idx] = newOld + 2;
      bestHead[idx] = newHead;
    }
  }
  throw new Error('makefun-diff: the search ended without reaching both ends');
}

// ---------------------------------------------------------------------------
// The patch.

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, text, hasNewline) {
  return hasNewline ? `${op}${text}\n` : `${op}${text}\n%\n`;
}

/** make.fun's own patch of input.old into input.new (the header). */
export function diffPatch(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  compLen = 0;
  const map = new Map();
  const partsById = [];
  const a = tokenizeIds(input.old, map, partsById);
  const b = tokenizeIds(input.new, map, partsById);
  const n = a.length;
  const m = b.length;
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  runs.push(...editRuns(a.subarray(prefix, n - suffix), b.subarray(prefix, m - suffix)));
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes.at(-1);
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks.at(-1);
    const prev = h?.at(-1);
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h.at(-1);
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) {
        const id = a[at];
        out.push(written('=', partsById[id >> 1], (id & 1) === 0));
      }
      for (let i = 0; i < c.dels; i++) {
        const id = a[c.o + i];
        out.push(written('-', partsById[id >> 1], (id & 1) === 0));
      }
      for (let i = 0; i < c.ins; i++) {
        const id = b[c.p + i];
        out.push(written('+', partsById[id >> 1], (id & 1) === 0));
      }
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) {
      const id = a[at];
      out.push(written('=', partsById[id >> 1], (id & 1) === 0));
    }
  }
  return out.join('');
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  return diffPatch(input);
}
