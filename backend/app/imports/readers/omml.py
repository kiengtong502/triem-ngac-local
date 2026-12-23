"""Converter from Word Office Math Markup Language (OMML) to KaTeX-compatible LaTeX."""
from __future__ import annotations

import re

M = '{http://schemas.openxmlformats.org/officeDocument/2006/math}'
W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'

UNICODE_MAP: dict[str, str] = {
    # Operators & relations
    '∞': r'\infty',
    '≤': r'\le',
    '≥': r'\ge',
    '≠': r'\ne',
    '×': r'\times',
    '÷': r'\div',
    '±': r'\pm',
    '∓': r'\mp',
    '·': r'\cdot',
    '⋅': r'\cdot',
    '∙': r'\cdot',
    '→': r'\to',
    '←': r'\leftarrow',
    '↔': r'\leftrightarrow',
    '⇒': r'\Rightarrow',
    '⇐': r'\Leftarrow',
    '⇔': r'\Leftrightarrow',
    '↦': r'\mapsto',
    '∈': r'\in',
    '∉': r'\notin',
    '⊂': r'\subset',
    '⊃': r'\supset',
    '⊆': r'\subseteq',
    '⊇': r'\supseteq',
    '∪': r'\cup',
    '∩': r'\cap',
    '∅': r'\emptyset',
    '∀': r'\forall',
    '∃': r'\exists',
    '¬': r'\neg',
    '∧': r'\land',
    '∨': r'\lor',
    '∂': r'\partial',
    '∇': r'\nabla',
    '≈': r'\approx',
    '≡': r'\equiv',
    '∼': r'\sim',
    '≃': r'\simeq',
    '≅': r'\cong',
    '∝': r'\propto',
    '⊥': r'\perp',
    '∥': r'\parallel',
    '∠': r'\angle',
    '△': r'\triangle',
    '°': r'^{\circ}',
    '…': r'\ldots',
    '⋯': r'\cdots',
    '⋮': r'\vdots',
    '⋱': r'\ddots',
    '−': '-',
    '′': "'",
    '″': "''",
    # Blackboard bold sets
    'ℝ': r'\mathbb{R}',
    'ℕ': r'\mathbb{N}',
    'ℤ': r'\mathbb{Z}',
    'ℚ': r'\mathbb{Q}',
    'ℂ': r'\mathbb{C}',
    # Lowercase Greek
    'α': r'\alpha',
    'β': r'\beta',
    'γ': r'\gamma',
    'δ': r'\delta',
    'ε': r'\varepsilon',
    'ϵ': r'\epsilon',
    'ζ': r'\zeta',
    'η': r'\eta',
    'θ': r'\theta',
    'ϑ': r'\vartheta',
    'ι': r'\iota',
    'κ': r'\kappa',
    'λ': r'\lambda',
    'μ': r'\mu',
    'ν': r'\nu',
    'ξ': r'\xi',
    'π': r'\pi',
    'ϖ': r'\varpi',
    'ρ': r'\rho',
    'ϱ': r'\varrho',
    'σ': r'\sigma',
    'ς': r'\varsigma',
    'τ': r'\tau',
    'υ': r'\upsilon',
    'φ': r'\varphi',
    'ϕ': r'\phi',
    'χ': r'\chi',
    'ψ': r'\psi',
    'ω': r'\omega',
    # Uppercase Greek
    'Γ': r'\Gamma',
    'Δ': r'\Delta',
    'Θ': r'\Theta',
    'Λ': r'\Lambda',
    'Ξ': r'\Xi',
    'Π': r'\Pi',
    'Σ': r'\Sigma',
    'Υ': r'\Upsilon',
    'Φ': r'\Phi',
    'Ψ': r'\Psi',
    'Ω': r'\Omega',
}

NARY_MAP: dict[str, str] = {
    '∫': r'\int',
    '∬': r'\iint',
    '∭': r'\iiint',
    '∮': r'\oint',
    '∑': r'\sum',
    '∏': r'\prod',
    '∐': r'\coprod',
    '⋃': r'\bigcup',
    '⋂': r'\bigcap',
    '⋁': r'\bigvee',
    '⋀': r'\bigwedge',
    '⨁': r'\bigoplus',
    '⨂': r'\bigotimes',
    '⨀': r'\bigodot',
}

