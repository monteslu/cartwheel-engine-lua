// One function's binding: what each C parameter is on the Lua side, and the C that converts it.
// planFunction returns { ok: true, body, args, rets, uses } or { ok: false, reason }.
//
// The rules (the shapes of player/bind.h, applied to a signature):
//   by value    bool, integers and enums, floats; a node (userdata); a handle (integer); a cw_value (any Lua value);
//               a vector (overrides.mjs lists them) as its numbers; any other struct as a table
//   strings     const char *: a string (nil where the header's comment speaks of NULL)
//   pointers    to an engine object: light userdata, or a struct made with cw.new; nil is NULL
//               const T * to a struct with fields: a table of those fields, or a pointer
//               const T *, count: an array (a table); vectors lie flat in it ({x1, y1, x2, y2})
//               const void *, size: a string of bytes
//   results     the C return value, then every out parameter in order: T *out, char *buf + cap (a string),
//               a struct that is only ever a result, of up to 8 numbers, as those numbers (no table),
//               T *out + cap with a count returned (an array)
//   callbacks   a function pointer with its user pointer: one Lua function
import { resolveType } from './model.mjs';

const COUNT_RE = /^(n|count|num|len|length|size|cap|max|nv|ni|argc|bytes|capacity|max_points|buf_size|buf_cap)$|_(count|len|size|cap|n|max|bytes)$|^(num|max|n)_|count$/;
const USER_RE = /^(user|ctx|userdata|user_data|state|data|context)$/;
const OUT_RE = /^(out|out_\w+|\w+_out|stats|info|hit|result)$/;
const isCount = (p, model) => p && !p.ptr && !p.dims.length && COUNT_RE.test(p.name) && model.resolve(p).k === 'int';
const cid = (s) => s.replace(/[^A-Za-z0-9_]/g, '_');

/** C expression that reads Lua argument i as the scalar type r. */
function argScalar(r, i) {
  switch (r.k) {
    case 'bool': return `lua_toboolean(L, ${i})`;
    case 'int': return `(${r.c})luaL_checkinteger(L, ${i})`;
    case 'num': return `(${r.c})luaL_checknumber(L, ${i})`;
    case 'node': return `cwl_node_arg(L, ${i})`;
    case 'handle': return `(${r.c}){ (uint64_t)luaL_checkinteger(L, ${i}) }`;
  }
  throw new Error('argScalar ' + r.k);
}
/** C statement that pushes the C expression e of scalar type r. */
export function pushScalar(r, e) {
  switch (r.k) {
    case 'bool': return `lua_pushboolean(L, ${e});`;
    case 'int': return `lua_pushinteger(L, (lua_Integer)${e});`;
    case 'num': return `lua_pushnumber(L, (lua_Number)${e});`;
    case 'node': return `cwl_push_node(L, ${e});`;
    case 'handle': return `lua_pushinteger(L, (lua_Integer)(${e}).id);`;
  }
  throw new Error('pushScalar ' + r.k);
}
const isScalar = (r) => ['bool', 'int', 'num', 'node', 'handle'].includes(r.k);
const leafName = (path) => path.replace(/[.\[\]]+/g, '_').replace(/_$/, '');
const alphaDefault = (r, leaf) => /color/.test(r.c) && leaf.path === 'a';

/** Statements that fill the flat struct variable `v` from Lua arguments starting at i (4 leaves at most: positional). */
function readFlatArgs(r, v, i) {
  return r.leaves.map((l, k) => `${v}.${l.path} = ${alphaDefault(r, l) ? `(${l.t.c})luaL_optnumber(L, ${i + k}, 1)` : argScalar(l.t, i + k)};`);
}
export const flatSlots = (r) => (r.leaves.length <= 4 ? r.leaves.length : 1);
/** Statements that fill flat struct variable `v` from the argument at i: positional numbers, or one table for the bigger ones. */
function readFlat(r, v, i) {
  if (r.leaves.length <= 4) return readFlatArgs(r, v, i);
  return [`cwl_flat_table(L, ${i}, (float *)&${v}, ${r.leaves.length});`];
}
export function pushFlat(r, v) { return r.leaves.map((l) => pushScalar(l.t, `${v}.${l.path}`)); }
const flatArgNames = (r, name) => (r.leaves.length <= 4 ? r.leaves.map((l) => `${name}_${leafName(l.path)}`) : [name]);

