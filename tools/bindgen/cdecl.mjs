// C declarations as data: enough of a parser for the engine's public headers and three.h
// (prototypes, typedefs, structs, enums, function-pointer typedefs). Not a C compiler: a
// declaration it cannot read is reported as such, and the caller leaves that function out.

const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');

/** Split on a separator at nesting depth 0 (parentheses, brackets, braces). */
export function splitTop(s, sep = ',') {
  const out = [];
  let depth = 0, cur = '';
  for (const ch of s) {
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    if (ch === sep && depth === 0) { out.push(cur); cur = ''; } else cur += ch;
  }
  if (cur.trim() !== '' || out.length) out.push(cur);
  return out.map((x) => x.trim());
}

const QUALS = new Set(['const', 'volatile', 'restrict', 'static', 'inline', 'extern', 'struct', 'enum', 'union', '_Noreturn', 'register']);

/**
 * One declarator: "const cw_play_desc *desc", "float m[16]", "void (*fn)(int, void *)", "...".
 * -> { base, ptr, isConst (of the pointed-to or the value), name, dims: [..], fn: {ret, params} | null, variadic }
 * `inherit` is the base type text for the later declarators of "float x, *y".
 */
export function parseDeclarator(text, inherit = null) {
  let t = text.trim().replace(/\s+/g, ' ');
  if (t === '...') return { variadic: true, base: '...', ptr: 0, name: '', dims: [], fn: null, isConst: false };
  // function pointer: ret (*name)(params)
  const fp = t.match(/^(.*?)\(\s*\*\s*(\w*)\s*\)\s*\((.*)\)$/);
  if (fp) {
    const ret = parseDeclarator(fp[1].trim() + ' _');
    return { base: '(fn)', ptr: 0, name: fp[2], dims: [], isConst: false, fn: { ret: { ...ret, name: '' }, params: parseParams(fp[3]) } };
  }
  const dims = [];
  let m;
  while ((m = t.match(/\[([^\]]*)\]\s*$/))) { dims.unshift(m[1].trim()); t = t.slice(0, m.index).trim(); }
  const bit = t.match(/^(.*?)\s*:\s*(\d+)$/); // bit field
  let bits = 0;
  if (bit) { t = bit[1]; bits = +bit[2]; }
  const toks = t.match(/\*|[A-Za-z_]\w*(?:\([^)]*\))?/g) || [];
  let ptr = 0, isConst = false, constAfterPtr = false;
  const words = [];
  for (const tok of toks) {
    if (tok === '*') ptr++;
    else if (tok === 'const') { if (ptr) constAfterPtr = true; else isConst = true; }
    else if (QUALS.has(tok)) continue;
    else words.push(tok);
  }
  let name = '';
  let base;
  if (inherit) { base = inherit; name = words.join(' '); }
  else {
    // the last word is the name unless the words are all type words (unsigned int, long long) or there is one word
    const typeWords = new Set(['unsigned', 'signed', 'int', 'long', 'short', 'char', 'float', 'double', 'void', 'bool']);
    if (words.length > 1 && !(words.every((w) => typeWords.has(w)))) name = words.pop();
    else if (words.length > 1 && !typeWords.has(words[words.length - 1])) name = words.pop();
    base = words.join(' ');
  }
  return { base, ptr, name, dims, isConst, constAfterPtr, bits, fn: null };
}

export function parseParams(text) {
  const t = text.trim();
  if (t === '' || t === 'void') return [];
  return splitTop(t).map((p) => parseDeclarator(p));
}

/** "bool cw_audio_init(const cw_audio_desc *desc)" -> { name, ret, params } or null. */
export function parseSignature(sig) {
  const s = stripComments(sig).replace(/\s+/g, ' ').trim();
  const open = s.indexOf('(');
  const close = s.lastIndexOf(')');
  if (open < 0 || close < open) return null;
  const head = parseDeclarator(s.slice(0, open));
  if (!head.name) return null;
  return { name: head.name, ret: { ...head, name: '' }, params: parseParams(s.slice(open + 1, close)) };
}