DELIM_MAP: dict[str, str] = {
    '': '.',
    '(': '(',
    ')': ')',
    '[': '[',
    ']': ']',
    '{': r'\{',
    '}': r'\}',
    '|': '|',
    '‖': r'\|',
    '∥': r'\|',
    '⟨': r'\langle',
    '〈': r'\langle',
    '⟩': r'\rangle',
    '〉': r'\rangle',
    '⌊': r'\lfloor',
    '⌋': r'\rfloor',
    '⌈': r'\lceil',
    '⌉': r'\rceil',
}

KNOWN_FUNCS: set[str] = {
    'sin', 'cos', 'tan', 'cot', 'sec', 'csc',
    'arcsin', 'arccos', 'arctan',
    'sinh', 'cosh', 'tanh', 'coth',
    'log', 'ln', 'lg', 'exp',
    'lim', 'limsup', 'liminf',
    'max', 'min', 'sup', 'inf',
    'det', 'dim', 'ker', 'deg', 'gcd', 'hom', 'arg', 'Pr',
}

LIMIT_OPS: set[str] = {'lim', 'limsup', 'liminf', 'max', 'min', 'sup', 'inf', 'det', 'gcd', 'Pr'}

ACC_MAP: dict[str, str] = {
    '\u0302': r'\hat',
    '^': r'\hat',
    'ˆ': r'\hat',
    '\u20d7': r'\vec',
    '→': r'\vec',
    '\u0304': r'\bar',
    '¯': r'\bar',
    'ˉ': r'\bar',
    '\u0303': r'\tilde',
    '~': r'\tilde',
    '˜': r'\tilde',
    '\u0307': r'\dot',
    '˙': r'\dot',
    '\u0308': r'\ddot',
    '¨': r'\ddot',
    '\u0301': r'\acute',
    '´': r'\acute',
    '\u0300': r'\grave',
    '`': r'\grave',
    '\u0306': r'\breve',
    '˘': r'\breve',
    '\u030c': r'\check',
    'ˇ': r'\check',
    '\u20d6': r'\overleftarrow',
    '←': r'\overleftarrow',
    '\u20e1': r'\overleftrightarrow',
    '↔': r'\overleftrightarrow',
}

SCRIPT_MAP: dict[str, str] = {
    'double-struck': r'\mathbb',
    'script': r'\mathcal',
    'fraktur': r'\mathfrak',
    'sans-serif': r'\mathsf',
    'monospace': r'\mathtt',
}

# Property / metadata tags in OMML that carry no direct visual content.
IGNORED_MATH_TAGS: set[str] = {
    'oMathParaPr', 'oMathPr', 'rPr', 'fPr', 'radPr', 'sSupPr', 'sSubPr', 'sSubSupPr',
    'sPrePr', 'naryPr', 'dPr', 'mPr', 'eqArrPr', 'funcPr', 'limLowPr', 'limUppPr',
    'accPr', 'barPr', 'groupChrPr', 'boxPr', 'borderBoxPr', 'phantPr', 'ctrlPr',
    'argPr', 'brk', 'aln',
}

IGNORED_WORD_TAGS: set[str] = {
    'rPr', 'pPr', 'bookmarkStart', 'bookmarkEnd', 'proofErr', 'del',
    'commentRangeStart', 'commentRangeEnd', 'commentReference', 'permStart', 'permEnd',
}

_SINGLE_CMD_RE = re.compile(r'^\\[A-Za-z]+$')


def _local(tag: str) -> str:
    return tag.rsplit('}', 1)[-1] if '}' in tag else tag


def _child(el, name: str):
    if el is None:
        return None
    return el.find(M + name)


def _children(el, name: str):
    if el is None:
        return []
    return el.findall(M + name)


def _val(pr, prop_name: str, default: str | None = None) -> str | None:
    if pr is None:
        return default
    node = pr.find(M + prop_name)
    if node is None:
        return default
    val = node.get(M + 'val')
    if val is None:
        val = node.get('val')
    return default if val is None else val


def _bool_prop(pr, prop_name: str, default: bool = False) -> bool:
    if pr is None:
        return default
    node = pr.find(M + prop_name)
    if node is None:
        return default
    val = node.get(M + 'val')
    if val is None:
        val = node.get('val')
    if val is None:
        return True
    return val.lower() not in ('0', 'false', 'off')