export function planFunction(model, f, ov, structs) {
  const s = f.sig;
  if (!s) return { ok: false, reason: 'a declaration the generator cannot read' };
  const P = s.params;
  const fail = (reason) => ({ ok: false, reason });
  const role = (p) => ov.params?.[`${f.name}.${p.name}`];
  // nil for a string is NULL only where the header's comment speaks of NULL (a misspelt variable is nil in Lua, and
  // must not reach the engine as a null string); nil for a struct pointer is NULL, as C games pass it
  const nullable = (p) => role(p) === 'nullable' || (/\bNULL\b/.test(f.doc || '') && role(p) !== 'required');
  const nullablePtr = (p) => role(p) !== 'required';
  const pre = [], post = [], call = [], args = [], rets = [], uses = { structsRd: new Set(), structsWr: new Set(), tramps: [] };
  const consumed = new Array(P.length).fill(false);
  let needsR = false;
  const consumedExpr = {}, capArg = {}, capUsers = {};
  let ai = 1;
  let varargs = false;
  const dyn = []; // dynamic result counts (expressions)
  let nres = 0;
  const R = (p) => model.resolve(p);
  const needRd = (c) => { if (!structs.readable(c)) return false; uses.structsRd.add(c); return true; };
  const needWr = (c) => { if (!structs.writable(c)) return false; uses.structsWr.add(c); return true; };

  // the element of an array on the way in: statements that fill buf[k] from table t's item(s)
  const arrayIn = (p, r, i, countParam, fixedN) => {
    const v = `a${i}`, el = r.k === 'str' ? 'const char *' : r.k === 'ptr' ? `${r.c} *` : r.c;
    const per = r.k === 'flat' ? r.leaves.length : 1;
    const elc = r.k === 'str' ? 'const char *' : r.k === 'ptr' ? `${p.base} *` : r.c;
    pre.push(`Table *${v}t = cwl_tab(L, ${ai});`);
    if (fixedN != null) pre.push(`if (!${v}t) luaL_typeerror(L, ${ai}, "table");`);
    else pre.push(`if (!${v}t && !lua_isnoneornil(L, ${ai})) luaL_typeerror(L, ${ai}, "table");`);
    pre.push(`int ${v}n = ${fixedN != null ? fixedN : `${v}t ? (int)(luaH_getn(${v}t) / ${per}) : 0`};`);
    pre.push(`char ${v}s[512];`, `${elc} *${v} = ${v}n ? cwl_tmp(L, (size_t)${v}n * sizeof(${elc}), ${v}s, sizeof ${v}s) : NULL;`);
    let fill;
    if (r.k === 'flat') fill = r.leaves.map((l, k) => `${v}[k].${l.path} = (${l.t.c})cwl_tnum(luaH_getint(${v}t, (lua_Integer)k * ${per} + ${k + 1}), 0);`).join(' ');
    else if (r.k === 'bool') fill = `${v}[k] = cwl_tbool(luaH_getint(${v}t, k + 1));`;
    else if (r.k === 'num' || r.k === 'int') fill = `${v}[k] = (${r.c})cwl_tnum(luaH_getint(${v}t, k + 1), 0);`;
    else if (r.k === 'node') fill = `${v}[k] = cwl_tnode(luaH_getint(${v}t, k + 1));`;
    else if (r.k === 'handle') fill = `${v}[k] = (${r.c}){ (uint64_t)cwl_tint(luaH_getint(${v}t, k + 1), 0) };`;
    else if (r.k === 'str') fill = `${v}[k] = cwl_tstr(luaH_getint(${v}t, k + 1));`;
    else if (r.k === 'ptr') fill = `${v}[k] = cwl_tptr(luaH_getint(${v}t, k + 1));`;
    else if (r.k === 'struct') { if (!needRd(r.c)) return `a struct the generator cannot read from a table (${r.c})`; fill = `{ const TValue *e = luaH_getint(${v}t, k + 1); memset(&${v}[k], 0, sizeof ${v}[k]); if (ttistable(e)) cwl_rd_${cid(r.c)}(L, hvalue(e), &${v}[k]); }`; }
    else return `an array of ${r.c}`;
    pre.push(`for (int k = 0; k < ${v}n; k++) { ${fill} }`);
    call.push(r.k === 'ptr' || r.k === 'str' ? `(void *)${v}` : v);
    args.push({ name: p.name || `a${i}`, type: `{${r.k === 'flat' ? 'number' : luaTypeName(r)}...}`, note: r.k === 'flat' ? `${r.c} values, flat (${r.leaves.map((l) => leafName(l.path)).join(', ')} of each)` : r.k === 'struct' ? `array of ${r.c} tables` : '' });
    ai++;
    void el;
    if (countParam != null) { consumed[countParam] = true; countFor[countParam] = countFor[countParam] ? `(${countFor[countParam]} < ${v}n ? ${countFor[countParam]} : ${v}n)` : `${v}n`; }
    return null;
  };
  const countFor = {}; // param index -> C expression (array lengths supply it)
  const luaTypeName = (r) => ({ bool: 'boolean', int: 'integer', num: 'number', node: 'node', handle: 'integer', str: 'string', ptr: 'pointer', struct: 'table', value: 'any', flat: 'number' }[r.k] || r.k);

  // find the count parameter that follows an array at i (other pointer parameters may sit between, sharing it)
  const countAfter = (i, between) => {
    for (let j = i + 1; j < P.length; j++) {
      if (isCount(P[j], model)) return j;
      if (!between(P[j])) return -1;
    }
    return -1;
  };
  const CAP_RE = /^(cap|max|capacity|max_\w+|\w+_cap)$/;

  // T *out, [more out arrays,] int cap, with the count returned: an array result (a table)
  const outArray = (p, r, i, cj, name) => {
    const elc = r.k === 'str' ? 'const char *' : r.c;
    if (!(s.ret.base === 'int' && !s.ret.ptr)) return (`an array the function fills, with no count returned (${name})`);
    if (!(isScalar(r) || r.k === 'flat' || (r.k === 'struct' && needWr(r.c)) || r.k === 'str')) return (`an array of ${p.base} the function fills (${name})`);
    const first = !consumed[cj];
    if (first) {
      pre.push(`int cap${cj} = (int)luaL_checkinteger(L, 0);`); // its argument index is patched below
      capArg[cj] = pre.length - 1;
      consumed[cj] = true;
      consumedExpr[cj] = `(${P[cj].base})cap${cj}`;
    }
    pre.push(`char a${i}s[512];`, `${elc} *a${i} = NULL;`);
    capUsers[cj] = capUsers[cj] || [];
    capUsers[cj].push({ i, r, elc });
    call.push(`a${i}`);
    const per = r.k === 'flat' ? r.leaves.length : 1;
    const item = r.k === 'flat' ? r.leaves.map((l, k) => `${pushScalar(l.t, `a${i}[k].${l.path}`)} lua_rawseti(L, -2, (lua_Integer)k * ${per} + ${k + 1});`).join(' ')
      : r.k === 'struct' ? `cwl_wr_${cid(r.c)}(L, &a${i}[k]); lua_rawseti(L, -2, k + 1);` : r.k === 'str' ? `lua_pushstring(L, a${i}[k]); lua_rawseti(L, -2, k + 1);` : `${pushScalar(r, `a${i}[k]`)} lua_rawseti(L, -2, k + 1);`;
    post.push(`{ int n = r < cap${cj} ? (int)r : cap${cj}; if (n < 0) n = 0; lua_createtable(L, n * ${per}, 0); for (int k = 0; k < n; k++) { ${item} } }`);
    nres++;
    rets.push({ name, type: `{${r.k === 'flat' ? 'number' : luaTypeName(r)}...}`, note: r.k === 'flat' ? `${r.c} values, flat` : '' });
    needsR = true;
    return null;
  };

  for (let i = 0; i < P.length; i++) {
    const p = P[i];
    if (p.variadic) {
      const prev = P[i - 1];
      if (!prev || prev.base !== 'char' || prev.ptr !== 1) return fail('variadic');
      // the format parameter took a Lua string: pass it as the one argument of "%s"
      const fmt = call.pop();
      call.push('"%s"', fmt);
      continue;
    }
    if (consumed[i]) { if (countFor[i]) call.push(`(${p.base})${countFor[i]}`); else call.push(consumedExpr[i]); continue; }
    const r = R(p);
    const name = p.name || `a${i + 1}`;
    const ro = role(p);
    const dims = p.dims;
    if (dims.length > 1) return fail(`a parameter that is an array of arrays (${name})`);

    // ── callbacks ──
    if (r.k === 'fn' && p.ptr === 0) {
      const def = r.def;
      if (ov.threadCallbacks?.[r.c]) return fail(ov.threadCallbacks[r.c]);
      let ui = -1;
      for (let j = i + 1; j < P.length; j++) if (P[j].base === 'void' && P[j].ptr === 1 && !P[j].isConst && !consumed[j] && (USER_RE.test(P[j].name) || j === i + 1)) { ui = j; break; }
      if (ui < 0) return fail(`a callback with no user pointer to carry the Lua function (${name})`);
      const tr = planTrampoline(model, def, r.c || `${f.name}_${name}`, structs, uses);
      if (!tr.ok) return fail(`a callback the generator cannot call into Lua (${name}: ${tr.reason})`);
      uses.tramps.push(tr);
      if (ov.syncCallbacks?.[f.name]) {
        pre.push(`int a${i}r = LUA_NOREF;`, `if (!lua_isnoneornil(L, ${ai})) { luaL_checktype(L, ${ai}, LUA_TFUNCTION); lua_pushvalue(L, ${ai}); a${i}r = luaL_ref(L, LUA_REGISTRYINDEX); }`);
        post.push(`luaL_unref(L, LUA_REGISTRYINDEX, a${i}r);`);
      } else pre.push(`int a${i}r = cwl_fn_ref(L, ${ai});`);
      call.push(`a${i}r == LUA_NOREF ? NULL : ${tr.cname}`);
      consumed[ui] = true;
      consumedExpr[ui] = `a${i}r == LUA_NOREF ? NULL : (void *)(intptr_t)a${i}r`;
      args.push({ name, type: 'function', note: `called as ${tr.luaSig}; nil clears it` });
      ai++;
      continue;
    }
    if (r.k === 'unknown') return fail(`a type from outside the engine's headers (${p.base})`);

    // ── by value ──
    if (p.ptr === 0 && !dims.length) {
      if (isScalar(r)) { call.push(argScalar(r, ai)); args.push({ name, type: luaTypeName(r), ctype: r.c, enum: r.enum }); ai++; continue; }
      if (r.k === 'value') { call.push(`cwl_to_value(L, ${ai})`); args.push({ name, type: 'any', note: 'a boolean, number, string, node or a table of 2 to 4 numbers' }); ai++; continue; }
      if (r.k === 'flat') {
        pre.push(`${r.c} a${i};`, ...readFlat(r, `a${i}`, ai));
        call.push(`a${i}`);
        for (const n of flatArgNames(r, name)) args.push({ name: n, type: r.leaves.length <= 4 ? 'number' : `{number x${r.leaves.length}}`, of: r.c });
        ai += flatSlots(r);
        continue;
      }
      if (r.k === 'struct') {
        if (!needRd(r.c)) return fail(`a struct passed by value that the generator cannot read from a table (${r.c})`);
        pre.push(`${r.c} a${i};`, `cwl_struct_arg(L, ${ai}, &a${i}, sizeof a${i}, (cwl_rd_fn)cwl_rd_${cid(r.c)});`);
        call.push(`a${i}`);
        args.push({ name, type: 'table', of: r.c });
        ai++;
        continue;
      }
      return fail(`a ${r.k} by value (${name})`);
    }

    // ── fixed-size arrays: T name[N] ──
    if (dims.length === 1 && p.ptr <= 1) {
      const n = dims[0];
      const isStr = p.base === 'char' && p.ptr === 1;
      if (p.ptr === 1 && !isStr) return fail(`an array of pointers (${name})`);
      if (!n) return fail(`an array of unknown length (${name})`);
      const er = isStr ? { k: 'str' } : r;
      const constIn = p.isConst || p.constAfterPtr || ro === 'in';
      if (constIn) {
        if (/^\d+$/.test(n) && +n <= 4 && (er.k === 'num' || er.k === 'int')) {
          pre.push(`${er.c} a${i}[${n}] = { ${Array.from({ length: +n }, (_, k) => argScalar(er, ai + k)).join(', ')} };`);
          call.push(`a${i}`);
          for (let k = 0; k < +n; k++) args.push({ name: `${name}_${k + 1}`, type: luaTypeName(er) });
          ai += +n;
          continue;
        }
        const err = arrayIn(p, er, i, null, n);
        if (err) return fail(err);
        continue;
      }
      if (er.k === 'flat' && /^\d+$/.test(n) && +n * er.leaves.length <= 16) { // vectors out: their numbers, one after the other
        pre.push(`${er.c} a${i}[${n}];`, `memset(a${i}, 0, sizeof a${i});`);
        call.push(`a${i}`);
                for (let k = 0; k < +n; k++) { post.push(...pushFlat(er, `a${i}[${k}]`)); for (const l of er.leaves) rets.push({ name: `${name}_${k + 1}_${leafName(l.path)}`, type: 'number' }); }
        nres += +n * er.leaves.length;
        continue;
      }
      if (!(er.k === 'num' || er.k === 'int') || !/^\d+$/.test(n) || +n > 16) return fail(`an array the function writes (${name})`);
      pre.push(`${er.c} a${i}[${n}] = { 0 };`);
      call.push(`a${i}`);
      post.push(...Array.from({ length: +n }, (_, k) => pushScalar(er, `a${i}[${k}]`)));
      nres += +n;
      for (let k = 0; k < +n; k++) rets.push({ name: `${name}_${k + 1}`, type: luaTypeName(er) });
      continue;
    }
    if (dims.length) return fail(`an array parameter the generator has no rule for (${name})`);

    const cj = isCount(P[i + 1], model) ? i + 1 : -1; // the count right after an array
    const cjPP = countAfter(i, (q) => q.ptr === 2); // arrays of pointers may share one
    const cjCap = (() => { const j = countAfter(i, (q) => (q.ptr === 1 && !q.isConst && q.base !== 'char' && q.base !== 'void') || (q.ptr === 2 && q.isConst && !q.constAfterPtr)); return j >= 0 && CAP_RE.test(P[j].name) ? j : -1; })();
    const constIn = p.isConst;

    // ── char * ──
    if (p.base === 'char' && p.ptr === 1) {
      if (constIn) {
        if (ov.retain?.[`${f.name}.${p.name}`] || ov.retainFn?.[f.name]) call.push(`cwl_keep_string(${nullable(p) ? `luaL_optstring(L, ${ai}, NULL)` : `luaL_checkstring(L, ${ai})`})`);
        else call.push(nullable(p) ? `luaL_optstring(L, ${ai}, NULL)` : `luaL_checkstring(L, ${ai})`);
        args.push({ name, type: 'string', opt: nullable(p) });
        ai++;
        continue;
      }
      if (isCount(P[i + 1], model)) {
        pre.push(`char a${i}[16384];`, `a${i}[0] = 0;`);
        call.push(`a${i}`);
        consumed[i + 1] = true;
        consumedExpr[i + 1] = `(${P[i + 1].base})sizeof a${i}`;
        post.push(`lua_pushstring(L, a${i});`);
        nres++;
        rets.push({ name, type: 'string' });
        continue;
      }
      return fail(`a string buffer the function writes, of a size the signature does not give (${name})`);
    }
    if (p.base === 'char' && p.ptr === 2) {
      if ((p.constAfterPtr || ro === 'array') && cjPP >= 0) { const err = arrayIn(p, { k: 'str' }, i, cjPP); if (err) return fail(err); continue; }
      if (!p.constAfterPtr && p.isConst && cjCap >= 0) { const err = outArray(p, { k: 'str' }, i, cjCap, name); if (err) return fail(err); continue; }
      if (!p.constAfterPtr && p.isConst && !isCount(P[i + 1], model) && cjPP < 0) { // const char **out: one string
        pre.push(`const char *a${i} = NULL;`);
        call.push(`&a${i}`);
        post.push(`lua_pushstring(L, a${i});`);
        nres++;
        rets.push({ name, type: 'string' });
        continue;
      }
      return fail(`a char ** the generator has no rule for (${name})`);
    }

    // ── void * and bytes ──
    const bytesLike = (p.base === 'void' || p.base === 'uint8_t' || p.base === 'unsigned char') && p.ptr === 1;
    if (bytesLike && constIn) {
      const next = P[i + 1];
      if (next && !next.ptr && !next.dims.length && model.resolve(next).k === 'int' && /^(len|size|bytes|n|length|data_len|data_size)$|_(len|size|bytes)$/.test(next.name)) {
        pre.push(`size_t a${i}n = 0;`, `const char *a${i} = ${nullable(p) ? `lua_isnoneornil(L, ${ai}) ? NULL : ` : ''}luaL_checklstring(L, ${ai}, &a${i}n);`);
        call.push(`(const ${p.base} *)a${i}`);
        consumed[i + 1] = true;
        consumedExpr[i + 1] = `(${next.base})a${i}n`;
        args.push({ name, type: 'string', note: 'bytes (its length is passed for you)', opt: nullable(p) });
        ai++;
        continue;
      }
      call.push(`(const ${p.base} *)cwl_bytes(L, ${ai})`);
      args.push({ name, type: 'string|pointer', note: 'bytes: a string, or a pointer; the function reads as many as its other arguments say' });
      ai++;
      continue;
    }
    if (p.base === 'void' && p.ptr === 1) { // a plain pointer
      if (isCount(P[i + 1], model) && /^(buf|out|dst|block)$/.test(name) && ro !== 'ptr') return fail(`a memory block the function writes (${name})`);
      call.push(`cwl_to_ptr(L, ${ai})`);
      args.push({ name, type: 'pointer' });
      ai++;
      continue;
    }
    if (p.base === 'void') return fail(`a void ** (${name})`);

    // ── T ** ──
    if (p.ptr === 2) {
      if ((p.constAfterPtr || ro === 'array' || (!OUT_RE.test(name) && !p.isConst)) && cjPP >= 0 && ro !== 'out') {
        const err = arrayIn(p, { k: 'ptr', c: p.base }, i, cjPP);
        if (err) return fail(err);
        continue;
      }
      if (cjPP >= 0 && ro !== 'out') return fail(`an array of pointers the function writes (${name})`);
      if (ro === 'in') return fail(`a pointer to a pointer (${name})`);
      pre.push(`${p.isConst ? 'const ' : ''}${p.base} *a${i} = NULL;`);
      call.push(`&a${i}`);
      post.push(`cwl_push_ptr(L, a${i});`);
      nres++;
      rets.push({ name, type: 'pointer', of: p.base });
      continue;
    }
    if (p.ptr > 2) return fail(`a pointer three levels deep (${name})`);

    // ── T * (one level) ──
    if (constIn || ro === 'in' || ro === 'array') {
      if (r.k === 'value') {
        if (isCount(P[i + 1], model)) { // const cw_value *args, int argc: the rest of the Lua arguments
          if (P.slice(i + 2).some((q, k) => !q.variadic && !(q.ptr && !q.isConst) )) return fail('cw_value arguments that are not last');
          pre.push(`cw_value a${i}[16];`, `int a${i}n = lua_gettop(L) - ${ai - 1};`, `if (a${i}n < 0) a${i}n = 0;`, `if (a${i}n > 16) luaL_error(L, "more than 16 values");`, `for (int k = 0; k < a${i}n; k++) a${i}[k] = cwl_to_value(L, ${ai} + k);`);
          call.push(`a${i}`);
          consumed[i + 1] = true;
          consumedExpr[i + 1] = `a${i}n`;
          args.push({ name: '...', type: 'any', note: 'up to 16 values' });
          varargs = true;
          continue;
        }
        pre.push(`cw_value a${i} = cwl_to_value(L, ${ai});`);
        call.push(`&a${i}`);
        args.push({ name, type: 'any' });
        ai++;
        continue;
      }
      const single = ro !== 'array' && (cj < 0 || ro === 'in');
      if (isScalar(r) || (r.k === 'flat' && !single) || (r.k === 'struct' && !single)) {
        // an array: its count is the next count parameter, or the table's own length when the signature has none
        if (r.k === 'struct' && cj < 0) return fail(`an array of ${r.c} with no count (${name})`);
        const err = arrayIn(p, r, i, cj >= 0 && ro !== 'in' ? cj : null);
        if (err) return fail(err);
        continue;
      }
      if (r.k === 'flat') {
        const v = `a${i}`;
        pre.push(`${r.c} ${v}v;`);
        if (nullablePtr(p)) pre.push(`const ${r.c} *${v} = lua_isnoneornil(L, ${ai}) ? NULL : &${v}v;`, `if (${v}) { ${readFlat(r, `${v}v`, ai).join(' ')} }`);
        else pre.push(...readFlat(r, `${v}v`, ai), `const ${r.c} *${v} = &${v}v;`);
        call.push(v);
        for (const n of flatArgNames(r, name)) args.push({ name: n, type: r.leaves.length <= 4 ? 'number' : `{number x${r.leaves.length}}`, of: r.c, opt: nullablePtr(p) });
        ai += flatSlots(r);
        continue;
      }
      if (r.k === 'struct') {
        if (structs.readable(r.c)) {
          uses.structsRd.add(r.c);
          pre.push(`${r.c} a${i}v;`, `const ${r.c} *a${i} = cwl_struct_ptr(L, ${ai}, &a${i}v, sizeof a${i}v, (cwl_rd_fn)cwl_rd_${cid(r.c)}, ${nullablePtr(p) ? 1 : 0});`);
          args.push({ name, type: 'table|pointer', of: r.c, opt: nullablePtr(p), note: nullablePtr(p) ? 'nil is NULL' : '' });
        } else {
          pre.push(`const ${r.c} *a${i} = cwl_to_ptr(L, ${ai});`);
          args.push({ name, type: 'pointer', of: r.c });
        }
        call.push(`a${i}`);
        ai++;
        continue;
      }
      if (r.k === 'opaque') { call.push(`(const ${r.c} *)cwl_to_ptr(L, ${ai})`); args.push({ name, type: 'pointer', of: r.c }); ai++; continue; }
      return fail(`a const pointer the generator has no rule for (${name}: ${p.base})`);
    }
    // non-const T *
    if (r.k === 'opaque') { call.push(`(${r.c} *)cwl_to_ptr(L, ${ai})`); args.push({ name, type: 'pointer', of: r.c }); ai++; continue; }
    if (ro === 'ptr') { call.push(`(${p.base} *)cwl_to_ptr(L, ${ai})`); args.push({ name, type: 'pointer', of: p.base }); ai++; continue; }
    const capNext = cjCap >= 0 && ro !== 'out' && ro !== 'inout' && ro !== 'ptr';
    if (!capNext && cj >= 0 && (isScalar(r) || r.k === 'flat') && ro !== 'out' && ro !== 'inout') return fail(`a buffer the function reads or writes (${name})`);
    if (capNext) { const err = outArray(p, r, i, cjCap, name); if (err) return fail(err); continue; }
    if (isScalar(r) || r.k === 'flat') {
      const v = `a${i}`;
      const bufName = /^(pts|points|counts|out_idx|rgba|pixels|dst|samples|links|hits|enabled|pcm|verts|vertices|indices)$/.test(name) || (isScalar(r) && /^(out|buf)$/.test(name) && i !== P.length - 1);
      if (ro !== 'out' && ro !== 'inout' && (bufName || p.base === 'uint8_t' || p.base === 'unsigned char')) return fail(`a buffer the function writes, of a size the signature does not give (${name})`);
      if (ro === 'inout') {
        if (r.k === 'flat') { pre.push(`${r.c} ${v};`, ...readFlat(r, v, ai)); for (const n of flatArgNames(r, name)) args.push({ name: n, type: 'number' }); ai += flatSlots(r); }
        else { pre.push(`${r.c} ${v} = ${argScalar(r, ai)};`); args.push({ name, type: luaTypeName(r) }); ai++; }
      } else pre.push(r.k === 'flat' || r.k === 'node' || r.k === 'handle' ? `${r.c} ${v} = { 0 };` : `${r.c} ${v} = 0;`);
      call.push(`&${v}`);
      if (r.k === 'flat') { post.push(...pushFlat(r, v)); nres += r.leaves.length; for (const l of r.leaves) rets.push({ name: `${name}_${leafName(l.path)}`, type: 'number' }); }
      else { post.push(pushScalar(r, v)); nres++; rets.push({ name, type: luaTypeName(r) }); }
      continue;
    }
    if (r.k === 'value') {
      pre.push(`cw_value a${i} = { 0 };`);
      call.push(`&a${i}`);
      post.push(`nv += cwl_push_value_parts(L, &a${i});`);
      dyn.push('nv');
      rets.push({ name, type: 'any...', note: 'a scalar as one value, a vector as its numbers' });
      continue;
    }
    if (r.k === 'struct') {
      if ((OUT_RE.test(name) || ro === 'out') && ro !== 'ptr' && r.outLeaves) {
        pre.push(`${r.c} a${i};`, `memset(&a${i}, 0, sizeof a${i});`);
        call.push(`&a${i}`);
        post.push(...r.outLeaves.map((l) => pushScalar(l.t, `a${i}.${l.path}`)));
        nres += r.outLeaves.length;
        for (const l of r.outLeaves) rets.push({ name: `${name}_${leafName(l.path)}`, type: l.t.k === 'bool' ? 'boolean' : l.t.k === 'int' ? 'integer' : 'number', of: r.c });
        continue;
      }
      if ((OUT_RE.test(name) || ro === 'out') && ro !== 'ptr') {
        if (!needWr(r.c)) return fail(`a struct the function fills that the generator cannot turn into a table (${r.c})`);
        pre.push(`${r.c} a${i};`, `memset(&a${i}, 0, sizeof a${i});`);
        call.push(`&a${i}`);
        post.push(`cwl_wr_${cid(r.c)}(L, &a${i});`);
        nres++;
        rets.push({ name, type: 'table', of: r.c });
        continue;
      }
      call.push(`(${r.c} *)cwl_to_ptr(L, ${ai})`);
      args.push({ name, type: 'pointer', of: r.c, note: `a ${r.c} the engine gave you, or one made with cw.new("${r.c}")` });
      ai++;
      continue;
    }
    return fail(`a pointer parameter the generator has no rule for (${name}: ${p.base})`);
  }

  // the capacity arguments of out arrays: each is one Lua argument, after the others
  for (const [cjS, line] of Object.entries(capArg)) {
    const cj = +cjS;
    pre[line] = `int cap${cj} = (int)luaL_checkinteger(L, ${ai});`;
    pre.splice(line + 1, 0, `if (cap${cj} < 0 || cap${cj} > 65536) luaL_argerror(L, ${ai}, "0 to 65536");`);
    args.push({ name: P[cj].name, type: 'integer', note: 'how many to take at most' });
    ai++;
    for (const u of capUsers[cj]) {
      const at = pre.indexOf(`${u.elc} *a${u.i} = NULL;`);
      pre.splice(at, 1);
      pre.push(`${u.elc} *a${u.i} = cwl_tmp(L, (size_t)(cap${cj} + 1) * sizeof(${u.elc}), a${u.i}s, sizeof a${u.i}s);`);
    }
  }
  if (varargs && Object.keys(capArg).length) return fail('value arguments and an array result together');

  // ── the return value ──
  const rr = { ...s.ret };
  const r = R(rr);
  const callExpr = `${f.name}(${call.join(', ')})`;
  const body = [...pre];
  const retPush = [];
  if (rr.ptr === 0) {
    if (r.k === 'void') body.push(`${callExpr};`);
    else if (isScalar(r)) { body.push(`${r.c} r = ${callExpr};`); retPush.push(pushScalar(r, 'r')); rets.unshift({ name: '', type: luaTypeName(r), ctype: r.c, enum: r.enum }); nres++; }
    else if (r.k === 'value') { body.push(`cw_value r = ${callExpr};`, `nv += cwl_push_value_parts(L, &r);`); if (!dyn.includes('nv')) dyn.push('nv'); rets.unshift({ name: '', type: 'any...', note: 'a scalar as one value, a vector as its numbers' }); }
    else if (r.k === 'flat') { body.push(`${r.c} r = ${callExpr};`); retPush.push(...pushFlat(r, 'r')); rets.unshift(...r.leaves.map((l) => ({ name: leafName(l.path), type: l.t.k === 'bool' ? 'boolean' : l.t.k === 'int' ? 'integer' : 'number', of: r.c }))); nres += r.leaves.length; }
    else if (r.k === 'struct' && r.outLeaves) { body.push(`${r.c} r = ${callExpr};`); retPush.push(...r.outLeaves.map((l) => pushScalar(l.t, `r.${l.path}`))); rets.unshift(...r.outLeaves.map((l) => ({ name: leafName(l.path), type: l.t.k === 'bool' ? 'boolean' : l.t.k === 'int' ? 'integer' : 'number', of: r.c }))); nres += r.outLeaves.length; }
    else if (r.k === 'struct') {
      if (!needWr(r.c)) return fail(`returns a struct the generator cannot turn into a table (${r.c})`);
      body.push(`${r.c} r = ${callExpr};`); retPush.push(`cwl_wr_${cid(r.c)}(L, &r);`); rets.unshift({ name: '', type: 'table', of: r.c }); nres++;
    } else return fail(`returns a type from outside the engine's headers (${rr.base})`);
  } else if (rr.base === 'char' && rr.ptr === 1) {
    if (!rr.isConst && ov.freeString?.[f.name] == null) return fail('returns a string the caller must free');
    body.push(`${rr.isConst ? 'const ' : ''}char *r = ${callExpr};`); retPush.push('lua_pushstring(L, r);');
    if (!rr.isConst && ov.freeString[f.name]) post.push(`${ov.freeString[f.name]}(r);`);
    rets.unshift({ name: '', type: 'string', note: 'nil when the function gives NULL' }); nres++;
  } else if (r.k === 'unknown') return fail(`returns a type from outside the engine's headers (${rr.base})`);
  else {
    body.push(`${rr.isConst ? 'const ' : ''}${rr.base} ${'*'.repeat(rr.ptr)}r = ${callExpr};`); retPush.push('cwl_push_ptr(L, r);');
    rets.unshift({ name: '', type: 'pointer', of: rr.base, note: 'nil when the function gives NULL' }); nres++;
  }
  if (needsR && !(rr.ptr === 0 && r.k === 'int')) return fail('an array result with no count returned');
  // a call's arrays may live in a userdata pushed on the stack: the arguments left out are made nil first, so a
  // missing last argument is never read from that slot
  if (!varargs && body.some((l) => l.includes('cwl_tmp('))) body.unshift(`lua_settop(L, ${ai - 1});`);
  // Lua gives a C function 20 free stack slots (LUA_MINSTACK): only a binding that may push more asks for room
  const pushes = nres + dyn.length * 4 + body.filter((l) => l.includes('cwl_tmp(')).length;
  if (pushes > 16) body.unshift(`luaL_checkstack(L, ${pushes + 4}, NULL);`);
  if (dyn.length) body.unshift('int nv = 0;');
  body.push(...retPush, ...post);
  body.push(`return ${[nres, ...dyn].filter((x, k) => k === 0 || x).join(' + ')};`);
  return { ok: true, body, args, rets, uses };
}