/** The fields of a struct body (the text between its braces), with the comment after or above each. */
export function parseFields(body) {
  const fields = [];
  // keep comments: attach to the declaration they follow on the same line, else the next declaration
  const parts = [];
  let depth = 0, cur = '', i = 0;
  while (i < body.length) {
    if (body.startsWith('/*', i)) { const e = body.indexOf('*/', i); cur += body.slice(i, e + 2); i = e + 2; continue; }
    if (body.startsWith('//', i)) { let e = body.indexOf('\n', i); if (e < 0) e = body.length; cur += '/*' + body.slice(i + 2, e) + '*/'; i = e; continue; }
    const ch = body[i++];
    if (ch === '{' || ch === '(') depth++;
    else if (ch === '}' || ch === ')') depth--;
    if (ch === ';' && depth === 0) {
      // a trailing comment on the same line belongs to this declaration
      const nl = body.indexOf('\n', i);
      const rest = body.slice(i, nl < 0 ? body.length : nl);
      const tc = rest.match(/^\s*\/\*([\s\S]*)$/);
      let doc = '';
      if (tc) { const e = body.indexOf('*/', i); doc = body.slice(body.indexOf('/*', i) + 2, e); i = e + 2; }
      parts.push({ text: cur, doc });
      cur = '';
    } else cur += ch;
  }
  for (const p of parts) {
    const lead = [...p.text.matchAll(/\/\*([\s\S]*?)\*\//g)].map((m) => m[1]).join('\n');
    const doc = [lead, p.doc].filter((x) => x.trim()).join('\n').split('\n').map((l) => l.replace(/^\s*\*? ?/, '').trimEnd()).join('\n').trim();
    const text = stripComments(p.text).replace(/\s+/g, ' ').trim();
    if (!text) continue;
    if (/^#/.test(text)) { fields.push({ unsupported: 'preprocessor line inside the struct', name: '?', doc }); continue; }
    const anon = text.match(/^(struct|union)\s*(\w*)\s*\{([\s\S]*)\}\s*(.*)$/);
    if (anon) {
      const inner = parseFields(anon[3]);
      const names = anon[4].trim();
      if (anon[1] === 'union') { fields.push({ unsupported: 'union', name: names || '(anonymous union)', doc }); continue; }
      if (!names) { fields.push(...inner); continue; } // anonymous struct: its fields are the outer struct's
      for (const d of splitTop(names)) {
        const dd = parseDeclarator('int ' + d);
        fields.push({ name: dd.name, inline: inner, dims: dd.dims, ptr: dd.ptr, doc });
      }
      continue;
    }
    const arr = text.match(/^CW_ARRAY\(\s*(.*?)\s*\)\s*(\w+)$/);
    if (arr) { fields.push({ name: arr[2], unsupported: 'CW_ARRAY field', doc }); continue; }
    const decls = splitTop(text);
    const first = parseDeclarator(decls[0]);
    fields.push({ ...first, doc });
    for (const d of decls.slice(1)) fields.push({ ...parseDeclarator(d, first.base), isConst: first.isConst, doc });
  }
  return fields;
}

/**
 * Every type a header declares: { name, kind: 'enum'|'struct'|'alias'|'fn'|'opaque'|'handle', ... }.
 * enum: constants [{name, doc}]; struct: fields; alias: to (declarator); fn: ret, params.
 */
export function parseTypes(src) {
  const types = [];
  // handles: CW_HANDLE_TYPE(name);
  for (const m of src.matchAll(/^\s*CW_HANDLE_TYPE\(\s*(\w+)\s*\)\s*;/gm)) types.push({ name: m[1], kind: 'handle' });
  const lines = src.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (!(t.startsWith('typedef ') || /^(struct|enum)\s*\w*\s*\{/.test(t))) continue;
    let decl = lines[i];
    const count = (s, c) => s.split(c).length - 1;
    const code = (s) => stripComments(s);
    let depth = count(code(decl), '{') - count(code(decl), '}');
    // a comment that opens on this line and closes later is part of the declaration
    while ((depth > 0 || !code(decl).includes(';') || (count(decl, '/*') > count(decl, '*/'))) && i + 1 < lines.length) {
      decl += '\n' + lines[++i];
      const c = code(decl);
      depth = count(c, '{') - count(c, '}');
    }
    const c = code(decl).replace(/\s+/g, ' ').trim();
    let m;
    if ((m = c.match(/^typedef\s+enum\s*\w*\s*\{([\s\S]*)\}\s*(\w+)\s*;/)) || (m = c.match(/^enum\s+(\w+)\s*\{([\s\S]*)\}\s*;/) && null)) {
      types.push({ name: m[2], kind: 'enum', constants: enumConstants(decl) });
    } else if ((m = c.match(/^enum\s*(\w*)\s*\{([\s\S]*)\}\s*;/))) {
      types.push({ name: m[1] || '', kind: 'enum', constants: enumConstants(decl) });
    } else if ((m = c.match(/^typedef\s+(struct|union)\s*(\w*)\s*\{/))) {
      const name = (c.match(/\}\s*(\w+)\s*;\s*$/) || [])[1];
      const body = decl.slice(decl.indexOf('{') + 1, decl.lastIndexOf('}'));
      if (name) types.push(m[1] === 'union' ? { name, kind: 'struct', fields: [{ name: '?', unsupported: 'union' }] } : { name, kind: 'struct', fields: parseFields(body) });
    } else if ((m = c.match(/^struct\s+(\w+)\s*\{/))) {
      const body = decl.slice(decl.indexOf('{') + 1, decl.lastIndexOf('}'));
      types.push({ name: m[1], kind: 'struct', fields: parseFields(body) });
    } else if ((m = c.match(/^typedef\s+(struct|union)\s+(\w+)\s+(\w+)\s*;/))) {
      types.push({ name: m[3], kind: 'opaque' });
    } else if ((m = c.match(/^typedef\s+(.*)\(\s*\*\s*(\w+)\s*\)\s*\((.*)\)\s*;/))) {
      const ret = parseDeclarator(m[1].trim() + ' _');
      types.push({ name: m[2], kind: 'fn', ret: { ...ret, name: '' }, params: parseParams(m[3]) });
    } else if ((m = c.match(/^typedef\s+(.*);/))) {
      const d = parseDeclarator(m[1]);
      if (d.name) types.push({ name: d.name, kind: 'alias', to: { ...d, name: '' } });
    }
  }
  return types;
}

function enumConstants(decl) {
  const body = decl.slice(decl.indexOf('{') + 1, decl.lastIndexOf('}'));
  const out = [];
  // split on commas outside comments
  let cur = '', i = 0, doc = '';
  const flush = () => {
    const name = (stripComments(cur).trim().match(/^([A-Za-z_]\w*)/) || [])[1];
    const lead = [...cur.matchAll(/\/\*([\s\S]*?)\*\//g)].map((m) => m[1].trim()).join(' ');
    if (name) out.push({ name, doc: [lead, doc].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim() });
    cur = ''; doc = '';
  };
  while (i < body.length) {
    if (body.startsWith('/*', i)) { const e = body.indexOf('*/', i); cur += body.slice(i, e + 2); i = e + 2; continue; }
    if (body.startsWith('//', i)) { let e = body.indexOf('\n', i); if (e < 0) e = body.length; cur += '/*' + body.slice(i + 2, e) + '*/'; i = e; continue; }
    const ch = body[i++];
    if (ch === ',') {
      const nl = body.indexOf('\n', i);
      const rest = body.slice(i, nl < 0 ? body.length : nl);
      if (/^\s*\/\*/.test(rest)) { const s = body.indexOf('/*', i), e = body.indexOf('*/', s); doc = body.slice(s + 2, e).trim(); i = e + 2; }
      else if (/^\s*\/\//.test(rest)) { doc = rest.replace(/^\s*\/\//, '').trim(); i = nl < 0 ? body.length : nl; }
      flush();
    } else cur += ch;
  }
  flush();
  return out;
}

/** #define NAME <a number, sums and ors of numbers and names, or a string>: constants a header gives as macros. */
export function parseNumberMacros(src) {
  const out = [];
  for (const m of src.matchAll(/^#define\s+([A-Z][A-Z0-9_]*)\s+("[^"\n]*"|\((?:[A-Z0-9_ .|&+*\/<>-]|0x[0-9a-fA-F]+|\d[\d.]*f?)+\)|UINT64_MAX|UINT32_MAX)\s*(?:\/\*.*)?$/gm)) if (!/^\(?-?(?:0x[0-9a-fA-F]+|\d+\.?\d*(?:e[-+]?\d+)?)[fFuUlL]*\)?$/.test(m[2])) out.push({ name: m[1], value: m[2], string: m[2].startsWith('"') });
  for (const m of src.matchAll(/^#define\s+([A-Z][A-Z0-9_]*)\s+(\(?-?(?:0x[0-9a-fA-F]+|\d+\.?\d*(?:e[-+]?\d+)?)[fFuUlL]*\)?)\s*(?:\/\*.*)?$/gm)) out.push({ name: m[1], value: m[2] });
  return out;
}

/** Prototypes of a header (as the engine's tools/gen-api.mjs reads them): [{ name, signature, doc, inline }]. */
export function parseFunctions(src, re = /\b(t3_\w+)\s*\(/) {
  const lines = src.split('\n');
  const strip = (c) => c.replace(/^\/\*+|\*+\/$/g, '').split('\n').map((l) => l.replace(/^\s*\* ?/, '').trimEnd()).join('\n').trim();
  const out = [];
  let pending = '', blankSince = true;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trim();
    if (t.startsWith('/*') && !t.startsWith('/**<')) {
      let block = line;
      while (!block.includes('*/') && i + 1 < lines.length) block += '\n' + lines[++i];
      const after = block.slice(block.indexOf('*/') + 2).trim();
      if (after) { pending = ''; continue; }
      pending = strip(block.slice(block.indexOf('/*')));
      blankSince = false;
      continue;
    }
    if (t === '') { pending = blankSince ? '' : pending; blankSince = true; continue; }
    if (t.startsWith('#') || t.startsWith('typedef ') || /^(struct|enum)\s*\w*\s*\{/.test(t)) {
      if (t.startsWith('typedef ') || /^(struct|enum)/.test(t)) { // skip the whole declaration
        let depth = (t.match(/\{/g) || []).length - (t.match(/\}/g) || []).length;
        let decl = t;
        while ((depth > 0 || !decl.includes(';')) && i + 1 < lines.length) { const nl = lines[++i]; decl += nl; depth += (nl.match(/\{/g) || []).length - (nl.match(/\}/g) || []).length; }
      }
      pending = '';
      continue;
    }
    if (/^[A-Za-z_][\w\s\*]*\b\w+\s*\(/.test(t) && re.test(t) && !t.startsWith('return')) {
      let decl = t;
      while (!/\)\s*(__attribute__\(\(.*\)\))?\s*;\s*(\/\*.*\*\/)?\s*$/.test(decl) && !decl.includes('{') && i + 1 < lines.length) decl += ' ' + lines[++i].trim();
      const inline = decl.includes('{');
      if (inline) {
        let depth = (decl.match(/\{/g) || []).length - (decl.match(/\}/g) || []).length;
        while (depth > 0 && i + 1 < lines.length) { const nl = lines[++i]; depth += (nl.match(/\{/g) || []).length - (nl.match(/\}/g) || []).length; }
      }
      const m = decl.match(re);
      const trailing = (decl.match(/;\s*\/\*\s*(.*?)\s*\*\/\s*$/) || [])[1] || '';
      const signature = (inline ? decl.slice(0, decl.indexOf('{')).trim() : decl.replace(/;\s*(\/\*.*\*\/)?\s*$/, '').trim()).replace(/\s+__attribute__\(\(.*\)\)/, '');
      out.push({ name: m[1], signature, doc: [pending, trailing].filter(Boolean).join('\n'), inline });
      pending = '';
      continue;
    }
    pending = '';
  }
  return out;
}