def _convert_text(text: str) -> str:
    out: list[str] = []
    n = len(text)
    for i, ch in enumerate(text):
        mapped = UNICODE_MAP.get(ch)
        if mapped is not None:
            out.append(mapped)
            if mapped.startswith('\\') and mapped[-1].isalpha():
                nxt = text[i + 1] if i + 1 < n else ''
                if nxt.isascii() and nxt.isalpha():
                    out.append(' ')
        elif ch in ('%', '#', '&', '{', '}'):
            out.append('\\' + ch)
        else:
            out.append(ch)
    return ''.join(out)


def _escape_plain_text(text: str) -> str:
    return (
        text.replace('\\', r'\textbackslash ')
        .replace('{', r'\{')
        .replace('}', r'\}')
        .replace('%', r'\%')
        .replace('#', r'\#')
        .replace('&', r'\&')
    )


def _delim(ch: str) -> str:
    if ch in DELIM_MAP:
        return DELIM_MAP[ch]
    converted = _convert_text(ch).strip()
    return converted or '.'


def _is_simple_base(s: str) -> bool:
    if not s:
        return False
    if len(s) == 1 and s.isalnum():
        return True
    if _SINGLE_CMD_RE.match(s):
        return True
    return False


def _wrap_script_base(base: str) -> str:
    base = base.strip()
    if not base:
        return '{}'
    if _is_simple_base(base):
        return base
    return '{' + base + '}'


def _convert_run(el) -> str:
    parts: list[str] = []
    for child in el:
        if child.tag in (M + 't', W + 't'):
            if child.text:
                parts.append(child.text)
    raw = ''.join(parts)
    if not raw:
        return ''
    rpr = _child(el, 'rPr')
    is_normal = _bool_prop(rpr, 'nor', False)
    if is_normal:
        has_non_math_word = any(
            ord(c) > 127 and c not in UNICODE_MAP for c in raw
        ) or (' ' in raw.strip() and any(c.isalpha() for c in raw))
        if has_non_math_word:
            return r'\text{' + _escape_plain_text(raw) + '}'
    converted = _convert_text(raw)
    scr = _val(rpr, 'scr')
    if scr in SCRIPT_MAP and converted.strip():
        return f'{SCRIPT_MAP[scr]}{{{converted.strip()}}}'
    sty = _val(rpr, 'sty')
    if sty == 'b' and converted.strip():
        return rf'\mathbf{{{converted.strip()}}}'
    return converted


def _single_meaningful_child(el):
    if el is None:
        return None
    meaningful = [
        c for c in el
        if not (c.tag.startswith(M) and _local(c.tag) in IGNORED_MATH_TAGS)
        and not (c.tag.startswith(W) and _local(c.tag) in IGNORED_WORD_TAGS)
    ]
    return meaningful[0] if len(meaningful) == 1 else None