/** A C function the engine calls, which calls the Lua function whose registry reference came as the user pointer. */
export function planTrampoline(model, def, tname, structs, uses, via = null) {
  const P = def.params;
  const fail = (reason) => ({ ok: false, reason });
  let ui = -1;
  P.forEach((p, i) => { if (p.base === 'void' && p.ptr === 1 && !p.isConst && (USER_RE.test(p.name) || !p.name)) ui = i; });
  if (ui < 0) { const voids = P.map((p, i) => (p.base === 'void' && p.ptr === 1 && !p.isConst ? i : -1)).filter((i) => i >= 0); if (voids.length === 1) ui = voids[0]; }
  if (ui < 0) return fail('it has no user pointer');
  const names = P.map((p, i) => p.name || `p${i}`);
  const push = [], luaArgs = [];
  let nargs = '0';
  let n = 0;
  for (let i = 0; i < P.length; i++) {
    if (i === ui) continue;
    const p = P[i], r = model.resolve(p), nm = names[i];
    if (p.variadic) return fail('a parameter it cannot pass on');
    // an array parameter is a pointer to its first item (float score[4]): Lua gets the pointer, and reads or fills the
    // items with cw.peek and cw.poke
    if (p.dims.length) { push.push(`cwl_push_ptr(L, ${nm});`); n++; luaArgs.push(nm); continue; }
    if (p.ptr === 0) {
      if (isScalar(r)) { push.push(pushScalar(r, nm)); n++; luaArgs.push(nm); continue; }
      if (r.k === 'flat') { push.push(...pushFlat(r, nm)); n += r.leaves.length; luaArgs.push(...r.leaves.map((l) => `${nm}_${leafName(l.path)}`)); continue; }
      if (r.k === 'value') { push.push(`cwl_push_value(L, &${nm});`); n++; luaArgs.push(nm); continue; }
      if (r.k === 'struct' && structs.writable(r.c)) { uses.structsWr.add(r.c); push.push(`cwl_wr_${cid(r.c)}(L, &${nm});`); n++; luaArgs.push(nm); continue; }
      return fail(`a ${p.base} parameter`);
    }
    if (p.base === 'char' && p.ptr === 1) { push.push(`lua_pushstring(L, ${nm});`); n++; luaArgs.push(nm); continue; }
    if (r.k === 'value' && p.ptr === 1 && p.isConst && P[i + 1] && isCount(P[i + 1], model)) {
      push.push(`for (int k = 0; k < ${names[i + 1]}; k++) cwl_push_value(L, &${nm}[k]);`);
      nargs = names[i + 1];
      luaArgs.push('...');
      i++;
      continue;
    }
    if ((p.base === 'uint8_t' || p.base === 'void') && p.ptr === 1 && p.isConst && P[i + 1] && isCount(P[i + 1], model)) {
      push.push(`lua_pushlstring(L, (const char *)${nm}, (size_t)${names[i + 1]});`); n++; luaArgs.push(nm); i++; continue;
    }
    if (p.ptr === 1 && p.isConst && r.k === 'struct' && structs.writable(r.c)) { uses.structsWr.add(r.c); push.push(`if (${nm}) cwl_wr_${cid(r.c)}(L, ${nm}); else lua_pushnil(L);`); n++; luaArgs.push(nm); continue; }
    push.push(`cwl_push_ptr(L, ${nm});`); n++; luaArgs.push(nm);
  }
  const rr = model.resolve(def.ret);
  let ret, retC, luaRet = '';
  if (def.ret.ptr) return fail('it returns a pointer');
  if (rr.k === 'void') { ret = null; retC = 'void'; }
  else if (rr.k === 'bool') { ret = 'lua_toboolean(L, -1)'; retC = 'bool'; luaRet = ' -> boolean'; }
  else if (rr.k === 'int') { ret = `(${rr.c})lua_tointeger(L, -1)`; retC = rr.c; luaRet = ' -> integer'; }
  else if (rr.k === 'num') { ret = `(${rr.c})lua_tonumber(L, -1)`; retC = rr.c; luaRet = ' -> number'; }
  else return fail(`it returns a ${def.ret.base}`);
  const cname = `cwl_tr_${cid(tname)}`;
  const params = P.map((p, i) => declParam(p, names[i])).join(', ');
  const code = [`${via ? 'static ' : ''}${retC} ${cname}(${params || 'void'}) {`, '  lua_State *L = cwl_L;', `  lua_rawgeti(L, LUA_REGISTRYINDEX, (int)(intptr_t)${names[ui]});`,
    // a struct's callback: the reference is the table the struct was read from, the function its field
    ...(via ? [`  { const TValue *fv = ttistable(s2v(L->top.p - 1)) ? luaH_getshortstr(hvalue(s2v(L->top.p - 1)), ${via}) : NULL; if (!fv || !ttisfunction(fv)) { lua_pop(L, 1); return${retC === 'void' ? '' : ' 0'}; } setobj2s(L, L->top.p - 1, fv); }`] : []),
    `  luaL_checkstack(L, ${n + 8}${nargs !== '0' ? ` + ${nargs}` : ''}, NULL);`, ...push.map((l) => '  ' + l)];
  const total = nargs === '0' ? `${n}` : `${n} + ${nargs}`;
  if (!ret) code.push(`  cwl_call(${total}, 0, "${tname}");`);
  else code.push(`  if (!cwl_call(${total}, 1, "${tname}")) return 0;`, `  ${retC} ret_ = ${ret};`, '  lua_pop(L, 1);', '  return ret_;');
  code.push('}');
  return { ok: true, cname, code: code.join('\n'), proto: `${retC} ${cname}(${params || 'void'});`, luaSig: `fn(${luaArgs.join(', ')})${luaRet}` };
}
export function declParam(p, name) {
  if (p.fn) return `${declParam(p.fn.ret, '')} (*${name})(${p.fn.params.map((q, i) => declParam(q, q.name || `p${i}`)).join(', ') || 'void'})`;
  return `${p.isConst ? 'const ' : ''}${p.base} ${'*'.repeat(p.ptr)}${p.constAfterPtr ? 'const ' : ''}${name}${p.dims.map((d) => `[${d}]`).join('')}`.replace(/\s+$/, '');
}
