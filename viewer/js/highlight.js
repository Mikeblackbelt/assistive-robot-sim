// Tiny syntax highlighter for the "Show code" modal: Python, shell, JSON, JavaScript.
import { esc } from './util.js';

const PY_KW = new Set('False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield'.split(' '));
const PY_BI = new Set('abs all any bool dict enumerate float int isinstance len list max min open print range round set sorted str sum tuple zip map filter super self np'.split(' '));
const JS_KW = new Set('async await break case catch class const continue default delete do else export extends finally for from function if import in instanceof let new of return static super switch this throw try typeof var void while yield null undefined true false'.split(' '));
const SH_KW = new Set('if then else elif fi for do done while case esac in export set cd echo mkdir cp mv ln tar exit'.split(' '));

function lang(path) {
  if (/\.py$/.test(path)) return 'py';
  if (/\.(sbatch|sh)$/.test(path)) return 'sh';
  if (/\.json$/.test(path)) return 'json';
  if (/\.m?js$/.test(path)) return 'js';
  return 'py';
}

const RULES = {
  py: [
    ['c', /#[^\n]*/y],
    ['s', /[rbfuRBFU]{0,2}("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')/y],
    ['d', /@[\w.]+/y],
    ['n', /\b(?:0x[\da-f]+|\d+\.?\d*(?:e[+-]?\d+)?|\.\d+)\b/iy],
    ['w', /[A-Za-z_]\w*/y],
  ],
  js: [
    ['c', /\/\/[^\n]*|\/\*[\s\S]*?\*\//y],
    ['s', /`(?:\\.|[^`\\])*`|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/y],
    ['n', /\b\d+\.?\d*(?:e[+-]?\d+)?\b/iy],
    ['w', /[A-Za-z_$][\w$]*/y],
  ],
  sh: [
    ['k', /#SBATCH[^\n]*/y],
    ['c', /#[^\n]*/y],
    ['s', /"(?:\\.|[^"\\])*"|'[^']*'/y],
    ['v', /\$\{[^}]*\}|\$\w+/y],
    ['n', /\b\d+\b/y],
    ['w', /[A-Za-z_][\w-]*/y],
  ],
  json: [
    ['f', /"(?:\\.|[^"\\])*"(?=\s*:)/y],
    ['s', /"(?:\\.|[^"\\])*"/y],
    ['n', /-?\b\d+\.?\d*(?:e[+-]?\d+)?\b/iy],
    ['k', /\b(?:true|false|null)\b/y],
  ],
};

export function highlight(src, path) {
  const L = lang(path);
  const rules = RULES[L];
  let out = '', i = 0, prevWord = '';
  while (i < src.length) {
    let matched = false;
    for (const [cls, re] of rules) {
      re.lastIndex = i;
      const m = re.exec(src);
      if (!m || m.index !== i || !m[0].length) continue;
      const t = m[0];
      let c = cls;
      if (cls === 'w') {
        const kw = L === 'py' ? PY_KW : L === 'js' ? JS_KW : SH_KW;
        if (kw.has(t)) c = 'k';
        else if ((L === 'py' && (prevWord === 'def' || prevWord === 'class')) || (L === 'js' && prevWord === 'function')) c = 'f';
        else if (L === 'py' && PY_BI.has(t)) c = 'b';
        else if (src[i + t.length] === '(') c = 'f';
        else c = null;
        prevWord = t;
      }
      out += c ? `<span class="tok-${c}">${esc(t)}</span>` : esc(t);
      i += t.length;
      matched = true;
      break;
    }
    if (!matched) { out += esc(src[i]); i++; }
  }
  return out;
}
