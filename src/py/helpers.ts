/** Python helpers installed once in the interpreter: run a cell notebook-style, evaluate a check. */
export const HELPERS = String.raw`
import ast as __dq_ast, base64 as __dq_b64, io as __dq_io, os as __dq_os, sys as __dq_sys, traceback as __dq_tb, warnings as __dq_warnings

# Figures are rendered to PNG ourselves; no window or DOM backend.
__dq_os.environ['MPLBACKEND'] = 'Agg'
# plt.show() is a habit from Jupyter; the figure appears under the cell anyway.
__dq_warnings.filterwarnings('ignore', message='FigureCanvasAgg is non-interactive')

def __dq_new_namespace():
    return {'__name__': '__main__', '__builtins__': __builtins__}

def __dq_figures():
    if 'matplotlib.pyplot' not in __dq_sys.modules:
        return []
    plt = __dq_sys.modules['matplotlib.pyplot']
    out = []
    for num in plt.get_fignums():
        buf = __dq_io.BytesIO()
        plt.figure(num).savefig(buf, format='png', dpi=80, bbox_inches='tight')
        out.append(__dq_b64.b64encode(buf.getvalue()).decode())
    plt.close('all')
    return out

def __dq_run(src, ns):
    out, err = __dq_io.StringIO(), __dq_io.StringIO()
    old = __dq_sys.stdout, __dq_sys.stderr
    __dq_sys.stdout, __dq_sys.stderr = out, err
    value = html = error = None
    try:
        tree = __dq_ast.parse(src, '<cell>', 'exec')
        last = None
        if tree.body and isinstance(tree.body[-1], __dq_ast.Expr):
            last = __dq_ast.Expression(tree.body.pop().value)
        exec(compile(tree, '<cell>', 'exec'), ns)
        if last is not None:
            v = eval(compile(last, '<cell>', 'eval'), ns)
            if v is not None:
                value = repr(v)
                if hasattr(v, '_repr_html_'):
                    try:
                        html = v._repr_html_()
                    except Exception:
                        html = None
    except BaseException as e:
        lines = __dq_tb.format_exception(type(e), e, e.__traceback__)
        # Keep the learner's frames: drop the ones from this helper.
        keep = [lines[0]] + [l for l in lines[1:-1] if '<cell>' in l or not l.lstrip().startswith('File')] + [lines[-1]]
        error = ''.join(l for l in keep if '__dq_run' not in l and 'exec(compile' not in l and 'eval(compile' not in l)
        # A chained exception (pandas raises KeyError from KeyError) reads best as its last part.
        marker = 'Traceback (most recent call last):'
        if error.count(marker) > 1:
            error = error[error.rindex(marker):]
    finally:
        __dq_sys.stdout, __dq_sys.stderr = old
    try:
        images = __dq_figures()
    except Exception as e:
        images = []
        err.write(f'(could not render the figure: {e})\n')
    stderr = ''.join(l for l in err.getvalue().splitlines(True) if 'building the font cache' not in l)
    return {'stdout': out.getvalue(), 'stderr': stderr, 'value': value, 'html': html, 'error': error, 'images': images}

def __dq_check(expr, ns):
    try:
        return bool(eval(expr, ns))
    except BaseException:
        return False
`;