def _convert_element(el, unsupported: set[str]) -> str:
    if el is None:
        return ''
    tag = el.tag
    if tag.startswith(W):
        local = _local(tag)
        if local in IGNORED_WORD_TAGS:
            return ''
        if local == 'ins':
            return _convert_children(el, unsupported)
        if local == 't':
            return _convert_text(el.text or '')
        if local == 'r':
            return _convert_run(el)
        return _convert_children(el, unsupported)

    if not tag.startswith(M):
        return ''

    local = _local(tag)
    if local in IGNORED_MATH_TAGS:
        return ''

    if local == 'oMathPara':
        omaths = _children(el, 'oMath')
        if not omaths:
            return _convert_children(el, unsupported).strip()
        rendered = [_convert_element(om, unsupported).strip() for om in omaths]
        rendered = [r for r in rendered if r]
        if len(rendered) <= 1:
            return rendered[0] if rendered else ''
        return r'\begin{aligned}' + r' \\ '.join(rendered) + r'\end{aligned}'

    if local in ('oMath', 'e', 'num', 'den', 'deg', 'sub', 'sup', 'lim', 'fName', 'box', 'borderBox', 'phant'):
        return _convert_children(el, unsupported)

    if local == 'r':
        return _convert_run(el)

    if local == 't':
        return _convert_text(el.text or '')

    if local == 'f':
        fpr = _child(el, 'fPr')
        ftype = _val(fpr, 'type', 'bar')
        num = _convert_element(_child(el, 'num'), unsupported).strip()
        den = _convert_element(_child(el, 'den'), unsupported).strip()
        if ftype == 'noBar':
            return rf'\binom{{{num}}}{{{den}}}'
        if ftype in ('skw', 'lin'):
            return rf'{{{num}}}/{{{den}}}'
        return rf'\frac{{{num}}}{{{den}}}'

    if local == 'rad':
        rad_pr = _child(el, 'radPr')
        deg_hide = _bool_prop(rad_pr, 'degHide', False)
        deg = '' if deg_hide else _convert_element(_child(el, 'deg'), unsupported).strip()
        base = _convert_element(_child(el, 'e'), unsupported).strip()
        if deg:
            return rf'\sqrt[{deg}]{{{base}}}'
        return rf'\sqrt{{{base}}}'

    if local == 'sSup':
        base = _wrap_script_base(_convert_element(_child(el, 'e'), unsupported))
        sup = _convert_element(_child(el, 'sup'), unsupported).strip()
        return f'{base}^{{{sup}}}'

    if local == 'sSub':
        base = _wrap_script_base(_convert_element(_child(el, 'e'), unsupported))
        sub = _convert_element(_child(el, 'sub'), unsupported).strip()
        return f'{base}_{{{sub}}}'

    if local == 'sSubSup':
        base = _wrap_script_base(_convert_element(_child(el, 'e'), unsupported))
        sub = _convert_element(_child(el, 'sub'), unsupported).strip()
        sup = _convert_element(_child(el, 'sup'), unsupported).strip()
        res = base
        if sub:
            res += f'_{{{sub}}}'
        if sup:
            res += f'^{{{sup}}}'
        return res

    if local == 'sPre':
        base = _convert_element(_child(el, 'e'), unsupported).strip()
        sub = _convert_element(_child(el, 'sub'), unsupported).strip()
        sup = _convert_element(_child(el, 'sup'), unsupported).strip()
        prefix = '{}'
        if sup:
            prefix += f'^{{{sup}}}'
        if sub:
            prefix += f'_{{{sub}}}'
        return f'{prefix}{base}'

    if local == 'nary':
        nary_pr = _child(el, 'naryPr')
        chr_val = _val(nary_pr, 'chr', '∫') or '∫'
        op = NARY_MAP.get(chr_val, _convert_text(chr_val) or r'\int')
        sub_hide = _bool_prop(nary_pr, 'subHide', False)
        sup_hide = _bool_prop(nary_pr, 'supHide', False)
        sub = '' if sub_hide else _convert_element(_child(el, 'sub'), unsupported).strip()
        sup = '' if sup_hide else _convert_element(_child(el, 'sup'), unsupported).strip()
        expr = _convert_element(_child(el, 'e'), unsupported).strip()
        res = op
        if sub:
            res += f'_{{{sub}}}'
        if sup:
            res += f'^{{{sup}}}'
        if expr:
            res += f' {expr}'
        return res

    if local == 'd':
        d_pr = _child(el, 'dPr')
        beg = _val(d_pr, 'begChr', '(')
        end = _val(d_pr, 'endChr', ')')
        sep = _val(d_pr, 'sepChr', ',')
        e_nodes = _children(el, 'e')

        # System of equations: left '{' with empty right delimiter wrapping eqArr or 1-2 col matrix
        if beg == '{' and end == '' and len(e_nodes) == 1:
            inner_node = _single_meaningful_child(e_nodes[0])
            if inner_node is not None and inner_node.tag == M + 'eqArr':
                rows = [_convert_element(row, unsupported).strip() for row in _children(inner_node, 'e')]
                return r'\begin{cases}' + r' \\ '.join(rows) + r'\end{cases}'
            if inner_node is not None and inner_node.tag == M + 'm':
                mr_nodes = _children(inner_node, 'mr')
                col_counts = [len(_children(mr, 'e')) for mr in mr_nodes]
                if col_counts and max(col_counts) <= 2:
                    rows = [
                        ' & '.join(_convert_element(cell, unsupported).strip() for cell in _children(mr, 'e'))
                        for mr in mr_nodes
                    ]
                    return r'\begin{cases}' + r' \\ '.join(rows) + r'\end{cases}'

        sep_tex = _convert_text(sep) if sep else ''
        joiner = f'{sep_tex} ' if sep_tex else ''
        inner = joiner.join(_convert_element(e, unsupported).strip() for e in e_nodes)
        return rf'\left{_delim(beg or "")}{inner}\right{_delim(end or "")}'

    if local == 'm':
        rows = []
        for mr in _children(el, 'mr'):
            cells = [_convert_element(cell, unsupported).strip() for cell in _children(mr, 'e')]
            rows.append(' & '.join(cells))
        return r'\begin{matrix}' + r' \\ '.join(rows) + r'\end{matrix}'

    if local == 'eqArr':
        rows = [_convert_element(row, unsupported).strip() for row in _children(el, 'e')]
        return r'\begin{aligned}' + r' \\ '.join(rows) + r'\end{aligned}'

    if local == 'func':
        fname = _convert_element(_child(el, 'fName'), unsupported).strip()
        arg = _convert_element(_child(el, 'e'), unsupported).strip()
        if fname in KNOWN_FUNCS:
            fn = '\\' + fname
        elif fname.startswith('\\'):
            fn = fname
        elif fname and fname.isascii() and fname.isalpha():
            fn = rf'\operatorname{{{fname}}}'
        else:
            fn = fname
        if fn and arg:
            return f'{fn} {arg}'
        return fn or arg

    if local == 'limLow':
        base = _convert_element(_child(el, 'e'), unsupported).strip()
        lim = _convert_element(_child(el, 'lim'), unsupported).strip()
        stripped = base[1:] if base.startswith('\\') else base
        if stripped in LIMIT_OPS:
            return rf'\{stripped}_{{{lim}}}'
        return rf'\underset{{{lim}}}{{{base}}}'

    if local == 'limUpp':
        base = _convert_element(_child(el, 'e'), unsupported).strip()
        lim = _convert_element(_child(el, 'lim'), unsupported).strip()
        return rf'\overset{{{lim}}}{{{base}}}'

    if local == 'acc':
        acc_pr = _child(el, 'accPr')
        chr_val = _val(acc_pr, 'chr', '\u0302') or '\u0302'
        base = _convert_element(_child(el, 'e'), unsupported).strip()
        cmd = ACC_MAP.get(chr_val, r'\hat')
        if cmd == r'\vec' and len(base) > 1 and not _SINGLE_CMD_RE.match(base):
            cmd = r'\overrightarrow'
        elif cmd == r'\bar' and len(base) > 1 and not _SINGLE_CMD_RE.match(base):
            cmd = r'\overline'
        return f'{cmd}{{{base}}}'

    if local == 'bar':
        bar_pr = _child(el, 'barPr')
        pos = _val(bar_pr, 'pos', 'top')
        base = _convert_element(_child(el, 'e'), unsupported).strip()
        cmd = r'\underline' if pos == 'bot' else r'\overline'
        return f'{cmd}{{{base}}}'

    if local == 'groupChr':
        gc_pr = _child(el, 'groupChrPr')
        chr_val = _val(gc_pr, 'chr', '\u23df') or '\u23df'
        pos = _val(gc_pr, 'pos', 'bot')
        base = _convert_element(_child(el, 'e'), unsupported).strip()
        if chr_val in ('\u23de', '{', '⏞'):
            return rf'\overbrace{{{base}}}'
        if chr_val in ('\u23df', '}', '⏟'):
            return rf'\underbrace{{{base}}}'
        if chr_val == '→':
            cmd = r'\underrightarrow' if pos == 'bot' else r'\overrightarrow'
            return f'{cmd}{{{base}}}'
        if chr_val == '←':
            cmd = r'\underleftarrow' if pos == 'bot' else r'\overleftarrow'
            return f'{cmd}{{{base}}}'
        cmd = r'\overbrace' if pos == 'top' else r'\underbrace'
        return f'{cmd}{{{base}}}'

    unsupported.add(local)
    return _convert_children(el, unsupported)


def _convert_children(el, unsupported: set[str]) -> str:
    parts: list[str] = []
    for child in el:
        piece = _convert_element(child, unsupported)
        if not piece:
            continue
        if parts and parts[-1].endswith(tuple('abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ')) and _starts_with_alpha_after_backslash(parts[-1]) and piece[0].isascii() and piece[0].isalpha():
            parts.append(' ')
        parts.append(piece)
    return ''.join(parts)


def _starts_with_alpha_after_backslash(s: str) -> bool:
    idx = s.rfind('\\')
    if idx == -1:
        return False
    tail = s[idx + 1:]
    return bool(tail) and tail.isascii() and tail.isalpha()


def omml_to_latex(element) -> tuple[str, set[str]]:
    """Convert an OMML `<m:oMath>` or `<m:oMathPara>` element to `(latex, unsupported_tags)`."""
    unsupported: set[str] = set()
    latex = _convert_element(element, unsupported).strip()
    return latex, unsupported
